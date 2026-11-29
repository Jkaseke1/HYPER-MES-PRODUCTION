const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
// PGLITE_MODULE may point to an isolated installation outside the repository.
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');

const migration = path.resolve(__dirname, '../supabase/migrations/20261124213000_guard_manufacturing_attempts.sql');
const finalizerMigration = path.resolve(__dirname, '../supabase/migrations/20261127222000_finalize_sage_manufacturing_completion.sql');
const order = '00000000-0000-4000-8000-000000000001';
const ids = [1, 2, 3, 4, 5].map(n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`);

function worker(db, eventId, handleIssue) {
  const supabase = {
    async rpc(name, args) {
      assert.equal(name, 'claim_sage_manufacturing_attempt');
      try {
        const result = await db.query('SELECT public.claim_sage_manufacturing_attempt($1,$2,$3) AS result',
          [args.p_event_id, args.p_order_id, args.p_event_type]);
        return { data: result.rows[0].result, error: null };
      } catch (error) {
        return { data: null, error };
      }
    },
    from(table) {
      assert.equal(table, 'sync_log');
      let duplicate = false;
      const q = {
        select() { return q; }, order() { return q; }, limit() { return q; }, in() { return q; },
        eq() { return q; }, neq(key) { if (key === 'id') duplicate = true; return q; },
        then(resolve, reject) {
          if (duplicate) return Promise.resolve({ data: [], error: null }).then(resolve, reject);
          return db.query("SELECT * FROM public.sync_log WHERE id=$1 AND status='pending'", [eventId])
            .then(result => ({ data: result.rows, error: null })).then(resolve, reject);
        },
      };
      return q;
    },
  };
  const context = {
    module: { exports: {} }, Date, URL,
    console: { log() {}, warn() {}, error() {} },
    process: { env: { BRIDGE_DISABLE_STOCK_REFRESH: 'true' }, on() {} },
    require(name) {
      if (name === './lib/db') return { supabase, DRY_RUN: false };
      if (name === './goodsIssueAuto') return { handleGoodsIssue: handleIssue };
      return new Proxy({}, { get: () => async () => ({}) });
    },
  };
  const source = fs.readFileSync(path.resolve(__dirname, '../bridge/bridgeWorker.js'), 'utf8')
    .replace(/startWorker\(\)\.catch\(\(error\) => \{[\s\S]*?\}\);\s*$/, 'module.exports = { processPendingEvents };');
  vm.runInNewContext(source, context);
  return context.module.exports.processPendingEvents;
}

async function main() {
  const db = await PGlite.create();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.production_orders (
        id uuid PRIMARY KEY,
        status text NOT NULL DEFAULT 'in_progress',
        actual_end timestamptz,
        sage_mfp_reference text,
        updated_at timestamptz
      );
      CREATE TABLE public.warehouses (id uuid PRIMARY KEY, code text, is_active boolean);
      INSERT INTO public.warehouses VALUES ('99999999-0000-4000-8000-000000000001', 'PRODUCTION', true);
      CREATE TABLE public.raw_materials (id uuid PRIMARY KEY, code text, sage_code text);
      CREATE TABLE public.warehouse_stock_balances (
        raw_material_id uuid, warehouse_id uuid, quantity numeric, updated_at timestamptz,
        PRIMARY KEY (raw_material_id, warehouse_id)
      );
      CREATE TABLE public.stock_movements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        movement_type text NOT NULL, reference_type text DEFAULT '', reference_id uuid,
        raw_material_id uuid, warehouse_id uuid, quantity numeric NOT NULL DEFAULT 0,
        unit text DEFAULT 'kg', batch_number text DEFAULT '', movement_date timestamptz DEFAULT now(),
        performed_by uuid, notes text DEFAULT '', created_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.production_order_packaging (
        id uuid PRIMARY KEY, production_order_id uuid, item_code text,
        planned_qty numeric, actual_qty numeric DEFAULT 0, unit text
      );
      CREATE TABLE public.pd_warehouse_issue_orders (order_id uuid PRIMARY KEY, enabled boolean NOT NULL DEFAULT false);
      CREATE TABLE public.pd_warehouse_reservations (
        order_id uuid NOT NULL, sage_code text NOT NULL, warehouse_id integer NOT NULL,
        company_database text NOT NULL, quantity numeric NOT NULL, unit text NOT NULL,
        observed_at timestamptz NOT NULL, source_evidence text NOT NULL, actor_id uuid NOT NULL,
        PRIMARY KEY (order_id, sage_code)
      );
      CREATE TABLE public.sync_log (
        id uuid PRIMARY KEY, reference_id uuid, reference_type text, event_type text, status text,
        message text, sage_response jsonb, error_details jsonb, last_failed_at timestamptz,
        last_failure_message text, last_failure_details jsonb, next_retry_at timestamptz,
        retried_at timestamptz, resolved_at timestamptz, updated_at timestamptz
      );
      GRANT SELECT ON public.sync_log TO service_role;
    `);
    await db.exec(fs.readFileSync(migration, 'utf8'));
    await db.exec(fs.readFileSync(finalizerMigration, 'utf8'));
    await db.query('INSERT INTO public.production_orders VALUES ($1)', [order]);
    for (const [i, id] of ids.entries()) {
      await db.query(`INSERT INTO public.sync_log (id,reference_id,reference_type,event_type,status)
        VALUES ($1,$2,'production_orders',$3,'pending')`,
      [id, order, i === 3 ? 'production_completed' : 'materials_issued']);
    }

    const claim = async id => {
      const event = (await db.query('SELECT reference_id,event_type FROM public.sync_log WHERE id=$1', [id])).rows[0];
      return (await db.query('SELECT public.claim_sage_manufacturing_attempt($1,$2,$3) AS result',
        [id, event.reference_id, event.event_type])).rows[0].result;
    };
    const simultaneous = await Promise.all([claim(ids[0]), claim(ids[1])]);
    assert.deepEqual(simultaneous.sort(), ['claimed', 'reconciliation_required']);
    let rows = (await db.query('SELECT id,status,error_details,next_retry_at FROM public.sync_log ORDER BY id')).rows;
    assert.equal(rows[1].status, 'failed');
    assert.equal(rows[1].error_details.postingOutcomeUnknown, true);
    assert.equal(rows[1].next_retry_at, null);

    // A new caller sees the durable attempt even after the first caller exits.
    assert.equal(await claim(ids[2]), 'reconciliation_required');
    assert.equal(await claim(ids[3]), 'reconciliation_required', 'Completion must not overlap an uncertain issue');
    await db.query("UPDATE public.sync_log SET status='pending' WHERE id=$1", [ids[0]]);
    assert.equal(await claim(ids[0]), 'reconciliation_required', 'Resetting the same event cannot bypass the attempt record');
    assert.equal(await claim(ids[4]), 'reconciliation_required');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM public.sage_manufacturing_attempts')).rows[0].count, 1);

    const secondOrder = '00000000-0000-4000-8000-000000000002';
    const issue = '20000000-0000-4000-8000-000000000001';
    const completion = '20000000-0000-4000-8000-000000000002';
    await db.query('INSERT INTO public.production_orders VALUES ($1)', [secondOrder]);
    await db.query(`INSERT INTO public.sync_log (id,reference_id,reference_type,event_type,status) VALUES
      ($1,$3,'production_orders','materials_issued','pending'),
      ($2,$3,'production_orders','production_completed','pending')`, [issue, completion, secondOrder]);
    await db.exec('SET ROLE service_role');
    assert.equal(await claim(issue), 'claimed');
    assert.equal(await claim(issue), 'not_pending');
    await db.exec('RESET ROLE');
    await db.query("UPDATE public.sync_log SET status='success' WHERE id=$1", [issue]);
    assert.equal(await claim(completion), 'claimed', 'A completed issue must not block a later completion');
    await assert.rejects(db.query('SELECT public.claim_sage_manufacturing_attempt($1,$2,$3)',
      [completion, order, 'production_completed']), /Expected an order-level/);

    const legacyOrder = '00000000-0000-4000-8000-000000000003';
    const legacy = '30000000-0000-4000-8000-000000000001';
    const retry = '30000000-0000-4000-8000-000000000002';
    await db.query('INSERT INTO public.production_orders VALUES ($1)', [legacyOrder]);
    await db.query(`INSERT INTO public.sync_log (id,reference_id,reference_type,event_type,status) VALUES
      ($1,$3,'production_orders','materials_issued','processing'),
      ($2,$3,'production_orders','materials_issued','pending')`, [legacy, retry, legacyOrder]);
    assert.equal(await claim(retry), 'reconciliation_required', 'A pre-migration in-flight attempt must block a new post');

    const workerOrder = '00000000-0000-4000-8000-000000000004';
    const workerIds = [1, 2, 3].map(n => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
    await db.query('INSERT INTO public.production_orders VALUES ($1)', [workerOrder]);
    for (const id of workerIds) {
      await db.query(`INSERT INTO public.sync_log (id,reference_id,reference_type,event_type,status)
        VALUES ($1,$2,'production_orders','materials_issued','pending')`, [id, workerOrder]);
    }
    let posts = 0;
    let started;
    const postStarted = new Promise(resolve => { started = resolve; });
    const interruptedPost = async () => {
      posts++;
      started();
      return new Promise(() => {});
    };
    const first = worker(db, workerIds[0], interruptedPost);
    const second = worker(db, workerIds[1], interruptedPost);
    const fresh = worker(db, workerIds[2], interruptedPost);
    void first();
    await postStarted;
    await second();
    await fresh();
    assert.equal(posts, 1, 'Two workers and a fresh worker must not submit another Sage post');
    const workerRows = (await db.query('SELECT status,error_details FROM public.sync_log WHERE reference_id=$1 ORDER BY id', [workerOrder])).rows;
    assert.equal(workerRows[0].status, 'processing');
    assert.equal(workerRows[1].error_details.postingOutcomeUnknown, true);
    assert.equal(workerRows[2].error_details.postingOutcomeUnknown, true);

    await assert.rejects(db.query("UPDATE public.sync_log SET reference_id=$2 WHERE id=$1", [issue, order]),
      /cannot change identity/);
    await db.exec('GRANT SELECT, UPDATE ON public.sync_log TO authenticated; SET ROLE authenticated');
    await assert.rejects(db.query("UPDATE public.sync_log SET status='success' WHERE id=$1", [workerIds[0]]),
      /must be reconciled/);
    await db.exec('RESET ROLE');

    await db.exec('SET ROLE service_role');
    const finalized = (await db.query('SELECT public.finalize_sage_manufacturing_completion($1,$2,$3) AS result',
      [secondOrder, completion, JSON.stringify({ status: 'posted', sdkStatus: 'posted', processReference: 'MFP010447' })])).rows[0].result;
    assert.equal(finalized.id, completion);
    assert.equal(finalized.status, 'success');
    assert.equal(finalized.order_status, 'completed');
    const replay = (await db.query('SELECT public.finalize_sage_manufacturing_completion($1,$2,$3) AS result',
      [secondOrder, completion, JSON.stringify({ status: 'posted', sdkStatus: 'already-posted', processReference: 'MFP010447' })])).rows[0].result;
    assert.equal(replay.status, 'success');
    await assert.rejects(db.query('SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)',
      [secondOrder, completion, JSON.stringify({ status: 'posted', sdkStatus: 'posted', processReference: 'MFP010999' })]), /does not match posted processReference/);
    await assert.rejects(db.query('SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)',
      [order, ids[3], JSON.stringify({ status: 'posted', sdkStatus: 'posted' })]), /has not been claimed/);
    await db.exec('RESET ROLE');

    const privileges = (await db.query(`SELECT
      has_table_privilege('authenticated','public.sage_manufacturing_attempts','INSERT') AS insert_allowed,
      has_function_privilege('authenticated','public.claim_sage_manufacturing_attempt(uuid,uuid,text)','EXECUTE') AS execute_allowed,
      has_function_privilege('service_role','public.claim_sage_manufacturing_attempt(uuid,uuid,text)','EXECUTE') AS service_allowed,
      has_function_privilege('authenticated','public.finalize_sage_manufacturing_completion(uuid,uuid,jsonb)','EXECUTE') AS finalize_auth_allowed,
      has_function_privilege('service_role','public.finalize_sage_manufacturing_completion(uuid,uuid,jsonb)','EXECUTE') AS finalize_service_allowed`)).rows[0];
    assert.deepEqual(privileges, {
      insert_allowed: false,
      execute_allowed: false,
      service_allowed: true,
      finalize_auth_allowed: false,
      finalize_service_allowed: true,
    });
    console.log('PASS: worker overlap and interrupted-attempt blocking using PostgreSQL claims (single embedded database session).');
  } finally {
    await db.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
