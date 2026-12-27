-- Stock Take Readiness & Dynamic Opening Balance Cutover (ready for 3 Jan 2027)
-- 1. Deactivate verified dead 0-movement/0-ingredient/0-stock codes (BSC/50, ASHIE)
--    that caused ST-2026-001 Sage snapshot lookup failures.
-- 2. Upgrade refresh_rm_stock_dashboard to dynamically anchor to the latest
--    opening_balance_YYYY_MM_DD cutover <= p_to_date (preserving Sep 2026 history
--    and automatically switching to 2027-01-03 once cutover is recorded).
-- 3. Add controlled set_rm_opening_balance_cutover RPC so Finance/Admin can lock
--    verified Sage RM (WH 18) balances as the new Opening Balance on 3 Jan 2027.

UPDATE public.raw_materials
SET is_active = false,
    updated_at = now()
WHERE is_active IS TRUE
  AND upper(btrim(code)) IN ('BSC/50', 'ASHIE')
  AND COALESCE(current_stock, 0) = 0
  AND NOT EXISTS (SELECT 1 FROM public.stock_movements sm WHERE sm.raw_material_id = raw_materials.id)
  AND NOT EXISTS (SELECT 1 FROM public.formulation_ingredients fi WHERE fi.raw_material_id = raw_materials.id);

CREATE OR REPLACE FUNCTION public.refresh_rm_stock_dashboard(
  p_to_date date DEFAULT CURRENT_DATE
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows integer;
  v_baseline_ref text;
  v_baseline_date date;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND lower(COALESCE(role, '')) IN (
        'admin', 'administrator', 'md', 'managing_director',
        'finance', 'accountant', 'raw_material_manager', 'warehouse_manager'
      )
  ) THEN
    RAISE EXCEPTION 'You are not permitted to refresh raw-material reporting';
  END IF;

  -- Discover the latest opening_balance_YYYY_MM_DD cutover <= p_to_date
  SELECT
    sm.reference_type,
    to_date(substring(sm.reference_type from '^opening_balance_(\d{4}_\d{2}_\d{2})$'), 'YYYY_MM_DD')
  INTO v_baseline_ref, v_baseline_date
  FROM public.stock_movements sm
  JOIN public.warehouses w ON w.id = sm.warehouse_id
  WHERE upper(w.code) = 'RM'
    AND sm.reference_type ~ '^opening_balance_\d{4}_\d{2}_\d{2}$'
    AND to_date(substring(sm.reference_type from '^opening_balance_(\d{4}_\d{2}_\d{2})$'), 'YYYY_MM_DD') <= p_to_date
  GROUP BY sm.reference_type
  ORDER BY to_date(substring(sm.reference_type from '^opening_balance_(\d{4}_\d{2}_\d{2})$'), 'YYYY_MM_DD') DESC
  LIMIT 1;

  IF v_baseline_date IS NULL THEN
    RAISE EXCEPTION 'No RM opening balance cutover exists on or before %', p_to_date;
  END IF;

  WITH rm_warehouse AS (
    SELECT id
    FROM public.warehouses
    WHERE upper(code) = 'RM' AND is_active
  ),
  baseline_movements AS (
    SELECT sm.raw_material_id, sum(sm.quantity) AS opening_stock
    FROM public.stock_movements sm
    JOIN rm_warehouse w ON w.id = sm.warehouse_id
    WHERE sm.reference_type = v_baseline_ref
    GROUP BY sm.raw_material_id
  ),
  baseline_snapshots AS (
    -- Preserve legacy 1 Sep 2026 baseline_snapshots fallback only for the original cutover
    SELECT DISTINCT ON (s.raw_material_id)
      s.raw_material_id,
      s.raw_material_name,
      s.opening_stock
    FROM public.rm_daily_snapshots s
    WHERE v_baseline_ref = 'opening_balance_2026_09_01'
      AND s.snapshot_date = v_baseline_date
      AND s.raw_material_id IS NOT NULL
    ORDER BY s.raw_material_id, s.created_at
  ),
  materials AS (
    SELECT
      rm.id AS raw_material_id,
      rm.name AS raw_material_name,
      coalesce(
        CASE WHEN v_baseline_ref = 'opening_balance_2026_09_01' THEN coalesce(bs.opening_stock, bm.opening_stock) ELSE bm.opening_stock END,
        0
      ) AS opening_stock
    FROM public.raw_materials rm
    LEFT JOIN baseline_snapshots bs ON bs.raw_material_id = rm.id
    LEFT JOIN baseline_movements bm ON bm.raw_material_id = rm.id
    WHERE rm.is_active
      AND lower(coalesce(rm.unit, 'kg')) = 'kg'
      AND (
        bs.raw_material_id IS NOT NULL
        OR bm.raw_material_id IS NOT NULL
        OR EXISTS (
          SELECT 1
          FROM public.stock_movements sm
          JOIN rm_warehouse w ON w.id = sm.warehouse_id
          WHERE sm.raw_material_id = rm.id
            AND sm.reference_type NOT LIKE 'opening_balance_%'
            AND (sm.movement_date AT TIME ZONE 'Africa/Harare')::date >= v_baseline_date
        )
      )
  ),
  report_dates AS (
    SELECT generate_series(v_baseline_date, p_to_date, interval '1 day')::date AS snapshot_date
  ),
  ledger AS (
    SELECT
      sm.raw_material_id,
      (sm.movement_date AT TIME ZONE 'Africa/Harare')::date AS movement_date,
      sm.quantity
    FROM public.stock_movements sm
    JOIN rm_warehouse w ON w.id = sm.warehouse_id
    WHERE sm.reference_type NOT LIKE 'opening_balance_%'
      AND (sm.movement_date AT TIME ZONE 'Africa/Harare')::date >= v_baseline_date
      AND (sm.movement_date AT TIME ZONE 'Africa/Harare')::date <= p_to_date
  ),
  calculated AS (
    SELECT
      d.snapshot_date,
      m.raw_material_id,
      m.raw_material_name,
      coalesce(m.opening_stock, 0)
        + coalesce(sum(l.quantity) FILTER (
          WHERE l.movement_date < GREATEST(date_trunc('month', d.snapshot_date)::date, v_baseline_date)
        ), 0) AS opening_stock,
      coalesce(sum(l.quantity) FILTER (
        WHERE l.movement_date >= GREATEST(date_trunc('month', d.snapshot_date)::date, v_baseline_date)
          AND l.movement_date <= d.snapshot_date
          AND l.quantity > 0
      ), 0) AS mtd_receipts,
      abs(coalesce(sum(l.quantity) FILTER (
        WHERE l.movement_date >= GREATEST(date_trunc('month', d.snapshot_date)::date, v_baseline_date)
          AND l.movement_date <= d.snapshot_date
          AND l.quantity < 0
      ), 0)) AS issues_to_production,
      coalesce(m.opening_stock, 0) + coalesce(sum(l.quantity) FILTER (
        WHERE l.movement_date <= d.snapshot_date
      ), 0) AS system_stock
    FROM report_dates d
    CROSS JOIN materials m
    LEFT JOIN ledger l ON l.raw_material_id = m.raw_material_id
    GROUP BY d.snapshot_date, m.raw_material_id, m.raw_material_name, m.opening_stock
  )
  INSERT INTO public.rm_daily_snapshots (
    snapshot_date,
    raw_material_name,
    raw_material_id,
    opening_stock,
    opening_stock_base_date,
    mtd_receipts,
    issues_to_production,
    physical_stock,
    system_stock
  )
  SELECT
    c.snapshot_date,
    c.raw_material_name,
    c.raw_material_id,
    c.opening_stock,
    GREATEST(date_trunc('month', c.snapshot_date)::date, v_baseline_date) - 1,
    c.mtd_receipts,
    c.issues_to_production,
    NULL,
    c.system_stock
  FROM calculated c
  ON CONFLICT (snapshot_date, raw_material_name)
  DO UPDATE SET
    raw_material_id = EXCLUDED.raw_material_id,
    opening_stock = EXCLUDED.opening_stock,
    opening_stock_base_date = EXCLUDED.opening_stock_base_date,
    mtd_receipts = EXCLUDED.mtd_receipts,
    issues_to_production = EXCLUDED.issues_to_production,
    system_stock = EXCLUDED.system_stock,
    updated_at = now();

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_rm_opening_balance_cutover(
  p_cutover_date date,
  p_set_by uuid,
  p_reason text,
  p_stock_take_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rm_warehouse_id uuid;
  v_ref_type text;
  v_batch_no text;
  v_reason text;
  v_inserted integer := 0;
  v_refreshed integer := 0;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_set_by THEN
    RAISE EXCEPTION 'Authenticated user must match p_set_by';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND lower(COALESCE(role, '')) IN (
        'admin', 'administrator', 'md', 'managing_director',
        'finance', 'accountant', 'raw_material_manager', 'warehouse_manager'
      )
  ) THEN
    RAISE EXCEPTION 'Only Admin, MD, Finance, Accountant, or Warehouse Manager can set an Opening Balance Cutover';
  END IF;

  IF p_cutover_date IS NULL THEN
    RAISE EXCEPTION 'Cutover date is required';
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'A written reason is required to record an Opening Balance Cutover';
  END IF;

  SELECT id
  INTO v_rm_warehouse_id
  FROM public.warehouses
  WHERE upper(code) = 'RM'
    AND is_active IS TRUE
  LIMIT 1;

  IF v_rm_warehouse_id IS NULL THEN
    RAISE EXCEPTION 'Active RM Warehouse not found';
  END IF;

  v_ref_type := 'opening_balance_' || to_char(p_cutover_date, 'YYYY_MM_DD');
  v_batch_no := 'OPEN-' || to_char(p_cutover_date, 'YYYYMMDD');

  -- Idempotent replacement for this specific cutover date only (historical cutovers remain untouched)
  DELETE FROM public.stock_movements
  WHERE warehouse_id = v_rm_warehouse_id
    AND reference_type = v_ref_type;

  WITH sage_rm_opening AS (
    SELECT DISTINCT ON (rm.id)
      rm.id AS raw_material_id,
      COALESCE(NULLIF(btrim(COALESCE(rm.unit, '')), ''), 'kg') AS unit,
      GREATEST(COALESCE(ssb.quantity, rm.current_stock, 0), 0) AS opening_qty
    FROM public.raw_materials rm
    LEFT JOIN public.sage_stock_balances ssb
      ON ssb.warehouse_id = 18
     AND ssb.quantity IS NOT NULL
     AND ssb.quantity < 2147483647
     AND (
       ssb.raw_material_id = rm.id
       OR (
         ssb.raw_material_id IS NULL
         AND upper(btrim(COALESCE(ssb.sage_code, ''))) = upper(btrim(COALESCE(NULLIF(rm.sage_code, ''), rm.code)))
       )
     )
    WHERE rm.is_active IS TRUE
      AND upper(btrim(COALESCE(NULLIF(rm.sage_code, ''), rm.code))) NOT IN ('SERVICE ITEM', 'CIF0001', 'DIS0001')
      AND lower(COALESCE(rm.category, '')) NOT IN ('finished_good', 'finished_goods')
      AND (
        lower(COALESCE(rm.category, '')) IN ('grain', 'protein', 'mineral', 'vitamin', 'additive')
        OR EXISTS (SELECT 1 FROM public.formulation_ingredients fi WHERE fi.raw_material_id = rm.id)
        OR NOT EXISTS (
          SELECT 1
          FROM public.formulations f
          WHERE upper(btrim(COALESCE(NULLIF(f.sage_code, ''), f.code, ''))) = upper(btrim(COALESCE(NULLIF(rm.sage_code, ''), rm.code)))
        )
      )
      AND GREATEST(COALESCE(ssb.quantity, rm.current_stock, 0), 0) > 0
    ORDER BY rm.id, (ssb.raw_material_id IS NOT NULL) DESC, ssb.last_synced_at DESC NULLS LAST
  )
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
  )
  SELECT
    'adjustment',
    v_ref_type,
    p_stock_take_id,
    s.raw_material_id,
    v_rm_warehouse_id,
    s.opening_qty,
    s.unit,
    v_batch_no,
    (p_cutover_date::timestamp AT TIME ZONE 'Africa/Harare'),
    p_set_by,
    format('Verified RM opening balance cutover (%s): %s', to_char(p_cutover_date, 'YYYY-MM-DD'), v_reason)
  FROM sage_rm_opening s;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF p_cutover_date <= CURRENT_DATE THEN
    v_refreshed := public.refresh_rm_stock_dashboard(CURRENT_DATE);
  ELSE
    v_refreshed := public.refresh_rm_stock_dashboard(p_cutover_date);
  END IF;

  RETURN jsonb_build_object(
    'status', 'cutover_recorded',
    'cutover_date', p_cutover_date,
    'reference_type', v_ref_type,
    'materials_recorded', v_inserted,
    'snapshot_rows_refreshed', v_refreshed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_rm_stock_dashboard(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_rm_stock_dashboard(date) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.set_rm_opening_balance_cutover(date, uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_rm_opening_balance_cutover(date, uuid, text, uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.set_rm_opening_balance_cutover(date, uuid, text, uuid) IS
  'Snapshots live verified Sage RM (WH 18) balances as a new Opening Balance Cutover for DRS & Monthly RM Reconciliation from p_cutover_date forward.';
