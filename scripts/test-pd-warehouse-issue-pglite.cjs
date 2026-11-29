const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');

const setupSql = fs.readFileSync(path.resolve(__dirname, '../outputs/pd-stock-mode-candidate/setup.sql'), 'utf8');
const guardSql = fs.readFileSync(path.resolve(__dirname, '../supabase/migrations/20261124213000_guard_manufacturing_attempts.sql'), 'utf8');
const finalizerSql = fs.readFileSync(path.resolve(__dirname, '../supabase/migrations/20261127222000_finalize_sage_manufacturing_completion.sql'), 'utf8');

const INGREDIENTS = [
  ['BSP0001', 2.5],
  ['FFS0001', 50],
  ['LIF0001', 12],
  ['LSN0001', 0.6],
  ['MAW0001', 455],
  ['MCP0001', 7],
  ['MET0001', 1.4],
  ['SAS0001', 3],
  ['SOD0001', 0.3],
  ['SOS0001', 250],
  ['WHB0001', 218.2],
]; // Total = 1000.0 kg
const PACKAGING_CODE = 'PASG0050';
const PACKAGING_BAGS = 20;

const uuid = (prefix, n) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function main() {
  const db = await PGlite.create();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
      CREATE TABLE public.profiles(id uuid PRIMARY KEY, role text);
      CREATE TABLE public.formulations(id uuid PRIMARY KEY, status text);
      CREATE TABLE public.production_orders(
        id uuid PRIMARY KEY, batch_number text, status text, planned_qty numeric, formulation_id uuid,
        approved_by uuid, approved_at timestamptz, actual_end timestamptz,
        sage_mfp_reference text, updated_at timestamptz
      );
      CREATE TABLE public.warehouses(id uuid PRIMARY KEY, code text, is_active boolean);
      CREATE TABLE public.warehouse_stock_balances(
        raw_material_id uuid, warehouse_id uuid, quantity numeric, updated_at timestamptz,
        PRIMARY KEY (raw_material_id, warehouse_id)
      );
      CREATE TABLE public.stock_movements(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        movement_type text NOT NULL, reference_type text DEFAULT '', reference_id uuid,
        raw_material_id uuid, warehouse_id uuid, quantity numeric NOT NULL DEFAULT 0,
        unit text DEFAULT 'kg', batch_number text DEFAULT '', movement_date timestamptz DEFAULT now(),
        performed_by uuid, notes text DEFAULT '', created_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.raw_materials(id uuid PRIMARY KEY, code text, sage_code text, cost_per_unit numeric, current_stock numeric);
      CREATE TABLE public.raw_material_lots(id uuid, qty_remaining numeric);
      CREATE TABLE public.production_order_materials(
        id uuid PRIMARY KEY, production_order_id uuid, raw_material_id uuid, planned_qty numeric,
        unit text, issued boolean DEFAULT false, actual_qty numeric, issued_by uuid,
        issued_at timestamptz, unit_cost numeric, total_cost numeric
      );
      CREATE TABLE public.production_order_packaging(
        id uuid PRIMARY KEY, production_order_id uuid, item_code text, planned_qty numeric,
        actual_qty numeric DEFAULT 0, unit text, packaging_sku_id uuid
      );
      CREATE TABLE public.quality_lot_controls(raw_material_id uuid, disposition text);
      CREATE TABLE public.sync_log(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        reference_id uuid, reference_type text, event_type text, status text,
        message text, sage_response jsonb, error_details jsonb,
        last_failed_at timestamptz, last_failure_message text, last_failure_details jsonb,
        next_retry_at timestamptz, retried_at timestamptz, resolved_at timestamptz,
        updated_at timestamptz DEFAULT now(), details jsonb
      );
      GRANT SELECT ON public.sync_log TO service_role;
      CREATE FUNCTION public.record_production_daily_issues_once(uuid) RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
      CREATE FUNCTION public.log_approval_action(text,uuid,text,text,text,uuid,text) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION public.test_event() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status='materials_issued' AND OLD.status<>NEW.status THEN
          INSERT INTO public.sync_log(reference_id,reference_type,event_type,status)
          VALUES(NEW.id,'production_orders','materials_issued','pending');
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER issue_event AFTER UPDATE ON public.production_orders
      FOR EACH ROW EXECUTE FUNCTION public.test_event();
    `);
    await db.exec(setupSql);
    await db.exec(guardSql);
    await db.exec(finalizerSql);

    const actor = uuid('aaaaaaaa', 1);
    const formula = uuid('bbbbbbbb', 1);
    const pdWh = uuid('99999999', 1);
    const order1 = uuid('cccccccc', 1);
    const order2 = uuid('cccccccc', 2);

    await db.query("SELECT set_config('test.uid', $1, false)", [actor]);
    await db.query("INSERT INTO public.profiles VALUES ($1, 'finance')", [actor]);
    await db.query("INSERT INTO public.formulations VALUES ($1, 'active')", [formula]);
    await db.query("INSERT INTO public.warehouses VALUES ($1, 'PRODUCTION', true)", [pdWh]);

    const rmIds = [];
    for (const [i, [code, qty]] of INGREDIENTS.entries()) {
      const rmId = uuid('dddddddd', i + 1);
      rmIds.push([rmId, code, qty]);
      await db.query("INSERT INTO public.raw_materials VALUES ($1, $2, $2, 1.5, 1000)", [rmId, code]);
      await db.query("INSERT INTO public.warehouse_stock_balances VALUES ($1, $2, $3, now())", [rmId, pdWh, qty * 1.5]);
      await db.query("INSERT INTO public.raw_material_lots VALUES ($1, 1000)", [uuid('eeeeeeee', i + 1)]);
      await db.query("INSERT INTO public.pd_warehouse_item_policy VALUES ($1, true, 'kg', false, 'Reviewed')", [code]);
      // Give enough stock for 1 order (qty * 1.5), not 2 orders.
      await db.query("SELECT public.publish_verified_pd_stock($1, $2, clock_timestamp())", [code, qty * 1.5]);
    }
    await db.query("INSERT INTO public.raw_materials VALUES ($1, $2, $2, 1.5, 1000)", [uuid('dddddddd', 99), PACKAGING_CODE]);
    await db.query("INSERT INTO public.warehouse_stock_balances VALUES ($1, $2, 30, now())", [uuid('dddddddd', 99), pdWh]);
    await db.query("INSERT INTO public.pd_warehouse_item_policy VALUES ($1, true, 'bags', false, 'Reviewed')", [PACKAGING_CODE]);
    await db.query("SELECT public.publish_verified_pd_stock($1, $2, clock_timestamp())", [PACKAGING_CODE, 30]);

    async function seedOrder(orderId, batch) {
      await db.query("INSERT INTO public.production_orders (id, batch_number, status, planned_qty, formulation_id) VALUES ($1, $2, 'pending_finance', 1000, $3)", [orderId, batch, formula]);
      for (const [i, [rmId, , qty]] of rmIds.entries()) {
        await db.query(
          "INSERT INTO public.production_order_materials (id, production_order_id, raw_material_id, planned_qty, unit) VALUES ($1, $2, $3, $4, 'kg')",
          [uuid('11111111', (orderId === order1 ? 0 : 100) + i + 1), orderId, rmId, qty]
        );
      }
      await db.query(
        "INSERT INTO public.production_order_packaging VALUES ($1, $2, $3, $4, 0, 'bags', $5)",
        [uuid('22222222', orderId === order1 ? 1 : 2), orderId, PACKAGING_CODE, PACKAGING_BAGS, uuid('33333333', 1)]
      );
      await db.query("INSERT INTO public.pd_warehouse_issue_orders VALUES ($1, true, 'Hyperfeeds 2026 UAT', 19, 'MFP010447')", [orderId]);
    }

    await seedOrder(order1, 'MFP010447');
    await seedOrder(order2, 'MFP010448');

    // 1. Quality hold & lot-control guards block preview and issue.
    await db.query("INSERT INTO public.quality_lot_controls VALUES ($1, 'hold')", [rmIds[0][0]]);
    let prev = (await db.query('SELECT public.preview_pd_warehouse_issue($1) AS res', [order1])).rows[0].res;
    assert.equal(prev.ready, false);
    await assert.rejects(db.query('SELECT public.approve_pd_warehouse_issue($1)', [order1]), /PD availability check failed/);
    await db.query('DELETE FROM public.quality_lot_controls');

    // 2. Approve order1: reserves all 11 ingredients + 20 bags (12 reservation rows), does not mutate RM/lots.
    const issuedCount = (await db.query('SELECT public.approve_pd_warehouse_issue($1) AS n', [order1])).rows[0].n;
    assert.equal(issuedCount, 11);
    const resRows = (await db.query('SELECT sage_code, quantity, unit FROM public.pd_warehouse_reservations WHERE order_id=$1 ORDER BY sage_code', [order1])).rows;
    assert.equal(resRows.length, 12);
    assert.equal(Number(resRows.find(r => r.sage_code === PACKAGING_CODE).quantity), 20);
    assert.equal(resRows.find(r => r.sage_code === PACKAGING_CODE).unit, 'bags');
    assert.equal((await db.query('SELECT min(current_stock)::int AS m FROM public.raw_materials')).rows[0].m, 1000);
    assert.equal((await db.query('SELECT min(qty_remaining)::int AS m FROM public.raw_material_lots')).rows[0].m, 1000);

    // 3. Immutable requirements after reservation.
    await assert.rejects(
      db.query('UPDATE public.production_order_materials SET planned_qty=999 WHERE production_order_id=$1 AND raw_material_id=$2', [order1, rmIds[0][0]]),
      /Reserved issue requirements cannot be changed/
    );
    await assert.rejects(
      db.query('UPDATE public.production_order_packaging SET planned_qty=21 WHERE production_order_id=$1', [order1]),
      /Reserved packaging requirements cannot be changed/
    );

    // 4. Cross-order reservation protection: order2 cannot spend order1's reserved PD stock.
    prev = (await db.query('SELECT public.preview_pd_warehouse_issue($1) AS res', [order2])).rows[0].res;
    assert.equal(prev.ready, false);
    await assert.rejects(db.query('SELECT public.approve_pd_warehouse_issue($1)', [order2]), /PD availability check failed/);

    // 5. Exactly-once claim + failure/retry guard + atomic completion finalizer.
    const issueEventId = (await db.query("SELECT id FROM public.sync_log WHERE reference_id=$1 AND event_type='materials_issued'", [order1])).rows[0].id;
    assert.equal((await db.query("SELECT public.claim_sage_manufacturing_attempt($1,$2,'materials_issued') AS r", [issueEventId, order1])).rows[0].r, 'claimed');
    assert.equal((await db.query("SELECT public.claim_sage_manufacturing_attempt($1,$2,'materials_issued') AS r", [issueEventId, order1])).rows[0].r, 'not_pending');

    // Resetting status back to pending cannot bypass the durable attempt record.
    await db.query("UPDATE public.sync_log SET status='pending' WHERE id=$1", [issueEventId]);
    assert.equal((await db.query("SELECT public.claim_sage_manufacturing_attempt($1,$2,'materials_issued') AS r", [issueEventId, order1])).rows[0].r, 'reconciliation_required');

    // Once reconciled to success, completion can be claimed and finalized atomically.
    await db.query("UPDATE public.sync_log SET status='success', updated_at=clock_timestamp() WHERE id=$1", [issueEventId]);
    await db.query("UPDATE public.production_orders SET status='in_progress' WHERE id=$1", [order1]);
    const compEventId = uuid('ffffffff', 1);
    await db.query("INSERT INTO public.sync_log (id, reference_id, reference_type, event_type, status) VALUES ($1,$2,'production_orders','production_completed','pending')", [compEventId, order1]);
    assert.equal((await db.query("SELECT public.claim_sage_manufacturing_attempt($1,$2,'production_completed') AS r", [compEventId, order1])).rows[0].r, 'claimed');

    const finalized = (await db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3) AS r", [
      order1, compEventId, JSON.stringify({ status: 'posted', sdkStatus: 'posted', processReference: 'MFP010447' }),
    ])).rows[0].r;
    assert.equal(finalized.status, 'success');
    assert.equal(finalized.order_status, 'completed');

    // Replay recovery with actual MFP010447 Sage receipt evidence succeeds idempotently; mismatched fails.
    const actualSageReceipt = {
      status: 'posted',
      sdkStatus: 'already-posted',
      environment: 'UAT',
      companyDatabase: 'Hyperfeeds UAT Bench 20261124',
      processReference: 'MFP010447',
      quantity: 20,
      componentValue: 444.132,
      unitCost: 22.2066,
      wipNet: 0,
      document: { documentId: 33258, item: 'UATBSG50-446', warehouse: 19, project: 'GRA' },
    };
    const replayed = (await db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3) AS r", [
      order1, compEventId, JSON.stringify(actualSageReceipt),
    ])).rows[0].r;
    assert.equal(replayed.status, 'success');
    await assert.rejects(
      db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)", [
        order1, compEventId, JSON.stringify({ status: 'posted', sdkStatus: 'posted', processReference: 'MFP010999' }),
      ]),
      /does not match posted processReference/
    );

    // Verify exact Plant PD deductions: 11 ingredients (-1000 kg) + 1 packaging (-20 bags PASG0050), no duplicates on replay.
    const movements = (await db.query("SELECT raw_material_id, quantity, unit, notes FROM public.stock_movements WHERE reference_id=$1 ORDER BY notes", [order1])).rows;
    assert.equal(movements.length, 12);
    const bagMove = movements.find(m => m.notes === 'PD warehouse deduction: PASG0050');
    assert.equal(Number(bagMove.quantity), -20);
    assert.equal(bagMove.unit, 'bags');
    const kgSum = movements.filter(m => m.unit === 'kg').reduce((s, m) => s + Number(m.quantity), 0);
    assert.equal(Math.round(kgSum * 1000) / 1000, -1000);
    assert.equal(Number((await db.query("SELECT actual_qty FROM public.production_order_packaging WHERE production_order_id=$1", [order1])).rows[0].actual_qty), 20);
    // Verify each of the 11 ingredient balances decreased by its exact recipe quantity (1.5*qty -> 0.5*qty) and PASG0050 decreased by 20 (30 -> 10).
    for (const [rmId, code, qty] of rmIds) {
      const bal = Number((await db.query("SELECT quantity FROM public.warehouse_stock_balances WHERE raw_material_id=$1 AND warehouse_id=$2", [rmId, pdWh])).rows[0].quantity);
      assert.equal(Math.round(bal * 10000) / 10000, Math.round((qty * 0.5) * 10000) / 10000, `Ingredient ${code} balance mismatch`);
    }
    const bagBal = Number((await db.query("SELECT quantity FROM public.warehouse_stock_balances WHERE raw_material_id=$1 AND warehouse_id=$2", [uuid('dddddddd', 99), pdWh])).rows[0].quantity);
    assert.equal(bagBal, 10, 'PASG0050 balance must decrease by 20 (30 -> 10)');

    // Fail-closed check 1: reservations that do not match the frozen recipe must reject finalization.
    const orderFail = uuid('cccccccc', 3);
    const compFail = uuid('ffffffff', 2);
    await db.query("INSERT INTO public.production_orders (id, batch_number, status, planned_qty, formulation_id) VALUES ($1, 'MFP010499', 'in_progress', 10, $2)", [orderFail, formula]);
    await db.query("INSERT INTO public.production_order_materials (id, production_order_id, raw_material_id, planned_qty, unit, issued, actual_qty) VALUES ($1, $2, $3, 10, 'kg', true, 10)", [uuid('11111111', 999), orderFail, rmIds[0][0]]);
    await db.query("INSERT INTO public.pd_warehouse_issue_orders VALUES ($1, true, 'Hyperfeeds 2026 UAT', 19, 'Frozen recipe mismatch')", [orderFail]);
    await db.query("INSERT INTO public.pd_warehouse_reservations VALUES ($1, $2, 19, 'Hyperfeeds 2026 UAT', 5, 'kg', now(), 'test', $3)", [orderFail, rmIds[0][1], actor]);
    await db.query("INSERT INTO public.sync_log (id, reference_id, reference_type, event_type, status) VALUES ($1,$2,'production_orders','production_completed','pending')", [compFail, orderFail]);
    await db.query("SELECT public.claim_sage_manufacturing_attempt($1,$2,'production_completed')", [compFail, orderFail]);
    await assert.rejects(
      db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)", [orderFail, compFail, JSON.stringify({ status: 'posted', sdkStatus: 'posted', processReference: 'MFP010499' })]),
      /do not match the frozen recipe/
    );

    // Fail-closed check 2: missing raw_materials mapping (e.g. packaging code not in raw_materials) must reject finalization.
    const orderMap = uuid('cccccccc', 4);
    const compMap = uuid('ffffffff', 3);
    await db.query("INSERT INTO public.production_orders (id, batch_number, status, planned_qty, formulation_id) VALUES ($1, 'MFP010500', 'in_progress', 5, $2)", [orderMap, formula]);
    await db.query("INSERT INTO public.production_order_packaging VALUES ($1, $2, 'MISSING_CODE', 5, 0, 'bags', $3)", [uuid('22222222', 99), orderMap, uuid('33333333', 1)]);
    await db.query("INSERT INTO public.pd_warehouse_issue_orders VALUES ($1, true, 'Hyperfeeds 2026 UAT', 19, 'Missing mapping')", [orderMap]);
    await db.query("INSERT INTO public.pd_warehouse_reservations VALUES ($1, 'MISSING_CODE', 19, 'Hyperfeeds 2026 UAT', 5, 'bags', now(), 'test', $2)", [orderMap, actor]);
    await db.query("INSERT INTO public.sync_log (id, reference_id, reference_type, event_type, status) VALUES ($1,$2,'production_orders','production_completed','pending')", [compMap, orderMap]);
    await db.query("SELECT public.claim_sage_manufacturing_attempt($1,$2,'production_completed')", [compMap, orderMap]);
    await assert.rejects(
      db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)", [orderMap, compMap, JSON.stringify({ status: 'posted', sdkStatus: 'posted', processReference: 'MFP010500' })]),
      /Missing raw_materials mapping/
    );

    // Existing lot-linked order check: 11 ingredients already deducted at issue time must NOT be deducted twice; 20 bags deducted once.
    const orderLot = uuid('cccccccc', 5);
    const compLot = uuid('ffffffff', 4);
    await db.query("UPDATE public.warehouse_stock_balances SET quantity = 20 WHERE raw_material_id=$1 AND warehouse_id=$2", [uuid('dddddddd', 99), pdWh]);
    await db.query("INSERT INTO public.production_orders (id, batch_number, status, planned_qty, formulation_id) VALUES ($1, 'MFP010439', 'in_progress', 1000, $2)", [orderLot, formula]);
    for (const [i, [rmId, , qty]] of rmIds.entries()) {
      const lineId = uuid('11111111', 500 + i);
      await db.query("INSERT INTO public.production_order_materials (id, production_order_id, raw_material_id, planned_qty, unit, issued, actual_qty) VALUES ($1, $2, $3, $4, 'kg', true, $4)", [lineId, orderLot, rmId, qty]);
      await db.query("INSERT INTO public.stock_movements (movement_type, reference_type, reference_id, raw_material_id, warehouse_id, quantity, unit, batch_number, notes) VALUES ('production_input', 'production_order_material', $1, $2, $3, $4, 'kg', 'MFP010439', 'Issued from order-linked PD stock')", [lineId, rmId, pdWh, -qty]);
    }
    const pkgLotId = uuid('22222222', 5);
    await db.query("INSERT INTO public.production_order_packaging VALUES ($1, $2, $3, 20, 0, 'bags', $4)", [pkgLotId, orderLot, PACKAGING_CODE, uuid('33333333', 1)]);
    await db.query("INSERT INTO public.sync_log (id, reference_id, reference_type, event_type, status) VALUES ($1,$2,'production_orders','production_completed','pending')", [compLot, orderLot]);
    await db.query("SELECT public.claim_sage_manufacturing_attempt($1,$2,'production_completed')", [compLot, orderLot]);
    await db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)", [orderLot, compLot, JSON.stringify({ status: 'posted', sdkStatus: 'posted', processReference: 'MFP010439' })]);
    await db.query("SELECT public.finalize_sage_manufacturing_completion($1,$2,$3)", [orderLot, compLot, JSON.stringify({ status: 'posted', sdkStatus: 'already-posted', processReference: 'MFP010439' })]);
    // 11 ingredient balances remain untouched (still 0.5*qty from earlier); PASG0050 dropped 20 -> 0 once.
    for (const [rmId, code, qty] of rmIds) {
      const bal = Number((await db.query("SELECT quantity FROM public.warehouse_stock_balances WHERE raw_material_id=$1 AND warehouse_id=$2", [rmId, pdWh])).rows[0].quantity);
      assert.equal(Math.round(bal * 10000) / 10000, Math.round((qty * 0.5) * 10000) / 10000, `Lot-linked ingredient ${code} deducted twice!`);
    }
    assert.equal(Number((await db.query("SELECT quantity FROM public.warehouse_stock_balances WHERE raw_material_id=$1 AND warehouse_id=$2", [uuid('dddddddd', 99), pdWh])).rows[0].quantity), 0);
    assert.equal((await db.query("SELECT count(*)::int AS c FROM public.stock_movements WHERE reference_id=$1 AND reference_type='production_order_packaging'", [pkgLotId])).rows[0].c, 1);

    console.log('PASS: 11 ingredients + 20 bags PD deductions & reservations, frozen-recipe check, lot-linked non-duplication, Sage receipt recovery, and atomic finalizer (single embedded PGlite session).');
  } finally {
    await db.close();
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
