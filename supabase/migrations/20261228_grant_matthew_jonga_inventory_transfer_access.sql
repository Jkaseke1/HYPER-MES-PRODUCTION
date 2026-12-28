-- Grant Matthew Jonga (accounts05@hyperfeeds.co.zw / profile f78a056b-dd40-43b6-97c0-6396fda1733f)
-- full operational Inventory & Material Transfer permissions without changing his 'finance' role
-- or expanding permissions for any other Finance user.
--
-- Strictly additive & non-destructive:
--   * Zero table locks, zero data/config updates, zero RLS policy drops.
--   * Preserves Matthew Jonga's existing 'finance' role and permissions intact.
--   * Never grants 'admin', 'md', 'maintenance_tech', or 'procurement' privileges.

CREATE OR REPLACE FUNCTION public.is_matthew_jonga_inventory_user(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p_user_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.profiles
      WHERE id = p_user_id
        AND (
          id = 'f78a056b-dd40-43b6-97c0-6396fda1733f'::uuid
          OR lower(btrim(COALESCE(email, ''))) = 'accounts05@hyperfeeds.co.zw'
        )
    );
$$;

CREATE OR REPLACE FUNCTION public.has_mes_role(p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND (
        role = ANY(p_roles)
        OR (
          public.is_matthew_jonga_inventory_user(id)
          AND p_roles && ARRAY[
            'raw_material_manager',
            'rm_manager',
            'warehouse_manager',
            'warehouse_clerk',
            'weighbridge',
            'weigh_bridge'
          ]::text[]
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.request_material_transfer_sage_refresh(p_material_ids uuid[])
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_log_id uuid;
  v_reference_id uuid := gen_random_uuid();
  v_ids uuid[];
  v_codes text[];
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'You must be signed in to refresh Sage stock'; END IF;
  IF NOT (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role IN ('admin', 'md', 'production_manager', 'supervisor',
                     'warehouse_manager', 'warehouse_clerk', 'raw_material_manager',
                     'rm_manager', 'logistics')
    )
    OR public.is_matthew_jonga_inventory_user(auth.uid())
  ) THEN RAISE EXCEPTION 'This role cannot request Sage stock for material transfers'; END IF;
  IF COALESCE(cardinality(p_material_ids), 0) = 0 OR cardinality(p_material_ids) > 20 THEN
    RAISE EXCEPTION 'Select between one and 20 materials to refresh';
  END IF;

  SELECT array_agg(id ORDER BY id), array_agg(upper(coalesce(nullif(sage_code, ''), code)) ORDER BY id)
  INTO v_ids, v_codes
  FROM public.raw_materials
  WHERE id = ANY(p_material_ids) AND is_active;

  IF COALESCE(cardinality(v_ids), 0) <> cardinality(ARRAY(SELECT DISTINCT unnest(p_material_ids)))
     OR EXISTS (SELECT 1 FROM unnest(v_codes) AS code WHERE code IS NULL OR code = '') THEN
    RAISE EXCEPTION 'Every selected material must be active and have a Sage item code';
  END IF;

  INSERT INTO public.sync_log (event_type, reference_type, reference_id, status, message, details)
  VALUES (
    'sage_stock_refresh', 'sage_stock', v_reference_id, 'pending',
    'Queued to read live Sage RM stock before material transfer',
    jsonb_build_object('materialIds', v_ids, 'itemCodes', v_codes, 'warehouseCodes', jsonb_build_array('RM'), 'requestedBy', auth.uid())
  )
  RETURNING id INTO v_log_id;

  RETURN v_log_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_material_transfer_to_buffer(
  p_raw_material_id uuid,
  p_from_warehouse_id uuid,
  p_quantity numeric,
  p_unit text,
  p_transfer_date date,
  p_purpose text,
  p_notes text,
  p_production_order_id uuid,
  p_requested_by uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_transfer_id uuid;
  v_buffer_warehouse_id uuid;
  v_rm_balance numeric;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_requested_by THEN
    RAISE EXCEPTION 'Authenticated user must request the transfer';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Transfer quantity must be greater than zero';
  END IF;
  IF NOT (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role IN ('admin', 'md', 'production_manager', 'supervisor',
                     'warehouse_manager', 'warehouse_clerk', 'raw_material_manager',
                     'rm_manager', 'logistics')
    )
    OR public.is_matthew_jonga_inventory_user(auth.uid())
  ) THEN
    RAISE EXCEPTION 'This role cannot create material transfers';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.warehouses
    WHERE id = p_from_warehouse_id AND upper(code) = 'RM' AND is_active
  ) THEN
    RAISE EXCEPTION 'Transfers must originate from the active RM warehouse';
  END IF;
  SELECT id INTO v_buffer_warehouse_id FROM public.warehouses
  WHERE upper(code) = 'BUFFER' AND is_active LIMIT 1;
  IF v_buffer_warehouse_id IS NULL THEN
    RAISE EXCEPTION 'Active BUFFER warehouse not found';
  END IF;
  SELECT COALESCE(quantity, 0) INTO v_rm_balance
  FROM public.warehouse_stock_balances
  WHERE raw_material_id = p_raw_material_id
    AND warehouse_id = p_from_warehouse_id FOR UPDATE;
  IF COALESCE(v_rm_balance, 0) < p_quantity THEN
    RAISE EXCEPTION 'Insufficient stock in RM Warehouse. Available: %, Required: %',
      COALESCE(v_rm_balance, 0), p_quantity;
  END IF;
  PERFORM public.update_warehouse_balance(p_raw_material_id, p_from_warehouse_id, -p_quantity);
  PERFORM public.update_warehouse_balance(p_raw_material_id, v_buffer_warehouse_id, p_quantity);
  INSERT INTO public.material_transfers (
    raw_material_id, from_warehouse_id, buffer_warehouse_id, quantity, unit,
    transfer_date, purpose, notes, production_order_id, status,
    requested_by, buffer_approved_by, buffer_approved_at
  ) VALUES (
    p_raw_material_id, p_from_warehouse_id, v_buffer_warehouse_id, p_quantity,
    COALESCE(NULLIF(p_unit, ''), 'kg'), COALESCE(p_transfer_date, CURRENT_DATE),
    COALESCE(p_purpose, ''), COALESCE(p_notes, ''), p_production_order_id,
    'in_buffer', p_requested_by, p_requested_by, now()
  ) RETURNING id INTO v_transfer_id;
  INSERT INTO public.stock_movements (
    movement_type, reference_type, reference_id, raw_material_id, warehouse_id,
    quantity, unit, movement_date, performed_by, notes
  ) VALUES (
    'transfer', 'material_transfer', v_transfer_id, p_raw_material_id,
    v_buffer_warehouse_id, p_quantity, COALESCE(NULLIF(p_unit, ''), 'kg'),
    now(), p_requested_by, 'Step 1: RM to Production Buffer'
  );
  RETURN v_transfer_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_material_transfer_to_buffer(
  p_raw_material_id uuid,
  p_from_warehouse_id uuid,
  p_quantity numeric,
  p_unit text,
  p_transfer_date date,
  p_purpose text,
  p_notes text,
  p_production_order_id uuid,
  p_requested_by uuid,
  p_transfer_batch_key uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_transfer_id uuid;
  v_buffer_warehouse_id uuid;
  v_sage_balance numeric;
  v_sage_synced_at timestamptz;
  v_buffer_balance numeric;
  v_available numeric;
  v_transfer_number text;
  v_ist_reference text;
  v_attempt integer := 0;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_requested_by THEN
    RAISE EXCEPTION 'Authenticated user must request the transfer';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Transfer quantity must be greater than zero';
  END IF;
  IF p_transfer_batch_key IS NULL THEN
    RAISE EXCEPTION 'Transfer batch key is required';
  END IF;
  IF NOT (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role IN ('admin', 'md', 'production_manager', 'supervisor',
                     'warehouse_manager', 'warehouse_clerk', 'raw_material_manager',
                     'rm_manager', 'logistics')
    )
    OR public.is_matthew_jonga_inventory_user(auth.uid())
  ) THEN
    RAISE EXCEPTION 'This role cannot create material transfers';
  END IF;

  v_ist_reference := upper(btrim(COALESCE(p_purpose, '')));
  IF v_ist_reference !~ '^HFIST[0-9]+$' THEN
    RAISE EXCEPTION 'IST reference must use the format HFIST followed by digits';
  END IF;

  -- Serialize creation by IST number so concurrent requests cannot duplicate a bundle.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_ist_reference, 0));
  IF EXISTS (
    SELECT 1
    FROM public.material_transfers
    WHERE upper(btrim(COALESCE(purpose, ''))) = v_ist_reference
      AND transfer_batch_key IS DISTINCT FROM p_transfer_batch_key
      AND status <> 'rejected'
      AND reversed_by IS NULL
      AND reversed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'IST % already exists. Open the existing IST or add an approved correction line; a second IST with the same reference cannot be raised.', v_ist_reference;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.material_transfers
    WHERE transfer_batch_key = p_transfer_batch_key
      AND raw_material_id = p_raw_material_id
      AND status IN ('in_buffer', 'approved', 'in_transit', 'received')
  ) THEN
    RAISE EXCEPTION 'This raw material has already been picked up in this transfer. Enter it once and combine the quantity.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.warehouses
    WHERE id = p_from_warehouse_id AND upper(code) = 'RM' AND is_active
  ) THEN
    RAISE EXCEPTION 'Transfers must originate from the active RM warehouse';
  END IF;

  SELECT id INTO v_buffer_warehouse_id
  FROM public.warehouses
  WHERE upper(code) = 'BUFFER' AND is_active
  LIMIT 1;
  IF v_buffer_warehouse_id IS NULL THEN
    RAISE EXCEPTION 'Active BUFFER warehouse not found';
  END IF;

  SELECT quantity, last_synced_at INTO v_sage_balance, v_sage_synced_at
  FROM public.sage_stock_balances
  WHERE raw_material_id = p_raw_material_id AND warehouse_id = 18
  FOR UPDATE;
  IF v_sage_balance IS NULL THEN
    RAISE EXCEPTION 'No Sage RM balance is available for this material. Refresh Sage stock and retry.';
  END IF;
  IF v_sage_synced_at IS NULL OR v_sage_synced_at < now() - interval '2 minutes' THEN
    RAISE EXCEPTION 'Sage RM stock is not current. Refresh live Sage stock before creating the transfer.';
  END IF;

  SELECT COALESCE(quantity, 0) INTO v_buffer_balance
  FROM public.warehouse_stock_balances
  WHERE raw_material_id = p_raw_material_id AND warehouse_id = v_buffer_warehouse_id
  FOR UPDATE;
  v_available := v_sage_balance - COALESCE(v_buffer_balance, 0);
  IF v_available < p_quantity THEN
    RAISE EXCEPTION 'Insufficient Sage RM stock available for transfer. Available: %, Required: %',
      GREATEST(v_available, 0), p_quantity;
  END IF;

  LOOP
    v_transfer_number := 'MT-' || to_char(clock_timestamp(), 'YYYYMMDD') || '-' ||
      lpad((floor(random() * 900000) + 100000)::text, 6, '0');
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.material_transfers WHERE transfer_number = v_transfer_number
    );
    v_attempt := v_attempt + 1;
    IF v_attempt > 10 THEN
      RAISE EXCEPTION 'Could not generate a unique transfer reference. Please retry.';
    END IF;
  END LOOP;

  INSERT INTO public.material_transfers (
    transfer_number, raw_material_id, from_warehouse_id, buffer_warehouse_id,
    quantity, unit, transfer_date, purpose, notes, production_order_id, status,
    requested_by, buffer_approved_by, buffer_approved_at, transfer_batch_key
  ) VALUES (
    v_transfer_number, p_raw_material_id, p_from_warehouse_id, v_buffer_warehouse_id,
    p_quantity, COALESCE(NULLIF(p_unit, ''), 'kg'), COALESCE(p_transfer_date, CURRENT_DATE),
    v_ist_reference, COALESCE(p_notes, ''), p_production_order_id, 'in_buffer',
    p_requested_by, p_requested_by, now(), p_transfer_batch_key
  ) RETURNING id INTO v_transfer_id;

  -- The allocation is a reservation inside PlantControl; Sage RM remains authoritative.
  PERFORM public.update_warehouse_balance(p_raw_material_id, v_buffer_warehouse_id, p_quantity);
  INSERT INTO public.stock_movements (
    movement_type, reference_type, reference_id, raw_material_id, warehouse_id,
    quantity, unit, movement_date, performed_by, notes
  ) VALUES (
    'transfer', 'material_transfer', v_transfer_id, p_raw_material_id, v_buffer_warehouse_id,
    p_quantity, COALESCE(NULLIF(p_unit, ''), 'kg'), now(), p_requested_by,
    'Step 1: RM to Production Buffer (fresh Sage balance verified)'
  );

  PERFORM public.reconcile_transferable_rm_balance(p_raw_material_id);
  RETURN v_transfer_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_material_transfer_bundle(
  p_lines jsonb,
  p_from_warehouse_id uuid,
  p_transfer_date date,
  p_purpose text,
  p_notes text,
  p_production_order_id uuid,
  p_requested_by uuid,
  p_transfer_batch_key uuid
)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_line record; v_ids uuid[] := '{}'; v_id uuid;
  v_expected jsonb; v_existing jsonb; v_ist text := upper(btrim(coalesce(p_purpose, '')));
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_requested_by OR NOT (
    EXISTS (
      SELECT 1 FROM public.profiles WHERE id = auth.uid()
        AND role IN ('admin','production_manager','supervisor','warehouse_manager',
          'warehouse_clerk','raw_material_manager','rm_manager','logistics')
    )
    OR public.is_matthew_jonga_inventory_user(auth.uid())
  ) THEN RAISE EXCEPTION 'This user cannot create material transfers.' USING ERRCODE = '42501'; END IF;
  IF p_transfer_batch_key IS NULL OR v_ist !~ '^HFIST[0-9]+$' THEN
    RAISE EXCEPTION 'A valid IST and request key are required.';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION 'Transfer lines must be an array.';
  END IF;
  IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'Select between one and 20 material lines.';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_lines) AS l(raw_material_id uuid, quantity numeric, unit text)
    WHERE raw_material_id IS NULL OR quantity IS NULL OR quantity <= 0
      OR quantity::text IN ('NaN', 'Infinity', '-Infinity'))
    OR (SELECT count(*) FROM jsonb_to_recordset(p_lines) AS l(raw_material_id uuid))
      <> (SELECT count(DISTINCT raw_material_id) FROM jsonb_to_recordset(p_lines) AS l(raw_material_id uuid)) THEN
    RAISE EXCEPTION 'Each material must appear once with a positive finite quantity.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('material-transfer-batch:' || p_transfer_batch_key::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended(v_ist, 0));
  SELECT jsonb_agg(jsonb_build_object(
    'material', l.raw_material_id, 'quantity', l.quantity, 'unit', coalesce(nullif(l.unit,''),'kg'),
    'warehouse', p_from_warehouse_id, 'date', coalesce(p_transfer_date, current_date),
    'ist', v_ist, 'notes', coalesce(p_notes,''), 'order', p_production_order_id, 'user', p_requested_by
  ) ORDER BY l.raw_material_id) INTO v_expected
  FROM jsonb_to_recordset(p_lines) AS l(raw_material_id uuid, quantity numeric, unit text);

  SELECT jsonb_agg(jsonb_build_object(
    'material', raw_material_id, 'quantity', quantity, 'unit', unit,
    'warehouse', from_warehouse_id, 'date', transfer_date,
    'ist', upper(btrim(purpose)), 'notes', coalesce(notes,''), 'order', production_order_id, 'user', requested_by
  ) ORDER BY raw_material_id), array_agg(id ORDER BY raw_material_id)
  INTO v_existing, v_ids FROM public.material_transfers WHERE transfer_batch_key = p_transfer_batch_key;
  IF v_existing IS NOT NULL THEN
    IF v_existing IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION 'This request key already belongs to a different transfer. Review the existing IST; no additional lines were created.';
    END IF;
    RETURN v_ids;
  END IF;

  v_ids := '{}';
  -- A later line failure rolls back every earlier line and Buffer reservation.
  FOR v_line IN SELECT * FROM jsonb_to_recordset(p_lines)
    AS l(raw_material_id uuid, quantity numeric, unit text) ORDER BY raw_material_id LOOP
    v_id := public.create_material_transfer_to_buffer(
      v_line.raw_material_id, p_from_warehouse_id, v_line.quantity, v_line.unit,
      p_transfer_date, v_ist, p_notes, p_production_order_id, p_requested_by, p_transfer_batch_key);
    v_ids := array_append(v_ids, v_id);
  END LOOP;
  RETURN v_ids;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_material_transfer_request(
  p_transfer_batch_key uuid,
  p_lines jsonb,
  p_from_warehouse_id uuid,
  p_transfer_date date,
  p_purpose text,
  p_notes text,
  p_production_order_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_ist text := upper(btrim(coalesce(p_purpose, '')));
  v_lines jsonb;
  v_count integer;
  v_existing public.material_transfer_requests%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT (
    EXISTS (
      SELECT 1 FROM public.profiles WHERE id = auth.uid()
        AND role IN ('admin','production_manager','supervisor','warehouse_manager',
          'warehouse_clerk','raw_material_manager','rm_manager','logistics')
    )
    OR public.is_matthew_jonga_inventory_user(auth.uid())
  ) THEN RAISE EXCEPTION 'This user cannot create material transfer requests.' USING ERRCODE = '42501'; END IF;
  IF p_transfer_batch_key IS NULL OR v_ist !~ '^HFIST[0-9]+$' THEN
    RAISE EXCEPTION 'A valid IST and request key are required.';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
    OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'Select between one and 20 material lines.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.warehouses
      WHERE id = p_from_warehouse_id AND upper(code) = 'RM' AND is_active) THEN
    RAISE EXCEPTION 'Transfers must originate from the active RM warehouse.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_lines) AS l(raw_material_id uuid, quantity numeric, unit text)
    WHERE raw_material_id IS NULL OR quantity IS NULL OR quantity <= 0
      OR quantity::text IN ('NaN', 'Infinity', '-Infinity')
  ) OR (SELECT count(*) FROM jsonb_to_recordset(p_lines) AS l(raw_material_id uuid))
      <> (SELECT count(DISTINCT raw_material_id) FROM jsonb_to_recordset(p_lines) AS l(raw_material_id uuid)) THEN
    RAISE EXCEPTION 'Each material must appear once with a positive finite quantity.';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
    'raw_material_id', l.raw_material_id,
    'quantity', l.quantity,
    'unit', coalesce(nullif(l.unit, ''), m.unit, 'kg')
  ) ORDER BY l.raw_material_id), count(*)
  INTO v_lines, v_count
  FROM jsonb_to_recordset(p_lines) AS l(raw_material_id uuid, quantity numeric, unit text)
  JOIN public.raw_materials m ON m.id = l.raw_material_id AND m.is_active
    AND coalesce(nullif(l.unit, ''), m.unit, 'kg') = coalesce(m.unit, 'kg')
    AND coalesce(nullif(m.sage_code, ''), nullif(m.code, '')) IS NOT NULL;
  IF coalesce(v_count, 0) <> jsonb_array_length(p_lines) THEN
    RAISE EXCEPTION 'Every line must use an active Sage-linked material and its configured unit.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('material-transfer-ist:' || v_ist, 0));
  SELECT * INTO v_existing FROM public.material_transfer_requests
    WHERE transfer_batch_key = p_transfer_batch_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.requested_by <> auth.uid()
      OR v_existing.purpose <> v_ist
      OR v_existing.transfer_date <> p_transfer_date
      OR v_existing.from_warehouse_id <> p_from_warehouse_id
      OR v_existing.lines <> v_lines
      OR v_existing.notes IS DISTINCT FROM p_notes
      OR v_existing.production_order_id IS DISTINCT FROM p_production_order_id THEN
      RAISE EXCEPTION 'This request key is already attached to different transfer details.';
    END IF;
    IF v_existing.status = 'cancelled' THEN RAISE EXCEPTION 'This transfer request was cancelled.'; END IF;
    RETURN v_existing.id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.material_transfers t
    WHERE upper(btrim(t.purpose)) = v_ist AND t.status <> 'rejected'
      AND t.reversed_at IS NULL AND t.reversed_by IS NULL
  ) THEN RAISE EXCEPTION 'IST % already exists in the transfer register.', v_ist; END IF;
  SELECT id INTO v_id FROM public.material_transfer_requests r
    WHERE upper(btrim(r.purpose)) = v_ist AND r.status NOT IN ('created', 'cancelled')
    LIMIT 1;
  IF v_id IS NOT NULL THEN
    RAISE EXCEPTION 'IST % already has a saved request awaiting review (request %).', v_ist, v_id;
  END IF;

  INSERT INTO public.material_transfer_requests (
    transfer_batch_key, transfer_date, purpose, notes, production_order_id,
    from_warehouse_id, requested_by, lines
  ) VALUES (
    p_transfer_batch_key, p_transfer_date, v_ist, p_notes, p_production_order_id,
    p_from_warehouse_id, auth.uid(), v_lines
  ) RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_material_transfer_request_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> NEW.requested_by THEN
    RAISE EXCEPTION 'Authenticated user must request the transfer';
  END IF;
  IF NOT (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role IN ('admin', 'md', 'production_manager', 'supervisor',
                     'warehouse_manager', 'warehouse_clerk', 'raw_material_manager',
                     'rm_manager', 'logistics')
    )
    OR public.is_matthew_jonga_inventory_user(auth.uid())
  ) THEN
    RAISE EXCEPTION 'This role cannot create material transfers';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_stock_take(p_stock_take_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_take public.stock_takes%ROWTYPE;
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF COALESCE(v_role, '') NOT IN ('admin', 'md', 'warehouse_manager', 'raw_material_manager')
     AND NOT public.is_matthew_jonga_inventory_user(auth.uid()) THEN
    RAISE EXCEPTION 'Only the Raw Materials/Warehouse owner or an administrator can close a stock take.';
  END IF;

  SELECT * INTO v_take
  FROM public.stock_takes
  WHERE id = p_stock_take_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stock take not found.';
  END IF;
  IF v_take.status <> 'FROZEN' THEN
    RAISE EXCEPTION 'Freeze the stock take before closing it.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.stock_take_lines
    WHERE stock_take_id = p_stock_take_id AND counted_qty IS NULL
  ) THEN
    RAISE EXCEPTION 'Every stock-take line must be counted before closing.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.stock_take_lines
    WHERE stock_take_id = p_stock_take_id AND needs_recount
  ) THEN
    RAISE EXCEPTION 'Resolve every flagged recount before closing.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.stock_take_lines
    WHERE stock_take_id = p_stock_take_id
      AND variance <> 0
      AND (approved_by IS NULL OR NULLIF(BTRIM(variance_reason), '') IS NULL)
  ) THEN
    RAISE EXCEPTION 'Every variance requires a Finance-approved written reason before closing.';
  END IF;

  UPDATE public.stock_takes
  SET status = 'CLOSED',
      closed_by = auth.uid(),
      closed_at = NOW()
  WHERE id = p_stock_take_id;

  INSERT INTO public.stock_take_audit_log (
    stock_take_id, action, changed_by, notes
  ) VALUES (
    p_stock_take_id, 'stock_take_closed', auth.uid(),
    'Closed after all counts, recounts, and variance reviews were completed. No automatic Sage or MES stock adjustment was posted.'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_pending_grn_transporter(p_grn_id uuid, p_transporter_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog, pg_temp
AS $$
DECLARE v_grn public.goods_received_notes%ROWTYPE; v_ticket public.weigh_bridge_tickets%ROWTYPE;
  v_transporter public.inbound_transporters%ROWTYPE; v_role text;
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF coalesce(v_role, '') NOT IN ('admin', 'raw_material_manager', 'rm_manager')
     AND NOT public.is_matthew_jonga_inventory_user(auth.uid()) THEN
    RAISE EXCEPTION 'Only Raw Materials or Admin may complete the transporter.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_grn FROM public.goods_received_notes WHERE id = p_grn_id FOR UPDATE;
  IF NOT FOUND OR coalesce(v_grn.status, '') NOT IN ('pending', 'pending_costing', 'pending_finance') THEN
    RAISE EXCEPTION 'Transporter evidence is locked after GRN approval.';
  END IF;
  SELECT * INTO v_ticket FROM public.weigh_bridge_tickets WHERE id = v_grn.weigh_bridge_ticket_id FOR UPDATE;
  IF NOT FOUND OR v_ticket.inbound_transport_mode IS DISTINCT FROM 'company_hired' THEN
    RAISE EXCEPTION 'Weighbridge must select company-hired transport first.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.inbound_transport_claims WHERE weigh_bridge_ticket_id = v_ticket.id) THEN
    RAISE EXCEPTION 'A freight claim already uses this transporter. Ask Admin to review the evidence before changing it.';
  END IF;
  SELECT * INTO v_transporter FROM public.inbound_transporters WHERE id = p_transporter_id AND is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Select an active transporter.'; END IF;
  UPDATE public.weigh_bridge_tickets SET inbound_transporter_id = p_transporter_id,
    haulier_code = v_transporter.transporter_code WHERE id = v_ticket.id;
  UPDATE public.inbound_transporters SET registration_audit = registration_audit ||
    jsonb_build_array(jsonb_build_object('action', 'pending_grn_transporter_completed',
      'grn_id', p_grn_id, 'ticket_id', v_ticket.id, 'previous_transporter_id', v_ticket.inbound_transporter_id,
      'by', auth.uid(), 'at', now())) WHERE id = p_transporter_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_ticket_transporter_before_grn(p_ticket_id uuid, p_transporter_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog, pg_temp
AS $$
DECLARE v_role text; v_transporter public.inbound_transporters%ROWTYPE;
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF coalesce(v_role,'') NOT IN ('admin','raw_material_manager','rm_manager')
     AND NOT public.is_matthew_jonga_inventory_user(auth.uid()) THEN
    RAISE EXCEPTION 'Only Raw Materials or Admin may complete the GRN transporter.' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.weigh_bridge_tickets WHERE id = p_ticket_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Weighbridge ticket not found.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.weigh_bridge_tickets WHERE id = p_ticket_id AND inbound_transport_mode = 'company_hired') THEN
    RAISE EXCEPTION 'Weighbridge must select company-hired transport first. Raw Materials cannot change the transport option.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.goods_received_notes WHERE weigh_bridge_ticket_id = p_ticket_id)
     OR EXISTS (SELECT 1 FROM public.inbound_transport_claims WHERE weigh_bridge_ticket_id = p_ticket_id) THEN
    RAISE EXCEPTION 'Transporter is locked after this ticket is linked to a GRN or freight claim.';
  END IF;
  SELECT * INTO v_transporter FROM public.inbound_transporters WHERE id = p_transporter_id AND is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Select an active transporter.'; END IF;
  UPDATE public.weigh_bridge_tickets SET
    inbound_transporter_id = v_transporter.id, haulier_code = v_transporter.transporter_code,
    inbound_currency_code = v_transporter.default_currency WHERE id = p_ticket_id;
  UPDATE public.inbound_transporters SET registration_audit = registration_audit ||
    jsonb_build_array(jsonb_build_object('action','ticket_linked','ticket',p_ticket_id,'by',auth.uid(),'at',now()))
    WHERE id = p_transporter_id AND sage_registration_status = 'pending';
END;
$$;

CREATE OR REPLACE FUNCTION public.update_pending_grn_transporter_details(
  p_grn_id uuid,
  p_name text,
  p_phone text,
  p_note text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog, pg_temp
AS $$
DECLARE v_grn public.goods_received_notes%ROWTYPE; v_ticket public.weigh_bridge_tickets%ROWTYPE;
  v_transporter public.inbound_transporters%ROWTYPE; v_role text;
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF coalesce(v_role, '') NOT IN ('admin', 'raw_material_manager', 'rm_manager')
     AND NOT public.is_matthew_jonga_inventory_user(auth.uid()) THEN
    RAISE EXCEPTION 'Only Raw Materials or Admin may edit pending transporter details.' USING ERRCODE = '42501';
  END IF;
  IF p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 3 AND 160
    OR length(coalesce(p_phone,'')) > 50 OR length(coalesce(p_note,'')) > 500 THEN
    RAISE EXCEPTION 'Enter a name of 3-160 characters, phone up to 50 and note up to 500 characters.';
  END IF;
  SELECT * INTO v_grn FROM public.goods_received_notes WHERE id = p_grn_id FOR UPDATE;
  IF NOT FOUND OR coalesce(v_grn.status,'') NOT IN ('pending','pending_costing','pending_finance') THEN
    RAISE EXCEPTION 'Transporter evidence is locked after GRN approval.';
  END IF;
  SELECT * INTO v_ticket FROM public.weigh_bridge_tickets WHERE id = v_grn.weigh_bridge_ticket_id FOR UPDATE;
  IF NOT FOUND OR v_ticket.inbound_transport_mode IS DISTINCT FROM 'company_hired' THEN
    RAISE EXCEPTION 'A company-hired ticket is required.';
  END IF;
  SELECT * INTO v_transporter FROM public.inbound_transporters WHERE id = v_ticket.inbound_transporter_id FOR UPDATE;
  IF NOT FOUND OR NOT v_transporter.is_active OR v_transporter.sage_registration_status <> 'pending' THEN
    RAISE EXCEPTION 'Only a new transporter awaiting Finance registration can be edited here.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.inbound_transport_claims WHERE transporter_id = v_transporter.id)
    OR EXISTS (SELECT 1 FROM public.weigh_bridge_tickets WHERE inbound_transporter_id = v_transporter.id AND id <> v_ticket.id) THEN
    RAISE EXCEPTION 'This transporter is shared or has freight evidence. Select a separate new transporter instead of renaming it.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pending_transporter'), hashtext(lower(btrim(p_name))));
  IF EXISTS (SELECT 1 FROM public.inbound_transporters WHERE id <> v_transporter.id
    AND is_active AND lower(btrim(name)) = lower(btrim(p_name))) THEN
    RAISE EXCEPTION 'That transporter already exists. Select it from the transporter list.';
  END IF;
  UPDATE public.inbound_transporters SET name = btrim(p_name), contact_phone = nullif(btrim(p_phone),''),
    registration_note = nullif(btrim(p_note),''), updated_at = now(),
    registration_audit = registration_audit || jsonb_build_array(jsonb_build_object(
      'action','pending_details_updated','grn_id',p_grn_id,'by',auth.uid(),'at',now(),
      'before',jsonb_build_object('name',name,'phone',contact_phone,'note',registration_note),
      'after',jsonb_build_object('name',btrim(p_name),'phone',nullif(btrim(p_phone),''),'note',nullif(btrim(p_note),''))
    )) WHERE id = v_transporter.id;
END;
$$;

REVOKE ALL ON FUNCTION public.is_matthew_jonga_inventory_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_matthew_jonga_inventory_user(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.request_material_transfer_sage_refresh(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_material_transfer_sage_refresh(uuid[]) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_material_transfer_to_buffer(uuid, uuid, numeric, text, date, text, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_material_transfer_to_buffer(uuid, uuid, numeric, text, date, text, text, uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_material_transfer_to_buffer(uuid, uuid, numeric, text, date, text, text, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_material_transfer_to_buffer(uuid, uuid, numeric, text, date, text, text, uuid, uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_material_transfer_bundle(jsonb, uuid, date, text, text, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_material_transfer_bundle(jsonb, uuid, date, text, text, uuid, uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.save_material_transfer_request(uuid, jsonb, uuid, date, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_material_transfer_request(uuid, jsonb, uuid, date, text, text, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.enforce_material_transfer_request_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enforce_material_transfer_request_role() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.finalize_stock_take(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finalize_stock_take(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.complete_pending_grn_transporter(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_pending_grn_transporter(uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.set_ticket_transporter_before_grn(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_ticket_transporter_before_grn(uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_pending_grn_transporter_details(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_pending_grn_transporter_details(uuid, text, text, text) TO authenticated, service_role;
