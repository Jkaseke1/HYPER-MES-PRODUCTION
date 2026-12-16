-- Allow Admin (and MD / Finance) to correct the raw material and/or quantity
-- on an Internal Stock Transfer (IST) line while it is still in Buffer
-- (awaiting PD receipt and not yet queued/posted to Sage).
-- Atomically reverses the old Buffer reservation, applies the new Buffer
-- reservation, logs stock_movements audit rows, and reconciles transferable RM.

CREATE OR REPLACE FUNCTION public.admin_edit_buffer_material_transfer(
  p_transfer_id uuid,
  p_new_raw_material_id uuid,
  p_new_quantity numeric,
  p_edited_by uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_transfer public.material_transfers%ROWTYPE;
  v_old_rm record;
  v_new_rm record;
  v_old_buffer_qty numeric;
  v_reason text;
  v_audit_note text;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_edited_by THEN
    RAISE EXCEPTION 'Authenticated user must match p_edited_by';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND lower(COALESCE(role, '')) IN ('admin', 'administrator', 'md', 'managing_director', 'finance')
  ) THEN
    RAISE EXCEPTION 'Only an Administrator, MD, or Finance user can edit an IST transfer line';
  END IF;

  IF p_new_raw_material_id IS NULL THEN
    RAISE EXCEPTION 'Replacement raw material is required';
  END IF;

  IF p_new_quantity IS NULL OR p_new_quantity <= 0 THEN
    RAISE EXCEPTION 'Quantity must be greater than zero';
  END IF;

  SELECT * INTO v_transfer
  FROM public.material_transfers
  WHERE id = p_transfer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transfer line not found: %', p_transfer_id;
  END IF;

  IF v_transfer.status <> 'in_buffer' THEN
    RAISE EXCEPTION 'Only transfers still awaiting PD receipt (in_buffer) can be edited. Current status: %', v_transfer.status;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.sync_log
    WHERE event_type = 'material_transfer_to_production'
      AND (payload->>'transfer_id') = p_transfer_id::text
      AND status IN ('pending', 'processing', 'success', 'retry')
  ) THEN
    RAISE EXCEPTION 'This transfer line is already queued or posted to Sage and cannot be edited here';
  END IF;

  -- Prevent duplicate material inside the same IST bundle
  IF p_new_raw_material_id <> v_transfer.raw_material_id AND v_transfer.transfer_batch_key IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
      FROM public.material_transfers
      WHERE transfer_batch_key = v_transfer.transfer_batch_key
        AND id <> p_transfer_id
        AND raw_material_id = p_new_raw_material_id
        AND status IN ('in_buffer', 'approved', 'in_transit', 'received')
    ) THEN
      RAISE EXCEPTION 'That raw material already exists on another line in this IST. Edit its quantity instead of duplicating it.';
    END IF;
  END IF;

  SELECT id, code, name, unit INTO v_old_rm
  FROM public.raw_materials
  WHERE id = v_transfer.raw_material_id;

  SELECT id, code, name, unit INTO v_new_rm
  FROM public.raw_materials
  WHERE id = p_new_raw_material_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected raw material not found: %', p_new_raw_material_id;
  END IF;

  v_reason := COALESCE(NULLIF(btrim(COALESCE(p_reason, '')), ''), 'Admin material correction before PD receipt');
  v_audit_note := format(
    'Admin edit (%s): %s (%s %s) -> %s (%s %s). Reason: %s',
    COALESCE(v_transfer.purpose, v_transfer.transfer_number),
    COALESCE(v_old_rm.code, v_transfer.raw_material_id::text),
    v_transfer.quantity,
    COALESCE(v_transfer.unit, 'kg'),
    COALESCE(v_new_rm.code, p_new_raw_material_id::text),
    p_new_quantity,
    COALESCE(NULLIF(v_new_rm.unit, ''), v_transfer.unit, 'kg'),
    v_reason
  );

  -- Release old Buffer reservation (clamped so we never drive buffer negative)
  IF v_transfer.buffer_warehouse_id IS NOT NULL THEN
    SELECT COALESCE(quantity, 0) INTO v_old_buffer_qty
    FROM public.warehouse_stock_balances
    WHERE raw_material_id = v_transfer.raw_material_id
      AND warehouse_id = v_transfer.buffer_warehouse_id
    FOR UPDATE;

    IF COALESCE(v_old_buffer_qty, 0) > 0 THEN
      PERFORM public.update_warehouse_balance(
        v_transfer.raw_material_id,
        v_transfer.buffer_warehouse_id,
        -LEAST(COALESCE(v_old_buffer_qty, 0), v_transfer.quantity)
      );
    END IF;

    -- Apply new Buffer reservation
    PERFORM public.update_warehouse_balance(
      p_new_raw_material_id,
      v_transfer.buffer_warehouse_id,
      p_new_quantity
    );

    -- Record audit stock_movements
    INSERT INTO public.stock_movements (
      movement_type, reference_type, reference_id, raw_material_id, warehouse_id,
      quantity, unit, movement_date, performed_by, notes
    ) VALUES
      (
        'adjustment', 'material_transfer', p_transfer_id, v_transfer.raw_material_id,
        v_transfer.buffer_warehouse_id, -v_transfer.quantity, COALESCE(v_transfer.unit, 'kg'),
        now(), p_edited_by, 'Admin IST edit (removed): ' || v_audit_note
      ),
      (
        'transfer', 'material_transfer', p_transfer_id, p_new_raw_material_id,
        v_transfer.buffer_warehouse_id, p_new_quantity, COALESCE(NULLIF(v_new_rm.unit, ''), v_transfer.unit, 'kg'),
        now(), p_edited_by, 'Admin IST edit (applied): ' || v_audit_note
      );
  END IF;

  -- Update the transfer line itself
  UPDATE public.material_transfers
  SET raw_material_id = p_new_raw_material_id,
      quantity = p_new_quantity,
      unit = COALESCE(NULLIF(v_new_rm.unit, ''), v_transfer.unit, 'kg'),
      notes = CASE
        WHEN COALESCE(btrim(notes), '') = '' THEN v_audit_note
        ELSE notes || E'\n' || v_audit_note
      END,
      updated_at = now()
  WHERE id = p_transfer_id;

  -- Reconcile transferable RM balances if helper function exists
  BEGIN
    PERFORM public.reconcile_transferable_rm_balance(v_transfer.raw_material_id);
    IF p_new_raw_material_id <> v_transfer.raw_material_id THEN
      PERFORM public.reconcile_transferable_rm_balance(p_new_raw_material_id);
    END IF;
  EXCEPTION WHEN undefined_function THEN
    NULL;
  END;

  RETURN jsonb_build_object(
    'transfer_id', p_transfer_id,
    'old_code', v_old_rm.code,
    'new_code', v_new_rm.code,
    'new_name', v_new_rm.name,
    'new_quantity', p_new_quantity
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_edit_buffer_material_transfer(uuid, uuid, numeric, uuid, text)
  TO authenticated, service_role;
