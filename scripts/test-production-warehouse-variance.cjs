const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const exported = {};
vm.runInNewContext(
  ts.transpileModule(
    fs.readFileSync(path.resolve(__dirname, '../src/lib/productionWarehouseFilter.ts'), 'utf8'),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
      },
    },
  ).outputText,
  { exports: exported },
);

const {
  buildFinishedGoodExclusionSets,
  isExcludedFromProductionRawMaterials,
} = exported;

// 1. Finished Goods exclusion unit tests
const formulations = [
  { code: 'BSUM40', sage_code: 'BSUM40' },
  { code: 'BSUM50', sage_code: 'BSUM50' },
  { code: 'BFP10', sage_code: 'BFP10' },
  { code: 'BFP25', sage_code: 'BFP25' },
  { code: 'BGCON50', sage_code: 'BGCON50' },
  { code: 'BGC50', sage_code: 'BGC50' },
  { code: 'BGP10', sage_code: 'BGP10' },
  { code: 'BGP25', sage_code: 'BGP25' },
  { code: 'FFS0001', sage_code: 'FFS0001' },
];

const sagePdRows = [
  { raw_material_id: 'rm-fg-1', formulation_id: 'form-1', sage_code: 'BSUM40', quantity: 15650, formulations: { code: 'BSUM40', name: 'Broiler Starter Mash 40kg' } },
  { raw_material_id: null, formulation_id: 'form-2', sage_code: 'CUSTOMFG50', quantity: 5000, formulations: { code: 'CUSTOMFG50', name: 'Custom Feed 50kg' } },
  { raw_material_id: null, formulation_id: 'form-ffs', sage_code: 'FFS0001', quantity: 66451.5583, formulations: { code: 'FFS0001', name: 'Full Fat Soya Meal' } },
  { raw_material_id: 'rm-bfp0001', formulation_id: null, sage_code: 'BFP0001', quantity: 2252.3196, formulations: null },
  { raw_material_id: 'rm-pkg-1', formulation_id: null, sage_code: 'PASG0050', quantity: 400, formulations: null },
];

const { finishedGoodCodes, finishedGoodRawMaterialIds } = buildFinishedGoodExclusionSets(formulations, sagePdRows);

for (const fgCode of ['BSUM40', 'BSUM50', 'BFP10', 'BFP25', 'BGCON50', 'BGC50', 'BGP10', 'BGP25', 'CUSTOMFG50']) {
  assert.equal(
    isExcludedFromProductionRawMaterials({ id: `id-${fgCode}`, code: fgCode, sage_code: fgCode, category: '' }, finishedGoodCodes, finishedGoodRawMaterialIds),
    true,
    `Expected finished good ${fgCode} to be excluded from raw-material floor table`,
  );
}

// Non-stock Sage codes and explicit finished_good category must also be excluded
assert.equal(
  isExcludedFromProductionRawMaterials({ id: 'rm-svc', code: 'SERVICE ITEM' }, finishedGoodCodes, finishedGoodRawMaterialIds),
  true,
);
assert.equal(
  isExcludedFromProductionRawMaterials({ id: 'rm-cat', code: 'LEGACY99', category: 'finished_goods' }, finishedGoodCodes, finishedGoodRawMaterialIds),
  true,
);
assert.equal(
  isExcludedFromProductionRawMaterials({ id: 'rm-fg-1', code: 'ALIAS1', category: '' }, finishedGoodCodes, finishedGoodRawMaterialIds),
  true,
);

// Real raw materials, dual-role manufactured raw materials (FFS0001), premixes/macropacks, and packaging must NOT be excluded
for (const rm of [
  { id: 'rm-ffs0001', code: 'FFS0001', sage_code: 'FFS0001', category: 'protein', hasFloorActivity: true },
  { id: 'rm-bfp0001', code: 'BFP0001', sage_code: 'BFP0001', category: 'vitamin' },
  { id: 'rm-bsp0001', code: 'BSP0001', sage_code: 'BSP0001', category: 'vitamin' },
  { id: 'rm-pkg-1', code: 'PASG0050', sage_code: 'PASG0050', category: '' },
  { id: 'rm-maize', code: 'MAW0001', sage_code: 'MAW0001', category: 'grain' },
]) {
  assert.equal(
    isExcludedFromProductionRawMaterials(rm, finishedGoodCodes, finishedGoodRawMaterialIds),
    false,
    `Expected real raw material ${rm.code} to remain visible in raw-material floor table`,
  );
}

// 2. ProductionWarehousePage wiring checks
const page = fs.readFileSync(path.resolve(__dirname, '../src/pages/ProductionWarehousePage.tsx'), 'utf8').replace(/\r\n/g, '\n');
assert.match(page, /from\('formulations'\)\.select\('code, sage_code'\)/);
assert.match(page, /\.eq\('warehouses\.code', 'PRODUCTION'\)/);
assert.match(page, /buildFinishedGoodExclusionSets/);
assert.match(page, /isExcludedFromProductionRawMaterials/);
assert.match(page, /rpc\('align_pd_floor_balance'/);
assert.match(page, /PD Alignment/);
assert.match(page, /Manufactured Finished Goods in PD/);

// 3. Optional PGlite verification of align_pd_floor_balance SQL migration
async function testSqlInPglite() {
  let PGlite;
  try {
    ({ PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite'));
  } catch {
    console.log('INFO: @electric-sql/pglite not installed; skipping live SQL execution test.');
    return;
  }

  const migrationSql = fs.readFileSync(
    path.resolve(__dirname, '../supabase/migrations/20261226_align_pd_floor_balance_rpc.sql'),
    'utf8',
  );

  const db = await PGlite.create();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
      CREATE TABLE public.profiles(id uuid PRIMARY KEY, role text);
      CREATE TABLE public.warehouses(id uuid PRIMARY KEY, code text, is_active boolean);
      CREATE TABLE public.raw_materials(id uuid PRIMARY KEY, code text, sage_code text, name text, unit text, category text);
      CREATE TABLE public.formulations(id uuid PRIMARY KEY, code text, sage_code text);
      CREATE TABLE public.warehouse_stock_balances(
        raw_material_id uuid, warehouse_id uuid, quantity numeric, updated_at timestamptz,
        PRIMARY KEY (raw_material_id, warehouse_id)
      );
      CREATE TABLE public.stock_movements(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        movement_type text NOT NULL CHECK (movement_type IN ('receipt','issue','transfer','adjustment','production_input','production_output','dispatch')),
        reference_type text DEFAULT '', reference_id uuid,
        raw_material_id uuid, warehouse_id uuid, quantity numeric NOT NULL DEFAULT 0,
        unit text DEFAULT 'kg', batch_number text DEFAULT '', movement_date timestamptz DEFAULT now(),
        performed_by uuid, notes text DEFAULT '', created_at timestamptz DEFAULT now()
      );
    `);
    await db.exec(migrationSql);

    const financeId = '11111111-0000-4000-8000-000000000001';
    const operatorId = '11111111-0000-4000-8000-000000000002';
    const pdWhId = '22222222-0000-4000-8000-000000000001';
    const bfpId = '33333333-0000-4000-8000-000000000001';
    const fgRmId = '33333333-0000-4000-8000-000000000002';

    await db.query("INSERT INTO public.profiles VALUES ($1, 'finance'), ($2, 'operator')", [financeId, operatorId]);
    await db.query("INSERT INTO public.warehouses VALUES ($1, 'PRODUCTION', true)", [pdWhId]);
    await db.query("INSERT INTO public.raw_materials VALUES ($1, 'BFP0001', 'BFP0001', 'Broiler Finisher Premix', 'kg', 'additive')", [bfpId]);
    await db.query("INSERT INTO public.raw_materials VALUES ($1, 'BSUM40', 'BSUM40', 'Broiler Starter Mash 40kg', 'kg', 'other')", [fgRmId]);
    await db.query("INSERT INTO public.formulations VALUES ('44444444-0000-4000-8000-000000000001', 'BSUM40', 'BSUM40')");
    await db.query("INSERT INTO public.warehouse_stock_balances VALUES ($1, $2, 1527.8196, now())", [bfpId, pdWhId]);

    // Unauthorized role rejected
    await db.query("SELECT set_config('test.uid', $1, false)", [operatorId]);
    await assert.rejects(
      db.query("SELECT public.align_pd_floor_balance($1, 2252.3196, $2, 'Stock take')", [bfpId, operatorId]),
      /Only Finance, Accountant, MD, or an Administrator/,
    );

    // Finished good rejected
    await db.query("SELECT set_config('test.uid', $1, false)", [financeId]);
    await assert.rejects(
      db.query("SELECT public.align_pd_floor_balance($1, 15650, $2, 'Stock take')", [fgRmId, financeId]),
      /Finished goods are managed separately/,
    );

    // Real raw material BFP0001 aligned from 1527.8196 -> 2252.3196 (+724.5000)
    const res = (await db.query(
      "SELECT public.align_pd_floor_balance($1, 2252.3196, $2, 'Physical stock take verified against Sage PD', 'ST-2026-001') AS r",
      [bfpId, financeId],
    )).rows[0].r;
    assert.equal(res.status, 'aligned');
    assert.equal(Number(res.previous_quantity), 1527.8196);
    assert.equal(Number(res.new_quantity), 2252.3196);
    assert.equal(Number(res.delta), 724.5);

    const bal = (await db.query("SELECT quantity FROM public.warehouse_stock_balances WHERE raw_material_id=$1 AND warehouse_id=$2", [bfpId, pdWhId])).rows[0];
    assert.equal(Number(bal.quantity), 2252.3196);

    const mov = (await db.query("SELECT movement_type, reference_type, quantity, batch_number, notes FROM public.stock_movements WHERE raw_material_id=$1", [bfpId])).rows[0];
    assert.equal(mov.movement_type, 'production_input');
    assert.equal(mov.reference_type, 'pd_balance_alignment');
    assert.equal(Number(mov.quantity), 724.5);
    assert.equal(mov.batch_number, 'ST-2026-001');
    assert.match(mov.notes, /Physical stock take verified against Sage PD/);

    // Second call with same target is idempotent
    const res2 = (await db.query(
      "SELECT public.align_pd_floor_balance($1, 2252.3196, $2, 'Re-check', 'ST-2026-001') AS r",
      [bfpId, financeId],
    )).rows[0].r;
    assert.equal(res2.status, 'already_aligned');
    assert.equal((await db.query("SELECT count(*)::int AS c FROM public.stock_movements WHERE raw_material_id=$1", [bfpId])).rows[0].c, 1);

    console.log('PASS: PGlite SQL verification of align_pd_floor_balance succeeded.');
  } finally {
    await db.close();
  }
}

testSqlInPglite()
  .then(() => {
    console.log('PASS: Finished Goods excluded from Production Warehouse raw-material table & PD floor alignment verified.');
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
