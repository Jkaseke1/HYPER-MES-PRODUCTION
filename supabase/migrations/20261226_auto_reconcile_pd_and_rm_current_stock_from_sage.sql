-- Option A: Automatic Sage-driven reconciliation for Production Floor (WH 19)
-- and raw_materials.current_stock (WH 18), using the existing
-- trg_reconcile_rm_after_sage_sync trigger on public.sage_stock_balances
-- (zero table lock on sage_stock_balances).
--
-- Strictly additive & non-destructive:
--   * Preserves RM = Sage WH 18 - BUFFER reconciliation untouched.
--   * Never modifies Sage balances, RLS policies, or warehouse configs.
--   * Skips pure Finished Goods so only raw materials, packaging, and dual-role
--     manufactured raw materials (e.g. FFS0001 Full Fat Soya Meal) are tracked
--     in warehouse_stock_balances (PRODUCTION).

CREATE OR REPLACE FUNCTION public.reconcile_pd_balance_from_sage(
  p_raw_material_id uuid,
  p_sage_code text,
  p_sage_qty numeric
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text;
  v_rm_id uuid;
  v_pd_warehouse_id uuid;
  v_target_qty numeric;
BEGIN
  IF p_sage_qty IS NULL
     OR p_sage_qty >= 2147483647
     OR p_sage_qty::text IN ('NaN', 'Infinity', '-Infinity') THEN
    RETURN;
  END IF;

  v_code := upper(btrim(COALESCE(p_sage_code, '')));
  IF v_code IN ('SERVICE ITEM', 'CIF0001', 'DIS0001') THEN
    RETURN;
  END IF;

  SELECT id
  INTO v_pd_warehouse_id
  FROM public.warehouses
  WHERE upper(code) = 'PRODUCTION'
    AND is_active IS TRUE
  LIMIT 1;

  IF v_pd_warehouse_id IS NULL THEN
    RETURN;
  END IF;

  IF p_raw_material_id IS NOT NULL THEN
    v_rm_id := p_raw_material_id;
  ELSIF v_code <> '' THEN
    -- Resolve dual-role manufactured raw materials (e.g. FFS0001 Full Fat Soya Meal)
    -- whose sage_stock_balances row links via formulation_id instead of raw_material_id.
    SELECT rm.id
    INTO v_rm_id
    FROM public.raw_materials rm
    WHERE rm.is_active IS TRUE
      AND upper(btrim(COALESCE(NULLIF(rm.sage_code, ''), rm.code))) = v_code
      AND (
        lower(COALESCE(rm.category, '')) IN ('grain', 'protein', 'mineral', 'vitamin', 'additive')
        OR EXISTS (
          SELECT 1
          FROM public.formulation_ingredients fi
          WHERE fi.raw_material_id = rm.id
        )
        OR EXISTS (
          SELECT 1
          FROM public.warehouse_stock_balances wsb
          WHERE wsb.raw_material_id = rm.id
            AND wsb.warehouse_id = v_pd_warehouse_id
        )
      )
    ORDER BY rm.id
    LIMIT 1;
  END IF;

  IF v_rm_id IS NULL THEN
    RETURN;
  END IF;

  v_target_qty := GREATEST(p_sage_qty, 0);

  INSERT INTO public.warehouse_stock_balances (
    raw_material_id,
    warehouse_id,
    quantity,
    updated_at
  ) VALUES (
    v_rm_id,
    v_pd_warehouse_id,
    v_target_qty,
    now()
  )
  ON CONFLICT (raw_material_id, warehouse_id)
  DO UPDATE SET
    quantity = EXCLUDED.quantity,
    updated_at = EXCLUDED.updated_at
  WHERE warehouse_stock_balances.quantity IS DISTINCT FROM EXCLUDED.quantity;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_rm_balance_after_sage_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.warehouse_id = 18 THEN
    IF NEW.raw_material_id IS NOT NULL THEN
      PERFORM public.reconcile_transferable_rm_balance(NEW.raw_material_id);
      IF NEW.quantity IS NOT NULL
         AND NEW.quantity < 2147483647
         AND NEW.quantity::text NOT IN ('NaN', 'Infinity', '-Infinity') THEN
        UPDATE public.raw_materials
        SET current_stock = GREATEST(NEW.quantity, 0),
            updated_at = now()
        WHERE id = NEW.raw_material_id
          AND current_stock IS DISTINCT FROM GREATEST(NEW.quantity, 0);
      END IF;
    END IF;
  ELSIF NEW.warehouse_id = 19 THEN
    PERFORM public.reconcile_pd_balance_from_sage(
      NEW.raw_material_id,
      NEW.sage_code,
      NEW.quantity
    );
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_pd_balance_from_sage(uuid, text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_pd_balance_from_sage(uuid, text, numeric) TO service_role;

REVOKE ALL ON FUNCTION public.reconcile_rm_balance_after_sage_sync() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_rm_balance_after_sage_sync() TO service_role;
