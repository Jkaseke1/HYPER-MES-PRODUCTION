const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');

const ROOT = path.resolve(__dirname, '..');

const STAGE_A_SCRIPTS = [
  'outputs/pd-stock-mode-candidate/setup.sql',
  'supabase/migrations/20261124213000_guard_manufacturing_attempts.sql',
  'supabase/migrations/20261127222000_finalize_sage_manufacturing_completion.sql',
  'supabase/migrations/20261129174500_add_sage_stock_cost_columns.sql',
];

const STAGE_A_ROLLBACK_SQL = `
BEGIN;

-- 1. Preserve any orders currently in pending_finance by returning them to pending
--    before restoring the pre-Stage-A production_orders_status_check constraint.
UPDATE public.production_orders
SET status = 'pending',
    updated_at = now()
WHERE status = 'pending_finance';

-- 2. Drop newly added triggers on existing tables
DROP TRIGGER IF EXISTS on_order_materials_issued ON public.production_orders;
DROP TRIGGER IF EXISTS trg_enforce_production_workflow ON public.production_orders;
DROP TRIGGER IF EXISTS protect_sage_manufacturing_attempt_event ON public.sync_log;
DROP TRIGGER IF EXISTS guard_pd_material_requirements ON public.production_order_materials;
DROP TRIGGER IF EXISTS guard_pd_packaging_requirements ON public.production_order_packaging;

-- 3. Drop newly added functions (preserve pre-existing log_approval_action & record_production_daily_issues_once)
DROP FUNCTION IF EXISTS public.finalize_sage_manufacturing_completion(uuid, numeric, integer);
DROP FUNCTION IF EXISTS public.record_pd_warehouse_deductions_once(uuid, uuid);
DROP FUNCTION IF EXISTS public.claim_sage_manufacturing_attempt(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.protect_sage_manufacturing_attempt_event();
DROP FUNCTION IF EXISTS public.enforce_production_workflow();
DROP FUNCTION IF EXISTS public.trigger_order_materials_issued();
DROP FUNCTION IF EXISTS public.guard_pd_warehouse_requirements();
DROP FUNCTION IF EXISTS public.approve_pd_warehouse_issue(uuid);
DROP FUNCTION IF EXISTS public.request_pd_warehouse_stock_refresh(uuid);
DROP FUNCTION IF EXISTS public.preview_pd_warehouse_issue(uuid);
DROP FUNCTION IF EXISTS public.pd_warehouse_requirements(uuid);
DROP FUNCTION IF EXISTS public.publish_verified_pd_stock(text, numeric, timestamptz);

-- 4. Drop newly added indexes
DROP INDEX IF EXISTS public.idx_production_orders_sage_mfp_reference;
DROP INDEX IF EXISTS public.idx_stock_movements_pd_reservation_once;

-- 5. Drop newly added PD / manufacturing attempt tables; preserve production_order_packaging if it has data
DROP TABLE IF EXISTS public.pd_warehouse_reservations;
DROP TABLE IF EXISTS public.pd_verified_stock;
DROP TABLE IF EXISTS public.pd_warehouse_item_policy;
DROP TABLE IF EXISTS public.pd_warehouse_issue_orders;
DROP TABLE IF EXISTS public.sage_manufacturing_attempts;

DO $$
BEGIN
  IF to_regclass('public.production_order_packaging') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.production_order_packaging LIMIT 1) THEN
      DROP TABLE public.production_order_packaging;
    END IF;
  END IF;
END $$;

-- 6. Drop newly added nullable cost columns on sage_stock_balances (preserves existing rows & quantities)
ALTER TABLE public.sage_stock_balances
  DROP COLUMN IF EXISTS average_unit_cost,
  DROP COLUMN IF EXISTS cost_synced_at,
  DROP COLUMN IF EXISTS cost_currency;

-- 7. Restore pre-Stage-A production_orders_status_check
ALTER TABLE public.production_orders DROP CONSTRAINT IF EXISTS production_orders_status_check;
ALTER TABLE public.production_orders
  ADD CONSTRAINT production_orders_status_check
  CHECK (status = ANY (ARRAY['pending'::text, 'materials_issued'::text, 'in_progress'::text, 'completed'::text, 'cancelled'::text]));

COMMIT;
`;

async function main() {
  const db = new PGlite();

  // Seed a minimal production-schema copy matching the captured Live schema (nxlhgpqtmgixhazihapz)
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
    END $$;

    CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text NOT NULL DEFAULT 'admin');
    CREATE TABLE public.formulations (id uuid PRIMARY KEY, code text NOT NULL, sage_code text, batch_size numeric NOT NULL DEFAULT 1000, status text NOT NULL DEFAULT 'active', approved_by uuid, is_daily_active boolean DEFAULT false);
    CREATE TABLE public.machines (id uuid PRIMARY KEY);
    CREATE TABLE public.production_plans (id uuid PRIMARY KEY);
    CREATE TABLE public.raw_materials (id uuid PRIMARY KEY, code text NOT NULL, sage_code text, name text NOT NULL, unit text NOT NULL DEFAULT 'kg');
    CREATE TABLE public.packaging_skus (id uuid PRIMARY KEY, sku_code text NOT NULL, sage_stock_code text NOT NULL, bag_size_kg numeric NOT NULL DEFAULT 50);
    CREATE TABLE public.warehouses (id uuid PRIMARY KEY, code text NOT NULL);
    CREATE TABLE public.warehouse_stock_balances (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), warehouse_id uuid REFERENCES public.warehouses(id), raw_material_id uuid REFERENCES public.raw_materials(id), quantity numeric NOT NULL DEFAULT 0);
    CREATE TABLE public.batch_sequences (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), prefix text NOT NULL, year integer NOT NULL, next_sequence integer NOT NULL DEFAULT 1, updated_at timestamptz DEFAULT now(), UNIQUE(prefix, year));

    -- Existing production_bom_packaging (separate table with 1 existing row in Live)
    CREATE TABLE public.production_bom_packaging (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      formulation_id uuid NOT NULL REFERENCES public.formulations(id),
      item_code text NOT NULL,
      description text NOT NULL,
      unit text NOT NULL DEFAULT 'bags',
      expected_qty_per_tonne numeric NOT NULL DEFAULT 20
    );

    -- Existing production_orders with pre-Stage-A status check (no pending_finance)
    CREATE TABLE public.production_orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      batch_number text NOT NULL UNIQUE,
      plan_id uuid REFERENCES public.production_plans(id),
      formulation_id uuid REFERENCES public.formulations(id),
      machine_id uuid REFERENCES public.machines(id),
      planned_qty numeric NOT NULL DEFAULT 0,
      actual_qty numeric DEFAULT 0,
      rejected_qty numeric DEFAULT 0,
      wastage_qty numeric DEFAULT 0,
      unit text DEFAULT 'kg',
      status text DEFAULT 'pending',
      created_by uuid REFERENCES public.profiles(id),
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      CONSTRAINT production_orders_status_check CHECK (status = ANY (ARRAY['pending'::text, 'materials_issued'::text, 'in_progress'::text, 'completed'::text, 'cancelled'::text]))
    );

    CREATE TABLE public.production_order_materials (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      production_order_id uuid NOT NULL REFERENCES public.production_orders(id),
      raw_material_id uuid NOT NULL REFERENCES public.raw_materials(id),
      planned_qty numeric NOT NULL DEFAULT 0,
      actual_qty numeric NOT NULL DEFAULT 0,
      unit text NOT NULL DEFAULT 'kg',
      issued boolean NOT NULL DEFAULT false,
      issued_at timestamptz,
      issued_by uuid
    );

    CREATE TABLE public.sync_log (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_type text NOT NULL,
      reference_id uuid,
      reference_type text DEFAULT '',
      status text NOT NULL DEFAULT 'pending',
      message text DEFAULT '',
      details jsonb DEFAULT '{}'::jsonb,
      sage_response jsonb DEFAULT '{}'::jsonb,
      error_details jsonb DEFAULT '{}'::jsonb,
      retry_count integer DEFAULT 0,
      next_retry_at timestamptz,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      last_failed_at timestamptz,
      last_failure_message text,
      last_failure_details jsonb,
      retried_at timestamptz,
      retry_requested_by uuid,
      resolved_at timestamptz,
      CONSTRAINT sync_log_status_check CHECK (status = ANY (ARRAY['pending'::text, 'processing'::text, 'pending_finance_review'::text, 'success'::text, 'failed'::text, 'retry'::text]))
    );

    CREATE TABLE public.stock_movements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      raw_material_id uuid REFERENCES public.raw_materials(id),
      movement_type text NOT NULL,
      quantity numeric NOT NULL,
      unit text NOT NULL DEFAULT 'kg',
      batch_number text,
      notes text,
      reference_id uuid,
      reference_type text,
      created_by uuid,
      movement_date timestamptz DEFAULT now(),
      created_at timestamptz DEFAULT now()
    );

    CREATE TABLE public.sage_stock_balances (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      raw_material_id uuid REFERENCES public.raw_materials(id),
      formulation_id uuid REFERENCES public.formulations(id),
      sage_code text NOT NULL,
      warehouse_id integer NOT NULL,
      quantity numeric NOT NULL DEFAULT 0,
      last_synced_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      UNIQUE(raw_material_id, warehouse_id)
    );

    CREATE TABLE public.approval_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      entity_type text NOT NULL,
      entity_id uuid NOT NULL,
      action text NOT NULL,
      previous_status text,
      new_status text NOT NULL,
      approved_by uuid,
      comments text,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.rm_daily_issues (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      issue_date date NOT NULL,
      raw_material_name text NOT NULL,
      raw_material_id uuid,
      quantity_kg numeric NOT NULL,
      production_order_ref text,
      created_by uuid
    );

    -- Pre-existing Live functions captured from nxlhgpqtmgixhazihapz
    CREATE OR REPLACE FUNCTION public.log_approval_action(p_entity_type text, p_entity_id uuid, p_action text, p_previous_status text, p_new_status text, p_approved_by uuid, p_comments text DEFAULT NULL::text)
    RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $fn$
    DECLARE history_id uuid;
    BEGIN
      INSERT INTO public.approval_history (entity_type, entity_id, action, previous_status, new_status, approved_by, comments)
      VALUES (p_entity_type, p_entity_id, p_action, p_previous_status, p_new_status, p_approved_by, p_comments)
      RETURNING id INTO history_id;
      RETURN history_id;
    END;
    $fn$;

    CREATE OR REPLACE FUNCTION public.record_production_daily_issues_once(p_production_order_id uuid)
    RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $fn$
    BEGIN
      RETURN 0;
    END;
    $fn$;

    -- Seed preserved rows (production_bom_packaging = 1, approval_history = 2, sage_stock_balances = 1)
    INSERT INTO public.formulations (id, code, sage_code, batch_size, status) VALUES ('11111111-1111-1111-1111-111111111111', 'BSG50', 'BSG50', 1000, 'draft');
    INSERT INTO public.production_bom_packaging (formulation_id, item_code, description, unit, expected_qty_per_tonne)
    VALUES ('11111111-1111-1111-1111-111111111111', 'PASG0050', 'PACKAGING STAR/GRO 50kg', 'bags', 20);
    INSERT INTO public.raw_materials (id, code, sage_code, name) VALUES ('22222222-2222-2222-2222-222222222222', 'MAW0001', 'MAW0001', 'Maize White');
    INSERT INTO public.sage_stock_balances (raw_material_id, sage_code, warehouse_id, quantity)
    VALUES ('22222222-2222-2222-2222-222222222222', 'MAW0001', 19, 125638.2519);
    INSERT INTO public.approval_history (entity_type, entity_id, action, previous_status, new_status)
    VALUES ('grn', '33333333-3333-3333-3333-333333333333', 'approved', 'pending_finance', 'approved');
  `);

  // Apply Stage A scripts in exact order
  for (const rel of STAGE_A_SCRIPTS) {
    const sql = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    await db.exec(sql);
  }

  // Verify pending_finance is allowed after Apply & balances/sequences are untouched
  await db.exec(`
    INSERT INTO public.production_orders (id, batch_number, formulation_id, planned_qty, status)
    VALUES ('44444444-4444-4444-4444-444444444444', 'MFP010998', '11111111-1111-1111-1111-111111111111', 1000, 'pending_finance');
  `);
  const afterApplyOrder = await db.query(`SELECT status FROM public.production_orders WHERE id = '44444444-4444-4444-4444-444444444444'`);
  assert.strictEqual(afterApplyOrder.rows[0].status, 'pending_finance', 'pending_finance must be allowed after Apply');

  const afterApplySeq = await db.query(`SELECT count(*)::int AS cnt FROM public.batch_sequences`);
  assert.strictEqual(afterApplySeq.rows[0].cnt, 0, 'batch_sequences must remain untouched');
  const afterApplyBal = await db.query(`SELECT quantity::numeric AS qty FROM public.sage_stock_balances WHERE sage_code = 'MAW0001'`);
  assert.strictEqual(Number(afterApplyBal.rows[0].qty), 125638.2519, 'sage_stock_balances must remain untouched');

  // Run exact Stage A rollback
  await db.exec(STAGE_A_ROLLBACK_SQL);

  // Verify pending_finance order was safely moved to pending and old constraint is restored
  const afterRollbackOrder = await db.query(`SELECT status FROM public.production_orders WHERE id = '44444444-4444-4444-4444-444444444444'`);
  assert.strictEqual(afterRollbackOrder.rows[0].status, 'pending', 'Rollback must move pending_finance orders to pending before restoring constraint');

  let rejectedPendingFinance = false;
  try {
    await db.exec(`UPDATE public.production_orders SET status = 'pending_finance' WHERE id = '44444444-4444-4444-4444-444444444444'`);
  } catch {
    rejectedPendingFinance = true;
  }
  assert.strictEqual(rejectedPendingFinance, true, 'Old production_orders_status_check must reject pending_finance after rollback');

  // Verify preserved tables & data
  const pkgBomCnt = await db.query(`SELECT count(*)::int AS cnt FROM public.production_bom_packaging`);
  assert.strictEqual(pkgBomCnt.rows[0].cnt, 1, 'production_bom_packaging row must be preserved');
  const approvalCnt = await db.query(`SELECT count(*)::int AS cnt FROM public.approval_history`);
  assert.strictEqual(approvalCnt.rows[0].cnt, 1, 'approval_history rows must be preserved');
  const balAfterRollback = await db.query(`SELECT quantity::numeric AS qty FROM public.sage_stock_balances WHERE sage_code = 'MAW0001'`);
  assert.strictEqual(Number(balAfterRollback.rows[0].qty), 125638.2519, 'sage_stock_balances data must be preserved');

  // Verify new Stage A tables were cleanly removed
  const droppedCheck = await db.query(`
    SELECT to_regclass('public.pd_warehouse_issue_orders') AS a,
           to_regclass('public.sage_manufacturing_attempts') AS b,
           to_regclass('public.production_order_packaging') AS c
  `);
  assert.strictEqual(droppedCheck.rows[0].a, null);
  assert.strictEqual(droppedCheck.rows[0].b, null);
  assert.strictEqual(droppedCheck.rows[0].c, null);

  console.log('PASS: Stage A apply + data-preserving rollback rehearsal succeeded against captured Live schema.');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
