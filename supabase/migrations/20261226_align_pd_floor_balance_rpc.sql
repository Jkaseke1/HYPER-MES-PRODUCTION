-- Controlled MES Production Warehouse (PD / Warehouse 19) floor balance alignment.
-- Aligns PlantControl's local operational floor ledger (warehouse_stock_balances
-- for PRODUCTION + stock_movements audit entry) to verified Sage PD (WH 19)
-- or physical stock-take counts.
-- Strictly local to MES: never modifies Sage stock, RM balances, or Buffer reservations.

CREATE OR REPLACE FUNCTION public.align_pd_floor_balance(
  p_raw_material_id uuid,
  p_target_quantity numeric,
  p_aligned_by uuid,
  p_reason text,
  p_reference text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rm record;
  v_pd_warehouse_id uuid;
  v_previous_qty numeric := 0;
  v_delta numeric := 0;
  v_unit text;
  v_reason text;
  v_reference text;
  v_audit_note text;
  v_is_dual_role_raw_material boolean := false;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_aligned_by THEN
    RAISE EXCEPTION 'Authenticated user must match p_aligned_by';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND lower(COALESCE(role, '')) IN (
        'admin', 'administrator', 'md', 'managing_director', 'finance', 'accountant'
      )
  ) THEN
    RAISE EXCEPTION 'Only Finance, Accountant, MD, or an Administrator can align PD floor balances';
  END IF;

  IF p_raw_material_id IS NULL THEN
    RAISE EXCEPTION 'Raw material is required';
  END IF;

  IF p_target_quantity IS NULL
     OR p_target_quantity < 0
     OR p_target_quantity::text IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'Target PD balance must be zero or greater';
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'A written alignment reason is required for the audit trail';
  END IF;

  SELECT id, code, sage_code, name, unit, category
  INTO v_rm
  FROM public.raw_materials
  WHERE id = p_raw_material_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Raw material not found: %', p_raw_material_id;
  END IF;

  SELECT id
  INTO v_pd_warehouse_id
  FROM public.warehouses
  WHERE upper(code) IN ('PRODUCTION', 'PD')
    AND is_active IS TRUE
  ORDER BY (upper(code) = 'PRODUCTION') DESC, id
  LIMIT 1;

  IF v_pd_warehouse_id IS NULL THEN
    RAISE EXCEPTION 'Active Production Warehouse (PRODUCTION / PD) not found';
  END IF;

  -- Dual-role manufactured intermediates (e.g. FFS0001 Full Fat Soya Meal) have a
  -- raw-material category, appear in formulation_ingredients, or carry a PD floor balance.
  v_is_dual_role_raw_material :=
    lower(COALESCE(v_rm.category, '')) IN ('grain', 'protein', 'mineral', 'vitamin', 'additive')
    OR EXISTS (
      SELECT 1
      FROM public.formulation_ingredients fi
      WHERE fi.raw_material_id = p_raw_material_id
    )
    OR EXISTS (
      SELECT 1
      FROM public.warehouse_stock_balances wsb
      WHERE wsb.raw_material_id = p_raw_material_id
        AND wsb.warehouse_id = v_pd_warehouse_id
    );

  IF lower(COALESCE(v_rm.category, '')) IN ('finished_good', 'finished_goods')
     OR (
       NOT v_is_dual_role_raw_material
       AND EXISTS (
         SELECT 1
         FROM public.formulations f
         WHERE (NULLIF(upper(btrim(COALESCE(f.code, ''))), '') IS NOT NULL
                AND upper(btrim(f.code)) IN (
                  upper(btrim(COALESCE(v_rm.code, ''))),
                  upper(btrim(COALESCE(v_rm.sage_code, '')))
                ))
            OR (NULLIF(upper(btrim(COALESCE(f.sage_code, ''))), '') IS NOT NULL
                AND upper(btrim(f.sage_code)) IN (
                  upper(btrim(COALESCE(v_rm.code, ''))),
                  upper(btrim(COALESCE(v_rm.sage_code, '')))
                ))
       )
     ) THEN
    RAISE EXCEPTION 'Finished goods are managed separately and cannot be aligned in the PD raw-material floor ledger';
  END IF;

  SELECT COALESCE(quantity, 0)
  INTO v_previous_qty
  FROM public.warehouse_stock_balances
  WHERE raw_material_id = p_raw_material_id
    AND warehouse_id = v_pd_warehouse_id
  FOR UPDATE;

  IF NOT FOUND THEN
    v_previous_qty := 0;
  END IF;

  v_unit := COALESCE(NULLIF(btrim(COALESCE(v_rm.unit, '')), ''), 'kg');
  v_delta := p_target_quantity - v_previous_qty;
  v_reference := COALESCE(
    NULLIF(btrim(COALESCE(p_reference, '')), ''),
    'PD-ALIGN-' || to_char(now() AT TIME ZONE 'Africa/Harare', 'YYYYMMDD')
  );

  IF abs(v_delta) <= 0.00001 THEN
    RETURN jsonb_build_object(
      'status', 'already_aligned',
      'raw_material_id', p_raw_material_id,
      'code', COALESCE(NULLIF(v_rm.sage_code, ''), v_rm.code),
      'name', v_rm.name,
      'unit', v_unit,
      'warehouse_id', v_pd_warehouse_id,
      'previous_quantity', v_previous_qty,
      'new_quantity', v_previous_qty,
      'delta', 0,
      'reference', v_reference
    );
  END IF;

  INSERT INTO public.warehouse_stock_balances (
    raw_material_id,
    warehouse_id,
    quantity,
    updated_at
  ) VALUES (
    p_raw_material_id,
    v_pd_warehouse_id,
    p_target_quantity,
    now()
  )
  ON CONFLICT (raw_material_id, warehouse_id)
  DO UPDATE SET
    quantity = EXCLUDED.quantity,
    updated_at = EXCLUDED.updated_at;

  v_audit_note := format(
    'PD floor alignment (%s -> %s %s): %s',
    round(v_previous_qty, 4),
    round(p_target_quantity, 4),
    v_unit,
    v_reason
  );

  INSERT INTO public.stock_movements (
    movement_type,
    reference_type,
    reference_id,
    raw_material_id,
    warehouse_id,
    quantity,
    unit,
    batch_number,
    movement_date,
    performed_by,
    notes
  ) VALUES (
    'production_input',
    'pd_balance_alignment',
    NULL,
    p_raw_material_id,
    v_pd_warehouse_id,
    v_delta,
    v_unit,
    v_reference,
    now(),
    p_aligned_by,
    v_audit_note
  );

  RETURN jsonb_build_object(
    'status', 'aligned',
    'raw_material_id', p_raw_material_id,
    'code', COALESCE(NULLIF(v_rm.sage_code, ''), v_rm.code),
    'name', v_rm.name,
    'unit', v_unit,
    'warehouse_id', v_pd_warehouse_id,
    'previous_quantity', v_previous_qty,
    'new_quantity', p_target_quantity,
    'delta', v_delta,
    'reference', v_reference
  );
END;
$$;

REVOKE ALL ON FUNCTION public.align_pd_floor_balance(uuid, numeric, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.align_pd_floor_balance(uuid, numeric, uuid, text, text) TO authenticated, service_role;

COMMENT ON FUNCTION public.align_pd_floor_balance(uuid, numeric, uuid, text, text) IS
  'Aligns a single raw material MES Production Warehouse (PD) floor ledger balance to verified Sage PD or physical stock-take quantity with an auditable stock_movements entry.';
