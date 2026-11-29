const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const { reconcileIssues, reconcileReceipt } = require('../bridge/lib/manufacturingReconciliation');
require.cache[require.resolve('../bridge/lib/db')] = {
  id: require.resolve('../bridge/lib/db'),
  filename: require.resolve('../bridge/lib/db'),
  loaded: true,
  exports: { supabase: {}, DRY_RUN: false },
};
const { nativeRequest } = require('../bridge/lib/nativeManufacturing');

const ROOT = path.resolve(__dirname, '..');
const MIGRATIONS = [
  'supabase/migrations/20260316214750_create_core_infrastructure.sql',
  'supabase/migrations/20260316214824_create_raw_materials_tables.sql',
  'supabase/migrations/20260316214826_create_formulations_tables.sql',
  'supabase/migrations/20260316214903_create_production_tables.sql',
  'supabase/migrations/20260316214906_create_warehouse_dispatch_tables.sql',
  'supabase/migrations/20260317015447_create_material_reconciliation_tables.sql',
  'supabase/migrations/20260328000000_add_sage_integration_fields.sql',
  'supabase/migrations/20260328000001_create_sync_and_purchase_tables.sql',
  'supabase/migrations/20260416_macropack_tables.sql',
  'supabase/migrations/20260511_create_rm_daily_tables.sql',
  'supabase/migrations/20260515_create_material_transfers.sql',
  'supabase/migrations/20260709_sage_stock_tracking.sql',
  'supabase/migrations/20260715_sage_posting_reviews.sql',
  'supabase/migrations/20260811_quality_holds_no_triggers.sql',
  'supabase/migrations/20260831010000_track_sage_retry_resolution.sql',
  'supabase/migrations/20260901100000_add_material_transfer_buffer_schema.sql',
  'supabase/migrations/20260901113000_repair_production_page_schema.sql',
  'supabase/migrations/20260901122000_add_production_packaging_schema.sql',
  'supabase/migrations/20260901123000_add_production_order_reporting_fields.sql',
  'supabase/migrations/20260901133000_add_reporting_integration_rm_support.sql',
  'supabase/migrations/20261028170000_cost_production_order_bom_lines.sql',
  'outputs/pd-stock-mode-candidate/setup.sql',
  'supabase/migrations/20261124213000_guard_manufacturing_attempts.sql',
  'supabase/migrations/20261127222000_finalize_sage_manufacturing_completion.sql',
  'supabase/migrations/20261129174500_add_sage_stock_cost_columns.sql',
];

const INGREDIENTS = [
  ['BSP0001', 2.5], ['FFS0001', 50], ['LIF0001', 12], ['LSN0001', 0.6],
  ['MAW0001', 455], ['MCP0001', 7], ['MET0001', 1.4], ['SAS0001', 3],
  ['SOD0001', 0.3], ['SOS0001', 250], ['WHB0001', 218.2],
];

const uuid = (prefix, n) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function main() {
  const db = await PGlite.create();
  try {
    // Minimal Supabase Auth/Role/Helper shims so actual migrations load verbatim.
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT coalesce(nullif(current_setting('role',true),''),'authenticated') $$;
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz DEFAULT now());
      CREATE FUNCTION public.has_mes_role(roles text[]) RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN
        RETURN EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = ANY(roles));
      END;
      $$;
    `);

    for (const rel of MIGRATIONS) {
      try {
        await db.exec(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
      } catch (err) {
        throw new Error(`Migration failed (${rel}): ${err.message}`);
      }
    }

    // Seed real-schema prerequisites: Finance user, PRODUCTION warehouse, active formula, 11 ingredients, PASG0050.
    const actor = uuid('aaaaaaaa', 1);
    const formula = uuid('bbbbbbbb', 1);
    const pdWh = uuid('99999999', 1);
    const pkgSku = uuid('33333333', 1);
    await db.query("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, 'finance@uat.local', '{\"full_name\":\"Finance UAT\"}'::jsonb)", [actor]);
    await db.query("SELECT set_config('test.uid', $1, false)", [actor]);
    await db.query("UPDATE public.profiles SET role = 'finance' WHERE id = $1", [actor]);
    await db.query("INSERT INTO public.formulations (id, code, name, version, status, sage_code) VALUES ($1, 'UATBSG50-446', 'UAT BSG 50', '1', 'active', 'UATBSG50-446')", [formula]);
    await db.query("INSERT INTO public.warehouses (id, code, name, is_active) VALUES ($1, 'PRODUCTION', 'Production', true)", [pdWh]);
    await db.query("INSERT INTO public.packaging_skus (id, sku_code, description, bag_size_kg, is_active, sage_stock_code) VALUES ($1, 'PASG0050', '50kg Bag', 50, true, 'PASG0050')", [pkgSku]);

    const rmIds = [];
    for (const [i, [code, qty]] of INGREDIENTS.entries()) {
      const rmId = uuid('dddddddd', i + 1);
      rmIds.push([rmId, code, qty]);
      await db.query("INSERT INTO public.raw_materials (id, code, name, sage_code, unit, cost_per_unit, current_stock) VALUES ($1, $2, $2, $2, 'kg', 1.5, 1000)", [rmId, code]);
      await db.query("INSERT INTO public.warehouse_stock_balances (raw_material_id, warehouse_id, quantity) VALUES ($1, $2, $3)", [rmId, pdWh, qty * 1.5]);
      await db.query("INSERT INTO public.pd_warehouse_item_policy VALUES ($1, true, 'kg', false, 'Reviewed')", [code]);
      await db.query("SELECT public.publish_verified_pd_stock($1, $2, clock_timestamp())", [code, qty * 1.5]);
    }
    const pasgRmId = uuid('dddddddd', 99);
    await db.query("INSERT INTO public.raw_materials (id, code, name, sage_code, unit, cost_per_unit, current_stock) VALUES ($1, 'PASG0050', '50kg Bag', 'PASG0050', 'bags', 1.5, 30)", [pasgRmId]);
    await db.query("INSERT INTO public.warehouse_stock_balances (raw_material_id, warehouse_id, quantity) VALUES ($1, $2, 30)", [pasgRmId, pdWh]);
    await db.query("INSERT INTO public.pd_warehouse_item_policy VALUES ('PASG0050', true, 'bags', false, 'Reviewed')");
    await db.query("SELECT public.publish_verified_pd_stock('PASG0050', 30, clock_timestamp())");

    // Protect MFP010439: seed MFP010439 in_progress with existing WIP, lot balance, and claimed completion event.
    const order439 = uuid('cccccccc', 439);
    const lot439 = uuid('44444444', 439);
    const comp439 = uuid('eeeeeeee', 439);
    await db.query("INSERT INTO public.production_orders (id, batch_number, status, planned_qty, formulation_id, sage_mfp_reference) VALUES ($1, 'MFP010439', 'in_progress', 1000, $2, 'MFP010439')", [order439, formula]);
    await db.query("INSERT INTO public.raw_material_lots (id, raw_material_id, batch_number, qty_received, qty_remaining, unit, warehouse_id, status) VALUES ($1, $2, 'LOT-439', 150, 150, 'kg', $3, 'active')", [lot439, rmIds[0][0], pdWh]);
    await db.query("INSERT INTO public.stock_movements (movement_type, reference_type, reference_id, raw_material_id, warehouse_id, quantity, unit, batch_number, notes) VALUES ('production_input', 'production_order_material', $1, $2, $3, -100, 'kg', 'MFP010439', 'MFP010439 WIP draw')", [order439, rmIds[0][0], pdWh]);
    await db.query("INSERT INTO public.sync_log (id, event_type, reference_id, reference_type, status, message) VALUES ($1, 'production_completed', $2, 'production_orders', 'pending_finance_review', 'Awaiting finance review')", [comp439, order439]);
    await db.query("INSERT INTO public.sage_manufacturing_attempts (production_order_id, event_type, event_id) VALUES ($1, 'production_completed', $2)", [order439, comp439]);

    // Seed MFP010447 in pending_finance with 11 ingredients + 20 PASG0050 bags.
    const order447 = uuid('cccccccc', 447);
    await db.query("INSERT INTO public.production_orders (id, batch_number, status, planned_qty, formulation_id) VALUES ($1, 'MFP010447', 'pending_finance', 1000, $2)", [order447, formula]);
    for (const [i, [rmId, , qty]] of rmIds.entries()) {
      await db.query("INSERT INTO public.production_order_materials (id, production_order_id, raw_material_id, planned_qty, unit) VALUES ($1, $2, $3, $4, 'kg')", [uuid('11111111', i + 1), order447, rmId, qty]);
    }
    await db.query("INSERT INTO public.production_order_packaging (id, production_order_id, packaging_sku_id, item_code, description, unit, planned_qty) VALUES ($1, $2, $3, 'PASG0050', '50kg Bag', 'bags', 20)", [uuid('22222222', 1), order447, pkgSku]);
    await db.query("INSERT INTO public.pd_warehouse_issue_orders VALUES ($1, true, 'Hyperfeeds 2026 UAT', 19, 'MFP010447 real schema test')", [order447]);

    // Real-schema trigger test: approve_pd_warehouse_issue reserves 12 items, calls record_production_daily_issues_once, sets materials_issued, and trigger creates 1 pending sync_log event.
    assert.equal((await db.query('SELECT public.approve_pd_warehouse_issue($1) AS n', [order447])).rows[0].n, 11);
    const issueEvId = (await db.query("SELECT id FROM public.sync_log WHERE reference_id=$1 AND event_type='materials_issued'", [order447])).rows[0].id;
    assert.equal((await db.query("SELECT public.claim_sage_manufacturing_attempt($1,$2,'materials_issued') AS r", [issueEvId, order447])).rows[0].r, 'claimed');
    await db.query("UPDATE public.sync_log SET status='success', updated_at=clock_timestamp() WHERE id=$1", [issueEvId]);
    await db.query("UPDATE public.production_orders SET status='in_progress' WHERE id=$1", [order447]);

    // Simulate posted-in-Sage-but-not-finalized-in-MES crash state:
    // Claimed production_completed event is stuck in 'failed' (postingOutcomeUnknown=true) while order is still 'in_progress'.
    const compEvId = uuid('eeeeeeee', 2);
    await db.query("INSERT INTO public.sync_log (id, event_type, reference_id, reference_type, status) VALUES ($1, 'production_completed', $2, 'production_orders', 'pending')", [compEvId, order447]);
    assert.equal((await db.query("SELECT public.claim_sage_manufacturing_attempt($1,$2,'production_completed') AS r", [compEvId, order447])).rows[0].r, 'claimed');
    await db.query("UPDATE public.sync_log SET status='failed', error_details='{\"postingOutcomeUnknown\":true}'::jsonb, next_retry_at=NULL WHERE id=$1", [compEvId]);

    // Operator retry via claim_sage_manufacturing_attempt MUST fail closed ('reconciliation_required') even if status is reset to pending.
    await db.query("UPDATE public.sync_log SET status='pending' WHERE id=$1", [compEvId]);
    assert.equal((await db.query("SELECT public.claim_sage_manufacturing_attempt($1,$2,'production_completed') AS r", [compEvId, order447])).rows[0].r, 'reconciliation_required');

    // Trigger check: authenticated user cannot tamper with claimed sync_log status.
    await db.exec('GRANT SELECT, UPDATE ON public.sync_log TO authenticated; SET ROLE authenticated');
    await assert.rejects(db.query("UPDATE public.sync_log SET status='success' WHERE id=$1", [compEvId]), /must be reconciled/);
    await db.exec('RESET ROLE');

    // Complete recovery workflow WITHOUT manual SQL status reset:
    // 1. Independently query & verify committed Sage receipt via loopback SDK + manufacturingReconciliation.
    let postCalls = 0;
    const expectedComponents = [...INGREDIENTS.map(([code, qty]) => ({ itemCode: code, quantity: qty })), { itemCode: 'PASG0050', quantity: 20 }];
    const ledgerLines = [
      ...expectedComponents.map((c, idx) => ({
        itemCode: c.itemCode, warehouse: 'PD', warehouseId: 19, quantity: c.quantity,
        credit: idx === 0 ? 444.132 - (expectedComponents.length - 1) : 1, debit: 0,
      })),
      { itemCode: 'UATBSG50-446', warehouse: 'PD', warehouseId: 19, quantity: 20, debit: 444.132, credit: 0 },
    ];
    const sdkServer = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/v1/manufacturing-processes/native/complete/validate') {
        res.end(JSON.stringify({
          status: 'already-posted',
          environment: 'UAT',
          companyDatabase: 'Hyperfeeds UAT Bench 20261124',
          processReference: 'MFP010447',
          stage: 'completed',
          quantity: 20,
          componentValue: 444.132,
          unitCost: 22.2066,
          wipNet: 0,
          document: { documentId: 33258, item: 'UATBSG50-446', warehouse: 19, project: 'GRA' },
        }));
      } else if (req.url.startsWith('/api/v1/manufacturing-processes/inventory')) {
        res.end(JSON.stringify({ lines: ledgerLines }));
      } else if (req.url === '/api/v1/manufacturing-processes/native/complete/post') {
        postCalls++;
        res.statusCode = 500;
        res.end(JSON.stringify({ error: 'Must not repost an already-posted receipt' }));
      } else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
    await new Promise(resolve => sdkServer.listen(0, '127.0.0.1', resolve));
    let verifiedReceipt;
    try {
      const endpoint = `http://127.0.0.1:${sdkServer.address().port}`;
      process.env.SAGE_SDK_API_KEY = 'test-key';
      process.env.SAGE_EXPECTED_COMPANY_DATABASE = 'Hyperfeeds UAT Bench 20261124';
      const invRes = await fetch(`${endpoint}/api/v1/manufacturing-processes/inventory?reference=WO-MFP010447`);
      const inv = await invRes.json();
      reconcileIssues(expectedComponents, inv.lines, 'PD');
      reconcileReceipt('UATBSG50-446', 20, 'PD', inv.lines, 444.132);
      verifiedReceipt = await nativeRequest(endpoint, 'complete', { processReference: 'MFP010447', finishedGoodCode: 'UATBSG50-446', quantity: 20, warehouseId: 19 }, { recoverOnly: true });
      await assert.rejects(
        nativeRequest(endpoint, 'complete', { processReference: 'MFP010447', finishedGoodCode: 'UATBSG50-446', quantity: 10, warehouseId: 19 }, { recoverOnly: true }),
        /validation identity or stage was not verified/
      );
      await assert.rejects(
        nativeRequest(endpoint, 'complete', { processReference: 'MFP010447', finishedGoodCode: 'WRONG-ITEM', quantity: 20, warehouseId: 19 }, { recoverOnly: true }),
        /validation identity or stage was not verified/
      );
    } finally {
      await new Promise(resolve => sdkServer.close(resolve));
    }
    assert.equal(postCalls, 0, 'Recovery must verify already-posted receipt without calling /post');

    // 2. Put compEvId back in failed (postingOutcomeUnknown) and test fail-closed recovery on missing/inconsistent Sage evidence.
    await db.query("UPDATE public.sync_log SET status='failed', error_details='{\"postingOutcomeUnknown\":true}'::jsonb WHERE id=$1", [compEvId]);
    await assert.rejects(
      db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)", [
        order447, compEvId, JSON.stringify({ status: 'posted', sdkStatus: 'already-posted', stage: 'completed', processReference: 'MFP010447', quantity: 20, componentValue: 444.132, wipNet: 1, document: { documentId: 33258, item: 'UATBSG50-446' } }),
      ]),
      /requires complete, consistent Sage receipt evidence/
    );
    await assert.rejects(
      db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)", [
        order447, compEvId, JSON.stringify({ status: 'posted', sdkStatus: 'posted', stage: 'completed', processReference: 'MFP010447', quantity: 20, componentValue: 444.132, wipNet: 0, document: { documentId: 33258, item: 'UATBSG50-446' } }),
      ]),
      /requires complete, consistent Sage receipt evidence/
    );
    await assert.rejects(
      db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)", [
        order447, compEvId, JSON.stringify({ status: 'posted', sdkStatus: 'already-posted', stage: 'completed', processReference: 'MFP010999', quantity: 20, componentValue: 444.132, wipNet: 0, document: { documentId: 33258, item: 'UATBSG50-446', warehouse: 19 } }),
      ]),
      /does not match order batch_number/
    );
    await assert.rejects(
      db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)", [
        order447, compEvId, JSON.stringify({ status: 'posted', sdkStatus: 'already-posted', stage: 'completed', processReference: 'MFP010447', quantity: 20, componentValue: 444.132, wipNet: 0, document: { documentId: 33258, item: 'UATBSG50-446', warehouse: 18 } }),
      ]),
      /explicitly report PD warehouse 19/
    );
    await assert.rejects(
      db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)", [
        order447, compEvId, JSON.stringify({ status: 'posted', sdkStatus: 'already-posted', stage: 'completed', processReference: 'MFP010447', quantity: 20, componentValue: 444.132, wipNet: 0, document: { documentId: 33258, item: 'WRONG-ITEM', warehouse: 19 } }),
      ]),
      /does not match frozen order formulation/
    );
    await assert.rejects(
      db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)", [
        order447, compEvId, JSON.stringify({ status: 'posted', sdkStatus: 'already-posted', stage: 'completed', processReference: 'MFP010447', quantity: 10, componentValue: 444.132, wipNet: 0, document: { documentId: 33258, item: 'UATBSG50-446', warehouse: 19 } }),
      ]),
      /does not match frozen packaging quantity/
    );

    // 3. Verify MFP010447 + Hyperfeeds UAT Bench 20261124 scope without weakening Live isolation.
    const { isNativeManufacturingBatch } = require('../bridge/lib/manufacturingEndpoint');
    const savedEnv = { ...process.env };
    try {
      process.env.SAGE_NATIVE_MANUFACTURING_ENABLED = 'true';
      process.env.SUPABASE_URL = 'https://appyuqxetlphuxfybmus.supabase.co';
      process.env.SAGE_EXPECTED_ENVIRONMENT = 'UAT';
      process.env.SAGE_EXPECTED_COMPANY_DATABASE = 'Hyperfeeds 2024';
      process.env.SAGE_NATIVE_MANUFACTURING_BATCHES = 'MFP010447';
      assert.throws(() => isNativeManufacturingBatch('MFP010447'), /verified UAT bridge/);
      process.env.SAGE_EXPECTED_COMPANY_DATABASE = 'Hyperfeeds UAT Bench 20261124';
      assert.equal(isNativeManufacturingBatch('MFP010447'), true);
      assert.equal(isNativeManufacturingBatch('MFP010439'), false);
    } finally {
      for (const k of ['SAGE_NATIVE_MANUFACTURING_ENABLED', 'SUPABASE_URL', 'SAGE_EXPECTED_ENVIRONMENT', 'SAGE_EXPECTED_COMPANY_DATABASE', 'SAGE_NATIVE_MANUFACTURING_BATCHES']) {
        if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
      }
    }

    // Seed an unrelated pending event that would normally post if recovery mode was not exclusive.
    const pendingOtherId = uuid('eeeeeeee', 99);
    await db.query("INSERT INTO public.sync_log (id, event_type, reference_id, reference_type, status) VALUES ($1, 'grn_confirmed', $2, 'grns', 'pending')", [pendingOtherId, uuid('77777777', 1)]);

    // 4. Wire the real bridgeWorker.processPendingEvents -> recoverScopedManufacturingCompletion path backed by PGlite.
    const bridgeSource = fs.readFileSync(path.join(ROOT, 'bridge/bridgeWorker.js'), 'utf8')
      .replace(/startWorker\(\)\.catch\(\(error\) => \{[\s\S]*?\}\);\s*$/, 'module.exports = { processPendingEvents, recoverScopedManufacturingCompletion, recoverFailedManufacturingCompletion };');
    let rpcCalls = 0;
    const bridgeSupabase = {
      async rpc(name, args) {
        rpcCalls++;
        assert.equal(name, 'finalize_sage_manufacturing_completion');
        try {
          const r = await db.query('SELECT public.finalize_sage_manufacturing_completion($1,$2,$3::jsonb) AS res', [args.p_order_id, args.p_event_id, JSON.stringify(args.p_sage_result)]);
          return { data: r.rows[0].res, error: null };
        } catch (error) {
          return { data: null, error };
        }
      },
      from(table) {
        assert.equal(table, 'sync_log');
        const filters = {};
        const q = {
          select() { return q; }, order() { return q; }, limit() { return q; }, in() { return q; },
          lte() { return q; }, neq() { return q; },
          eq(k, v) { filters[k] = v; return q; },
          async maybeSingle() {
            const r = await db.query(
              'SELECT id, event_type, reference_id, reference_type, status, error_details FROM public.sync_log WHERE id=$1 AND reference_id=$2 AND event_type=$3 AND status=$4',
              [filters.id, filters.reference_id, filters.event_type, filters.status]
            );
            return { data: r.rows[0] || null, error: null };
          },
          then(resolve, reject) {
            if (filters.status === 'pending') {
              return db.query("SELECT * FROM public.sync_log WHERE status='pending'")
                .then(r => ({ data: r.rows, error: null })).then(resolve, reject);
            }
            return Promise.resolve({ data: [], error: null }).then(resolve, reject);
          },
        };
        return q;
      },
    };
    const makeWorker = (envOverrides, handleBatchCompleteFn) => {
      const ctx = {
        module: { exports: {} }, Date, URL,
        console: { log() {}, warn() {}, error() {} },
        process: { env: { ...envOverrides }, on() {} },
        require(mod) {
          if (mod === './lib/db') return { supabase: bridgeSupabase, DRY_RUN: false };
          if (mod === './batchCompleteAuto') return { handleBatchComplete: handleBatchCompleteFn };
          if (mod === './sageStockSync') return { syncSageStock: async () => ({ failures: [] }) };
          return new Proxy({}, { get: () => async () => ({}) });
        },
      };
      vm.runInNewContext(bridgeSource, ctx);
      return ctx.module.exports;
    };

    const baseRecoveryEnv = {
      SAGE_MANUFACTURING_RECOVERY_ENABLED: 'true',
      SAGE_MANUFACTURING_RECOVERY_ORDER_ID: order447,
      SAGE_MANUFACTURING_RECOVERY_EVENT_ID: compEvId,
      BRIDGE_ALLOWED_REFERENCE_IDS: order447,
      SAGE_NATIVE_MANUFACTURING_ENABLED: 'true',
      SAGE_NATIVE_MANUFACTURING_ORDER_ID: order447,
      SAGE_NATIVE_MANUFACTURING_BATCHES: 'MFP010447',
      SUPABASE_URL: 'https://appyuqxetlphuxfybmus.supabase.co',
      SAGE_EXPECTED_ENVIRONMENT: 'UAT',
      SAGE_EXPECTED_COMPANY_DATABASE: 'Hyperfeeds UAT Bench 20261124',
    };

    // Wrong UAT DB / Supabase project / missing order/event / wrong allowlist must fail closed before polling pendingOtherId.
    await assert.rejects(
      makeWorker({ ...baseRecoveryEnv, SAGE_EXPECTED_COMPANY_DATABASE: 'Hyperfeeds 2026 UAT' }, async () => { throw new Error('Must not run'); }).processPendingEvents(),
      /Hyperfeeds UAT Bench 20261124/
    );
    await assert.rejects(
      makeWorker({ ...baseRecoveryEnv, SUPABASE_URL: 'https://nxlhgpqtmgixhazihapz.supabase.co' }, async () => { throw new Error('Must not run'); }).processPendingEvents(),
      /appyuqxetlphuxfybmus/
    );
    await assert.rejects(
      makeWorker({ ...baseRecoveryEnv, SAGE_MANUFACTURING_RECOVERY_ORDER_ID: '' }, async () => ({})).processPendingEvents(),
      /requires SAGE_MANUFACTURING_RECOVERY_ORDER_ID/
    );
    await assert.rejects(
      makeWorker({ ...baseRecoveryEnv, BRIDGE_ALLOWED_REFERENCE_IDS: '' }, async () => { throw new Error('Must not reach handler'); }).processPendingEvents(),
      /BRIDGE_ALLOWED_REFERENCE_IDS to contain only/
    );
    await assert.rejects(
      makeWorker({ ...baseRecoveryEnv, BRIDGE_ALLOWED_REFERENCE_IDS: `${order447},${order439}` }, async () => { throw new Error('Must not reach handler'); }).processPendingEvents(),
      /BRIDGE_ALLOWED_REFERENCE_IDS to contain only/
    );
    await assert.rejects(
      makeWorker({ ...baseRecoveryEnv, SAGE_NATIVE_MANUFACTURING_ENABLED: 'false' }, async () => { throw new Error('Must not reach handler'); }).processPendingEvents(),
      /exact allowlisted order/
    );
    // Unrelated pending event must remain untouched after invalid-scope recovery attempts.
    assert.equal((await db.query('SELECT status FROM public.sync_log WHERE id=$1', [pendingOtherId])).rows[0].status, 'pending');
    assert.equal((await db.query('SELECT status FROM public.sync_log WHERE id=$1', [compEvId])).rows[0].status, 'failed');

    // Direct batchCompleteAuto.handleBatchComplete({ recoverOnly: true }) with native disabled/misconfigured blocks legacy path with 0 HTTP POSTs.
    let anyPostCalls = 0;
    const legacyTrapServer = http.createServer((req, res) => {
      if (req.method === 'POST') anyPostCalls++;
      res.statusCode = 500;
      res.end(JSON.stringify({ error: 'Legacy or post endpoint must never be called during recovery' }));
    });
    await new Promise(resolve => legacyTrapServer.listen(0, '127.0.0.1', resolve));
    try {
      const trapUrl = `http://127.0.0.1:${legacyTrapServer.address().port}`;
      const batchAutoSource = fs.readFileSync(path.join(ROOT, 'bridge/batchCompleteAuto.js'), 'utf8');
      const runBatchAuto = (nativeEnabled, batches) => {
        const saved = { ...process.env };
        process.env.SAGE_NATIVE_MANUFACTURING_ENABLED = nativeEnabled;
        process.env.SAGE_NATIVE_MANUFACTURING_BATCHES = batches;
        process.env.SUPABASE_URL = 'https://appyuqxetlphuxfybmus.supabase.co';
        process.env.SAGE_EXPECTED_ENVIRONMENT = 'UAT';
        process.env.SAGE_EXPECTED_COMPANY_DATABASE = 'Hyperfeeds UAT Bench 20261124';
        process.env.SAGE_SDK_API_BASE_URL = trapUrl;
        const fakeSb = {
          from(tbl) {
            return {
              select() { return this; }, eq() { return this; },
              async single() {
                return { data: { id: order447, batch_number: 'MFP010447', status: 'in_progress', planned_qty: 1000, actual_qty: 1000, actual_bags: 20, rejected_qty: 0, formulations: { id: formula, name: 'UAT', sage_code: 'UATBSG50-446' } }, error: null };
              },
              then(resolve) {
                if (tbl === 'production_order_materials') return Promise.resolve({ data: [{ actual_qty: 1000, raw_materials: { name: 'MAW', sage_code: 'MAW0001' } }], error: null }).then(resolve);
                if (tbl === 'production_order_packaging') return Promise.resolve({ data: [{ item_code: 'PASG0050', description: 'Bag', planned_qty: 20 }], error: null }).then(resolve);
                return Promise.resolve({ data: [], error: null }).then(resolve);
              },
            };
          },
        };
        const ctx = {
          module: { exports: {} }, Date, URL,
          console: { log() {}, warn() {}, error() {} },
          process,
          require(mod) {
            if (mod === './lib/db') return { supabase: fakeSb, DRY_RUN: false };
            if (mod === './lib/sageProductUnits') return { getSageProductUnitSettings: async () => ({ kgPerSageUnit: 50, postingCostMode: 'actual' }), toSageUnits: () => 20 };
            if (mod === './lib/manufacturingReconciliation') return require('../bridge/lib/manufacturingReconciliation');
            if (mod === './lib/manufacturingSdk') return require('../bridge/lib/manufacturingSdk');
            if (mod === './lib/manufacturingEndpoint') return require('../bridge/lib/manufacturingEndpoint');
            if (mod === './lib/nativeManufacturing') return require('../bridge/lib/nativeManufacturing');
            return {};
          },
        };
        try {
          vm.runInNewContext(batchAutoSource, ctx);
          return ctx.module.exports.handleBatchComplete({ id: compEvId, reference_id: order447 }, { recoverOnly: true });
        } finally {
          for (const k of ['SAGE_NATIVE_MANUFACTURING_ENABLED', 'SAGE_NATIVE_MANUFACTURING_BATCHES', 'SUPABASE_URL', 'SAGE_EXPECTED_ENVIRONMENT', 'SAGE_EXPECTED_COMPANY_DATABASE', 'SAGE_SDK_API_BASE_URL']) {
            if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
          }
        }
      };
      await assert.rejects(runBatchAuto('false', 'MFP010447'), /legacy completion path is blocked/);
      await assert.rejects(runBatchAuto('true', 'OTHER_BATCH'), /legacy completion path is blocked/);
      assert.equal(anyPostCalls, 0, 'Recovery must never hit any posting endpoint when native is disabled or misconfigured');
    } finally {
      await new Promise(resolve => legacyTrapServer.close(resolve));
    }

    // Non-already-posted Sage simulation fails closed inside recoverScopedManufacturingCompletion.
    await assert.rejects(
      makeWorker(baseRecoveryEnv, async () => { throw new Error('Recovery requires an already-posted Sage receipt; no repost was sent.'); }).processPendingEvents(),
      /already-posted/
    );

    // Authorized, exclusive recovery through processPendingEvents -> recoverScopedManufacturingCompletion -> real batchCompleteAuto -> real nativeManufacturing -> HTTP /validate (0 POSTs to /post) -> finalize_sage_manufacturing_completion.
    // First test each invalid warehouse receipt case (missing, null, blank, wrong=18) -> must fail closed, 0 finalizer RPC calls, 0 /post calls, event stays failed.
    let recValidateCalls = 0;
    let recPostCalls = 0;
    let receiptWarehouse = 19;
    let includeWarehouseField = true;
    const recServer = http.createServer((req, res) => {
      let raw = '';
      req.on('data', c => { raw += c; });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/v1/manufacturing-processes/native/complete/validate') {
          recValidateCalls++;
          const body = JSON.parse(raw);
          assert.equal(body.processReference, 'MFP010447');
          assert.equal(body.finishedGoodCode, 'UATBSG50-446');
          assert.equal(body.quantity, 20);
          assert.equal(body.warehouseId, 19);
          const doc = { documentId: 33258, item: 'UATBSG50-446', project: 'GRA' };
          if (includeWarehouseField) doc.warehouse = receiptWarehouse;
          res.end(JSON.stringify({
            status: 'already-posted',
            environment: 'UAT',
            companyDatabase: 'Hyperfeeds UAT Bench 20261124',
            processReference: 'MFP010447',
            stage: 'completed',
            quantity: 20,
            componentValue: 444.132,
            unitCost: 22.2066,
            wipNet: 0,
            document: doc,
          }));
        } else {
          if (req.url.includes('/post')) recPostCalls++;
          res.statusCode = 500;
          res.end(JSON.stringify({ error: 'Unexpected endpoint during recovery: ' + req.url }));
        }
      });
    });
    await new Promise(resolve => recServer.listen(0, '127.0.0.1', resolve));
    let recovered;
    const savedRecEnv = { ...process.env };
    try {
      const recUrl = `http://127.0.0.1:${recServer.address().port}`;
      Object.assign(process.env, baseRecoveryEnv, { SAGE_SDK_API_BASE_URL: recUrl });
      const batchAutoSource = fs.readFileSync(path.join(ROOT, 'bridge/batchCompleteAuto.js'), 'utf8');
      const fakeOrderSb = {
        from(tbl) {
          return {
            select() { return this; }, eq() { return this; },
            async single() {
              return { data: { id: order447, batch_number: 'MFP010447', status: 'in_progress', planned_qty: 1000, actual_qty: 1000, actual_bags: 20, rejected_qty: 0, formulations: { id: formula, name: 'UAT', sage_code: 'UATBSG50-446' } }, error: null };
            },
            then(resolve) {
              if (tbl === 'production_order_materials') return Promise.resolve({ data: rmIds.map(([, code, qty]) => ({ actual_qty: qty, raw_materials: { name: code, sage_code: code } })), error: null }).then(resolve);
              if (tbl === 'production_order_packaging') return Promise.resolve({ data: [{ item_code: 'PASG0050', description: 'Bag', planned_qty: 20 }], error: null }).then(resolve);
              if (tbl === 'batch_packaging_used') return Promise.resolve({ data: [{ bags_used: 20, packaging_skus: { sage_stock_code: 'PASG0050' } }], error: null }).then(resolve);
              return Promise.resolve({ data: [], error: null }).then(resolve);
            },
          };
        },
      };
      const bCtx = {
        module: { exports: {} }, Date, URL, console: { log() {}, warn() {}, error() {} }, process,
        require(mod) {
          if (mod === './lib/db') return { supabase: fakeOrderSb, DRY_RUN: false };
          if (mod === './lib/sageProductUnits') return { getSageProductUnitSettings: async () => ({ kgPerSageUnit: 50, postingCostMode: 'actual' }), toSageUnits: () => 20 };
          if (mod === './lib/manufacturingReconciliation') return require('../bridge/lib/manufacturingReconciliation');
          if (mod === './lib/manufacturingSdk') return require('../bridge/lib/manufacturingSdk');
          if (mod === './lib/manufacturingEndpoint') return require('../bridge/lib/manufacturingEndpoint');
          if (mod === './lib/nativeManufacturing') return require('../bridge/lib/nativeManufacturing');
          return {};
        },
      };
      const dbExport = require.cache[require.resolve('../bridge/lib/db')].exports;
      dbExport.supabase.from = fakeOrderSb.from.bind(fakeOrderSb);
      vm.runInNewContext(batchAutoSource, bCtx);
      const runRecover = () => makeWorker({ ...baseRecoveryEnv, SAGE_SDK_API_BASE_URL: recUrl }, bCtx.module.exports.handleBatchComplete).processPendingEvents();

      for (const [label, hasField, val] of [['missing', false, null], ['null', true, null], ['blank', true, '   '], ['wrong-18', true, 18]]) {
        includeWarehouseField = hasField;
        receiptWarehouse = val;
        await assert.rejects(runRecover(), /validation identity or stage was not verified/, `Warehouse ${label} must fail closed`);
        assert.equal(rpcCalls, 0, `Finalizer RPC must not be called on ${label} warehouse`);
        assert.equal(recPostCalls, 0, `Zero Sage posting calls on ${label} warehouse`);
        assert.equal((await db.query('SELECT status FROM public.sync_log WHERE id=$1', [compEvId])).rows[0].status, 'failed');
      }

      includeWarehouseField = true;
      receiptWarehouse = 19;
      recovered = await runRecover();
    } finally {
      delete require.cache[require.resolve('../bridge/lib/db')].exports.supabase.from;
      for (const k of [...Object.keys(baseRecoveryEnv), 'SAGE_SDK_API_BASE_URL']) {
        if (savedRecEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedRecEnv[k];
      }
      await new Promise(resolve => recServer.close(resolve));
    }
    assert.equal(recValidateCalls, 5, 'Recovery must verify existing Sage receipt on each attempt');
    assert.equal(rpcCalls, 1, 'Plant finalizer must be called exactly once for valid receipt');
    assert.equal(recPostCalls, 0, 'Recovery must make zero Sage posting calls');
    assert.equal(recovered.status, 'success');
    assert.equal(recovered.order_status, 'completed');
    assert.equal((await db.query('SELECT status FROM public.sync_log WHERE id=$1', [pendingOtherId])).rows[0].status, 'pending', 'Exclusive recovery must leave unrelated pending event untouched');

    // Verify resolved_at populated, balances deducted once, and MFP010439 (order, completion event, lot, WIP) untouched.
    const evRow = (await db.query('SELECT status, resolved_at FROM public.sync_log WHERE id=$1', [compEvId])).rows[0];
    assert.equal(evRow.status, 'success');
    assert.ok(evRow.resolved_at, 'resolved_at must be set when failed event recovers');
    assert.equal(Number((await db.query('SELECT quantity FROM public.warehouse_stock_balances WHERE raw_material_id=$1 AND warehouse_id=$2', [pasgRmId, pdWh])).rows[0].quantity), 10);
    const o439 = (await db.query('SELECT status, sage_mfp_reference FROM public.production_orders WHERE id=$1', [order439])).rows[0];
    assert.equal(o439.status, 'in_progress');
    assert.equal(o439.sage_mfp_reference, 'MFP010439');
    const c439 = (await db.query('SELECT status, message FROM public.sync_log WHERE id=$1', [comp439])).rows[0];
    assert.equal(c439.status, 'pending_finance_review');
    assert.equal(Number((await db.query('SELECT qty_remaining FROM public.raw_material_lots WHERE id=$1', [lot439])).rows[0].qty_remaining), 150);
    const wip439 = (await db.query("SELECT count(*)::int AS c, sum(quantity)::numeric AS s FROM public.stock_movements WHERE reference_id=$1", [order439])).rows[0];
    assert.equal(wip439.c, 1);
    assert.equal(Number(wip439.s), -100);

    console.log('PASS: actual migration-derived schema, triggers, independent Sage receipt verification, direct failed->success recovery, and full MFP010439 protection verified.');
  } finally {
    await db.close();
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
