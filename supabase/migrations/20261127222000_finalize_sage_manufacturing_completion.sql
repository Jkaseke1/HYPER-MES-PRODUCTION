-- Atomically finalize a claimed native Sage manufacturing completion in MES
-- after Sage has verified and posted the manufacturing process, and record
-- idempotent, fail-closed Plant PD warehouse deductions (ingredients + packaging).
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_movements_pd_reservation_once
  ON public.stock_movements (reference_type, reference_id, raw_material_id, notes)
  WHERE movement_type = 'production_input'
    AND reference_type IN ('pd_warehouse_reservation', 'production_order_packaging');

CREATE OR REPLACE FUNCTION public.record_pd_warehouse_deductions_once(
  p_order_id uuid,
  p_batch_number text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pd_id uuid;
  v_res record;
  v_pkg record;
  v_rm_id uuid;
  v_note text;
  v_has_res boolean := false;
  v_pd_mode boolean := false;
  v_inserted integer := 0;
BEGIN
  SELECT id INTO STRICT v_pd_id
  FROM public.warehouses
  WHERE code = 'PRODUCTION' AND is_active IS TRUE;

  SELECT EXISTS (
    SELECT 1 FROM public.pd_warehouse_issue_orders
    WHERE order_id = p_order_id AND enabled IS TRUE
  ) INTO v_pd_mode;

  SELECT EXISTS (
    SELECT 1 FROM public.pd_warehouse_reservations WHERE order_id = p_order_id
  ) INTO v_has_res;

  IF v_pd_mode AND NOT v_has_res THEN
    RAISE EXCEPTION 'PD warehouse-stock order % has no reservations to deduct.', p_order_id;
  END IF;

  IF v_has_res THEN
    IF EXISTS (
      SELECT 1
      FROM (
        SELECT upper(btrim(q.sage_code)) AS sage_code, sum(q.quantity) AS quantity, min(q.unit) AS unit
        FROM public.pd_warehouse_requirements(p_order_id) q
        GROUP BY upper(btrim(q.sage_code))
      ) req
      FULL OUTER JOIN (
        SELECT upper(btrim(r.sage_code)) AS sage_code, r.quantity, r.unit
        FROM public.pd_warehouse_reservations r
        WHERE r.order_id = p_order_id
      ) res USING (sage_code)
      WHERE req.sage_code IS NULL
         OR res.sage_code IS NULL
         OR abs(req.quantity - res.quantity) > 1e-8
         OR req.unit IS DISTINCT FROM res.unit
    ) THEN
      RAISE EXCEPTION 'PD reservations for order % do not match the frozen recipe.', p_order_id;
    END IF;

    FOR v_res IN
      SELECT sage_code, quantity, unit, actor_id
      FROM public.pd_warehouse_reservations
      WHERE order_id = p_order_id
      ORDER BY sage_code
    LOOP
      SELECT id INTO v_rm_id
      FROM public.raw_materials
      WHERE upper(btrim(coalesce(nullif(sage_code, ''), code))) = upper(btrim(v_res.sage_code))
      ORDER BY id
      LIMIT 1;

      IF v_rm_id IS NULL THEN
        RAISE EXCEPTION 'Missing raw_materials mapping for PD reservation item %.', v_res.sage_code;
      END IF;

      v_note := 'PD warehouse deduction: ' || upper(btrim(v_res.sage_code));
      IF NOT EXISTS (
        SELECT 1
        FROM public.stock_movements
        WHERE movement_type = 'production_input'
          AND reference_type = 'pd_warehouse_reservation'
          AND reference_id = p_order_id
          AND raw_material_id = v_rm_id
          AND notes = v_note
      ) THEN
        UPDATE public.warehouse_stock_balances
        SET quantity = quantity - v_res.quantity,
            updated_at = now()
        WHERE raw_material_id = v_rm_id
          AND warehouse_id = v_pd_id
          AND quantity >= v_res.quantity;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Insufficient or missing PD warehouse balance for % during finalization.', v_res.sage_code;
        END IF;

        INSERT INTO public.stock_movements (
          movement_type, reference_type, reference_id, raw_material_id, warehouse_id,
          quantity, unit, batch_number, movement_date, performed_by, notes
        ) VALUES (
          'production_input', 'pd_warehouse_reservation', p_order_id, v_rm_id, v_pd_id,
          -v_res.quantity, v_res.unit, COALESCE(p_batch_number, ''), now(), v_res.actor_id, v_note
        );
        v_inserted := v_inserted + 1;
      END IF;
    END LOOP;
  END IF;

  UPDATE public.production_order_packaging
  SET actual_qty = planned_qty
  WHERE production_order_id = p_order_id
    AND COALESCE(actual_qty, 0) = 0
    AND planned_qty > 0;

  IF NOT v_has_res THEN
    FOR v_pkg IN
      SELECT id, item_code, planned_qty, unit
      FROM public.production_order_packaging
      WHERE production_order_id = p_order_id
        AND planned_qty > 0
      ORDER BY item_code, id
    LOOP
      SELECT id INTO v_rm_id
      FROM public.raw_materials
      WHERE upper(btrim(coalesce(nullif(sage_code, ''), code))) = upper(btrim(v_pkg.item_code))
      ORDER BY id
      LIMIT 1;

      IF v_rm_id IS NULL THEN
        RAISE EXCEPTION 'Missing raw_materials mapping for packaging item %.', v_pkg.item_code;
      END IF;

      v_note := 'PD packaging deduction: ' || upper(btrim(v_pkg.item_code));
      IF NOT EXISTS (
        SELECT 1
        FROM public.stock_movements
        WHERE movement_type = 'production_input'
          AND reference_type = 'production_order_packaging'
          AND reference_id = v_pkg.id
          AND raw_material_id = v_rm_id
          AND notes = v_note
      ) THEN
        UPDATE public.warehouse_stock_balances
        SET quantity = quantity - v_pkg.planned_qty,
            updated_at = now()
        WHERE raw_material_id = v_rm_id
          AND warehouse_id = v_pd_id
          AND quantity >= v_pkg.planned_qty;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Insufficient or missing PD warehouse balance for packaging % during finalization.', v_pkg.item_code;
        END IF;

        INSERT INTO public.stock_movements (
          movement_type, reference_type, reference_id, raw_material_id, warehouse_id,
          quantity, unit, batch_number, movement_date, notes
        ) VALUES (
          'production_input', 'production_order_packaging', v_pkg.id, v_rm_id, v_pd_id,
          -v_pkg.planned_qty, COALESCE(v_pkg.unit, 'bags'), COALESCE(p_batch_number, ''), now(), v_note
        );
        v_inserted := v_inserted + 1;
      END IF;
    END LOOP;
  END IF;

  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.record_pd_warehouse_deductions_once(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.finalize_sage_manufacturing_completion(
  p_order_id uuid,
  p_event_id uuid,
  p_sage_result jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_event public.sync_log%ROWTYPE;
  v_order public.production_orders%ROWTYPE;
  v_has_claim boolean;
  v_process_ref text;
  v_message text;
BEGIN
  IF p_order_id IS NULL OR p_event_id IS NULL OR p_sage_result IS NULL THEN
    RAISE EXCEPTION 'Order ID, event ID, and Sage result are required to finalize manufacturing completion.';
  END IF;

  IF (p_sage_result ->> 'status') IS DISTINCT FROM 'posted' THEN
    RAISE EXCEPTION 'Sage manufacturing completion must report status = posted before MES finalization.';
  END IF;

  IF NULLIF(p_sage_result ->> 'sdkStatus', '') IS NOT NULL
     AND (p_sage_result ->> 'sdkStatus') NOT IN ('posted', 'already-posted') THEN
    RAISE EXCEPTION 'Unexpected Sage SDK status % for manufacturing completion.', p_sage_result ->> 'sdkStatus';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('sage-manufacturing:' || p_order_id::text, 0));

  SELECT * INTO v_event
  FROM public.sync_log
  WHERE id = p_event_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sage manufacturing completion event % was not found.', p_event_id;
  END IF;

  IF v_event.event_type IS DISTINCT FROM 'production_completed'
     OR v_event.reference_type IS DISTINCT FROM 'production_orders'
     OR v_event.reference_id IS DISTINCT FROM p_order_id THEN
    RAISE EXCEPTION 'Event % does not match production order % completion.', p_event_id, p_order_id;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.sage_manufacturing_attempts a
    WHERE a.production_order_id = p_order_id
      AND a.event_type = 'production_completed'
      AND a.event_id = p_event_id
  ) INTO v_has_claim;

  IF NOT v_has_claim THEN
    RAISE EXCEPTION 'Sage manufacturing completion event % has not been claimed for order %.', p_event_id, p_order_id;
  END IF;

  SELECT * INTO v_order
  FROM public.production_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production order % was not found.', p_order_id;
  END IF;

  v_process_ref := NULLIF(btrim(COALESCE(p_sage_result ->> 'processReference', '')), '');
  IF v_process_ref IS NOT NULL
     AND v_order.sage_mfp_reference IS NOT NULL
     AND v_order.sage_mfp_reference IS DISTINCT FROM v_process_ref THEN
    RAISE EXCEPTION 'Production order % Sage reference % does not match posted processReference %.',
      p_order_id, v_order.sage_mfp_reference, v_process_ref;
  END IF;

  -- Idempotent replay when this exact claimed event and order were already finalized together.
  IF v_event.status = 'success' AND v_order.status = 'completed' THEN
    IF v_process_ref IS NOT NULL
       AND NULLIF(btrim(COALESCE(v_event.sage_response ->> 'processReference', '')), '') IS NOT NULL
       AND NULLIF(btrim(COALESCE(v_event.sage_response ->> 'processReference', '')), '') IS DISTINCT FROM v_process_ref THEN
      RAISE EXCEPTION 'Event % already finalized with Sage reference %, cannot replay with %.',
        p_event_id, v_event.sage_response ->> 'processReference', v_process_ref;
    END IF;
    PERFORM public.record_pd_warehouse_deductions_once(p_order_id, COALESCE(to_jsonb(v_order) ->> 'batch_number', ''));
    RETURN jsonb_build_object(
      'id', v_event.id,
      'status', v_event.status,
      'order_id', v_order.id,
      'order_status', v_order.status
    );
  END IF;

  IF v_event.status NOT IN ('processing', 'failed') THEN
    RAISE EXCEPTION 'Sage manufacturing completion event % is not in processing or failed status (current: %). Reconcile before retry.',
      p_event_id, v_event.status;
  END IF;

  IF v_event.status = 'failed' THEN
    IF (p_sage_result ->> 'sdkStatus') IS DISTINCT FROM 'already-posted'
       OR NULLIF(btrim(COALESCE(p_sage_result ->> 'stage', '')), '') IS DISTINCT FROM 'completed'
       OR v_process_ref IS NULL
       OR NULLIF(btrim(COALESCE(p_sage_result -> 'document' ->> 'documentId', '')), '') IS NULL
       OR NULLIF(btrim(COALESCE(p_sage_result -> 'document' ->> 'item', '')), '') IS NULL
       OR COALESCE((p_sage_result ->> 'quantity')::numeric, 0) <= 0
       OR COALESCE((p_sage_result ->> 'componentValue')::numeric, 0) <= 0
       OR (p_sage_result ->> 'wipNet') IS NULL
       OR (p_sage_result ->> 'wipNet')::numeric <> 0 THEN
      RAISE EXCEPTION 'Recovery from failed event % requires complete, consistent Sage receipt evidence (already-posted, completed, processReference, documentId, item, positive quantity/componentValue, wipNet=0).',
        p_event_id;
    END IF;
    IF NULLIF(btrim(COALESCE(p_sage_result -> 'document' ->> 'warehouse', '')), '') IS NULL
       OR btrim(p_sage_result -> 'document' ->> 'warehouse') !~ '^[0-9]+$'
       OR (btrim(p_sage_result -> 'document' ->> 'warehouse'))::integer <> 19 THEN
      RAISE EXCEPTION 'Recovery Sage receipt must explicitly report PD warehouse 19.';
    END IF;
    IF NULLIF(btrim(COALESCE(to_jsonb(v_order) ->> 'batch_number', '')), '') IS NOT NULL
       AND v_process_ref IS DISTINCT FROM (to_jsonb(v_order) ->> 'batch_number') THEN
      RAISE EXCEPTION 'Recovery Sage processReference % does not match order batch_number %.',
        v_process_ref, to_jsonb(v_order) ->> 'batch_number';
    END IF;
    IF to_regclass('public.formulations') IS NOT NULL
       AND NULLIF(btrim(COALESCE(to_jsonb(v_order) ->> 'formulation_id', '')), '') IS NOT NULL THEN
      IF EXISTS (
        SELECT 1 FROM public.formulations f
        WHERE f.id = (to_jsonb(v_order) ->> 'formulation_id')::uuid
          AND NULLIF(btrim(COALESCE(f.sage_code, '')), '') IS NOT NULL
          AND upper(btrim(f.sage_code)) IS DISTINCT FROM upper(btrim(p_sage_result -> 'document' ->> 'item'))
      ) THEN
        RAISE EXCEPTION 'Recovery Sage receipt item % does not match frozen order formulation.',
          p_sage_result -> 'document' ->> 'item';
      END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM public.production_order_packaging WHERE production_order_id = p_order_id) THEN
      IF (p_sage_result ->> 'quantity')::numeric IS DISTINCT FROM (
        SELECT sum(planned_qty) FROM public.production_order_packaging WHERE production_order_id = p_order_id
      ) THEN
        RAISE EXCEPTION 'Recovery Sage receipt quantity % does not match frozen packaging quantity.',
          p_sage_result ->> 'quantity';
      END IF;
    END IF;
  END IF;

  IF v_order.status IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'Production order % is not in_progress (current: %); reconcile before retry.',
      p_order_id, v_order.status;
  END IF;

  PERFORM public.record_pd_warehouse_deductions_once(p_order_id, COALESCE(to_jsonb(v_order) ->> 'batch_number', ''));

  v_message := COALESCE(
    NULLIF(btrim(COALESCE(p_sage_result ->> 'message', '')), ''),
    'Native Sage manufacturing completion finalized.'
  );

  UPDATE public.sync_log
  SET status = 'success',
      message = v_message,
      sage_response = p_sage_result,
      resolved_at = CASE
        WHEN retried_at IS NOT NULL OR v_event.status = 'failed' THEN COALESCE(resolved_at, now())
        ELSE resolved_at
      END,
      updated_at = now()
  WHERE id = p_event_id;

  UPDATE public.production_orders
  SET status = 'completed',
      actual_end = COALESCE(actual_end, now()),
      sage_mfp_reference = COALESCE(sage_mfp_reference, v_process_ref),
      updated_at = now()
  WHERE id = p_order_id;

  RETURN jsonb_build_object(
    'id', v_event.id,
    'status', 'success',
    'order_id', v_order.id,
    'order_status', 'completed'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_sage_manufacturing_completion(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_sage_manufacturing_completion(uuid, uuid, jsonb) TO service_role;
