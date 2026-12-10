// Read-only Sage stock cache synchronizer. Sage remains the inventory authority.

const http = require('http');
const https = require('https');
const { supabase } = require('./lib/db');
const { ALLOWED_UAT_DATABASES, PRODUCTION_DATABASE, isProductionNativeAllowed } = require('./lib/manufacturingEndpoint');

const SDK_BASE_URL = (process.env.SAGE_SDK_API_BASE_URL || 'http://127.0.0.1:5088').replace(/\/+$/, '');
const SDK_API_KEY = process.env.SAGE_SDK_API_KEY || process.env.HYPER_SAGE_API_KEY;
const WAREHOUSES = [
  { code: 'RM', id: 18 },
  { code: 'PD', id: 19 },
];
const FINISHED_GOODS_WAREHOUSES = [
  { code: 'PD', id: 19 },
  { code: 'DEB', id: 17 },
  { code: 'DSP', id: 20 }, // retained for historical receipts only
];
// These active MES records do not currently have usable Sage RM/PD warehouse
// balances. Keep them operational in MES, but omit them from broad cache refreshes.
const BROAD_STOCK_SYNC_EXCLUSIONS = new Set([
  '77', '79', 'CLE0001', 'ETB0001', 'PAS00025', 'PAS00050', 'PAS0025',
  'PHB 15', 'PIPBSM001', 'TRA', 'WIB15', 'WIB-REC01',
]);
const FULL_SYNC_BATCH_SIZE = Math.max(1, Number(process.env.SAGE_STOCK_SYNC_BATCH_SIZE || 50));
let nextFullSyncOffset = 0;

function getJson(urlString) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request({
      method: 'GET',
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      headers: { 'X-Hyper-Api-Key': SDK_API_KEY },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => {
        let parsed = {};
        try { parsed = body ? JSON.parse(body) : {}; } catch (_) { parsed = { message: body }; }
        if (response.statusCode >= 200 && response.statusCode < 300) return resolve(parsed);
        reject(new Error(parsed.message || parsed.Message || `HTTP ${response.statusCode}`));
      });
    });
    request.on('error', (error) => reject(error));
    request.end();
  });
}

async function loadMaterials(itemCodes, { fullSync = false } = {}) {
  let query = supabase
    .from('raw_materials')
    .select('id, code, sage_code')
    .eq('is_active', true)
    .order('id');
  if (!itemCodes?.length && !fullSync) {
    query = query.range(nextFullSyncOffset, nextFullSyncOffset + FULL_SYNC_BATCH_SIZE - 1);
  }
  const { data, error } = await query;
  if (error) throw new Error(`Could not load MES raw materials: ${error.message}`);
  const includeAllPackaging = Boolean(fullSync) || (!itemCodes?.length && nextFullSyncOffset === 0);
  if (!itemCodes?.length && !fullSync) {
    nextFullSyncOffset = (data || []).length < FULL_SYNC_BATCH_SIZE
      ? 0
      : nextFullSyncOffset + FULL_SYNC_BATCH_SIZE;
  }
  const requestedCodes = itemCodes?.length
    ? new Set(itemCodes.map((itemCode) => String(itemCode).trim().toUpperCase()))
    : null;
  const materials = (data || []).filter((material) => {
    const itemCode = (material.sage_code || material.code || '').trim().toUpperCase();
    if (!itemCode || (requestedCodes && !requestedCodes.has(itemCode))) return false;
    return requestedCodes !== null || !BROAD_STOCK_SYNC_EXCLUSIONS.has(itemCode);
  });
  if (requestedCodes || includeAllPackaging) {
    let pkgQuery = supabase.from('packaging_skus').select('sage_stock_code').eq('is_active', true);
    if (requestedCodes) {
      const missing = [...requestedCodes].filter(code => !materials.some(material => (material.sage_code || material.code).trim().toUpperCase() === code));
      pkgQuery = missing.length ? pkgQuery.in('sage_stock_code', missing) : null;
    }
    if (pkgQuery) {
      const { data: packaging, error: packagingError } = await pkgQuery;
      if (packagingError) throw new Error('Could not load packaging Sage mappings: ' + packagingError.message);
      const { data: allActiveRms, error: allActiveRmsError } = await supabase
        .from('raw_materials')
        .select('id, code, sage_code')
        .eq('is_active', true);
      if (allActiveRmsError) throw new Error('Could not resolve packaging raw materials: ' + allActiveRmsError.message);
      const rmByCode = new Map();
      for (const rm of allActiveRms || []) {
        const rmCode = (rm.sage_code || rm.code || '').trim().toUpperCase();
        if (rmCode && !rmByCode.has(rmCode)) rmByCode.set(rmCode, rm);
      }
      for (const sku of packaging || []) {
        const code = String(sku.sage_stock_code || '').trim().toUpperCase();
        if (!code || materials.some(material => (material.sage_code || material.code || '').trim().toUpperCase() === code)) continue;
        if (requestedCodes === null && BROAD_STOCK_SYNC_EXCLUSIONS.has(code)) continue;
        const matchedRm = rmByCode.get(code);
        materials.push(matchedRm || { id: null, code, sage_code: code });
      }
    }
  }
  if (!materials.length || requestedCodes !== null) return materials;

  // Finished goods can exist in the legacy raw_materials catalogue as well as
  // formulations. Their PD/DEB balance belongs to the formulation record; do
  // not overwrite it with a raw-material source during rolling reconciliation.
  const codes = [...new Set(materials.map((material) => (material.sage_code || material.code).trim().toUpperCase()))];
  const { data: formulations, error: formulationError } = await supabase
    .from('formulations')
    .select('sage_code')
    .eq('status', 'active')
    .in('sage_code', codes);
  if (formulationError) throw new Error(`Could not identify finished-good Sage codes: ${formulationError.message}`);

  const finishedGoodCodes = new Set((formulations || []).map((formulation) => (formulation.sage_code || '').trim().toUpperCase()));
  return materials.filter((material) => !finishedGoodCodes.has((material.sage_code || material.code).trim().toUpperCase()));
}

async function publishVerifiedPdStock(stock, itemCode, warehouse) {
  if (process.env.SAGE_PD_WAREHOUSE_ISSUE_ENABLED !== 'true' || warehouse.code !== 'PD') return;
  const { data: policy, error: policyError } = await supabase.from('pd_warehouse_item_policy')
    .select('unit, review_note').eq('sage_code', itemCode).eq('warehouse_mode_allowed', true).maybeSingle();
  if (policyError) throw new Error(policyError.message);
  if (!policy) return;

  // This candidate can publish only for the verified UAT native SDK. The
  // item policy records an explicit manual review of lot requirements and UOM.
  const observedAt = Date.parse(stock.readAtUtc);
  const age = Date.now() - observedAt;
  let hostname = '';
  try { hostname = new URL(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL).hostname; } catch { hostname = ''; }
  const isProd = isProductionNativeAllowed(hostname);
  const expectedEnv = isProd ? 'Production' : 'UAT';
  const expectedDatabase = process.env.SAGE_EXPECTED_COMPANY_DATABASE || (isProd ? PRODUCTION_DATABASE : 'Hyperfeeds 2026 UAT');
  const dbAllowed = isProd ? stock.companyDatabase === PRODUCTION_DATABASE : ALLOWED_UAT_DATABASES.has(stock.companyDatabase);
  if (stock.status !== 'ok' || stock.itemCode !== itemCode || stock.warehouse !== 'PD'
      || stock.warehouseId !== 19 || stock.environment !== expectedEnv
      || !dbAllowed
      || stock.companyDatabase !== expectedDatabase || stock.manufacturingWipVerified !== true
      || !Number.isFinite(stock.availableQuantity) || !Number.isFinite(age) || age < 0 || age > 600000) {
    throw new Error('Verified Sage PD availability is missing for ' + itemCode);
  }
  const { error } = await supabase.rpc('publish_verified_pd_stock', {
    p_sage_code: itemCode,
    p_available_quantity: Math.max(0, stock.availableQuantity),
    p_observed_at: new Date(observedAt).toISOString(),
  });
  if (error) throw new Error(error.message);
}

async function syncSageStock(itemCodes, { fullSync = false, warehouseCodes } = {}) {
  if (!SDK_API_KEY) throw new Error('Missing SAGE_SDK_API_KEY or HYPER_SAGE_API_KEY for Sage stock sync');
  const materials = await loadMaterials(itemCodes, { fullSync });
  const requestedWarehouses = (warehouseCodes || []).map((code) => String(code).trim().toUpperCase()).filter(Boolean);
  const warehouses = requestedWarehouses.length
    ? WAREHOUSES.filter((warehouse) => requestedWarehouses.includes(warehouse.code))
    : WAREHOUSES;
  if (requestedWarehouses.length && warehouses.length !== requestedWarehouses.length) {
    throw new Error(`Unknown Sage warehouse requested: ${requestedWarehouses.filter((code) => !warehouses.some((warehouse) => warehouse.code === code)).join(', ')}`);
  }
  let synced = 0;
  const syncedCodes = new Set();
  const failures = [];

  for (const material of materials) {
    const itemCode = (material.sage_code || material.code).trim().toUpperCase();
    for (const warehouse of warehouses) {
      try {
        const stock = await getJson(`${SDK_BASE_URL}/api/v1/stock?itemCode=${encodeURIComponent(itemCode)}&warehouse=${encodeURIComponent(warehouse.code)}`);
        const nativeManufacturing = process.env.SAGE_NATIVE_MANUFACTURING_ENABLED === 'true';
        const resolvedQty = typeof stock.availableQuantity === 'number' && Number.isFinite(stock.availableQuantity)
          ? stock.availableQuantity
          : stock.quantity;
        if (nativeManufacturing && (typeof resolvedQty !== 'number' || !Number.isFinite(resolvedQty))) {
          throw new Error(`Sage available quantity is missing or invalid for ${itemCode}/${warehouse.code}`);
        }
        const { error } = await supabase.from('sage_stock_balances').upsert({
          raw_material_id: material.id,
          sage_code: itemCode,
          warehouse_id: warehouse.id,
          quantity: nativeManufacturing ? resolvedQty : Number(stock.quantity || 0),
          average_unit_cost: stock.averageUnitCost != null && Number.isFinite(Number(stock.averageUnitCost)) && Number(stock.averageUnitCost) >= 0
            ? Number(stock.averageUnitCost) : null,
          cost_synced_at: stock.averageUnitCost != null && Number.isFinite(Number(stock.averageUnitCost)) && Number(stock.averageUnitCost) >= 0
            ? (stock.readAtUtc || new Date().toISOString()) : null,
          cost_currency: stock.averageUnitCost != null && Number.isFinite(Number(stock.averageUnitCost)) && Number(stock.averageUnitCost) >= 0 && stock.currency && String(stock.currency).trim()
            ? String(stock.currency).trim().toUpperCase() : null,
          last_synced_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }, { onConflict: 'sage_code,warehouse_id' });
        if (error) throw new Error(error.message);
        await publishVerifiedPdStock(stock, itemCode, warehouse);
        synced += 1;
        syncedCodes.add(itemCode);
      } catch (error) {
        failures.push(`${itemCode}/${warehouse.code}: ${error.message}`);
      }
    }
  }

  return { materialCount: materials.length, warehouseCount: warehouses.length, synced, syncedCodes: [...syncedCodes], failures, fullSyncBatch: !itemCodes?.length && !fullSync, fullSync };
}

async function syncFinishedGoodsStock(itemCodes, warehouseCodes) {
  if (!SDK_API_KEY) throw new Error('Missing SAGE_SDK_API_KEY or HYPER_SAGE_API_KEY for Sage stock sync');
  if (!itemCodes?.length) return { formulationCount: 0, synced: 0, failures: [] };

  const { data: formulations, error: formulationError } = await supabase
    .from('formulations')
    .select('id, sage_code')
    .in('sage_code', itemCodes);
  if (formulationError) throw new Error(`Could not load MES finished goods: ${formulationError.message}`);

  const { data: unitSettings, error: unitSettingsError } = await supabase
    .from('sage_product_integration_settings')
    .select('sage_code, kg_per_sage_unit')
    .in('sage_code', itemCodes);
  if (unitSettingsError) throw new Error(`Could not load Sage finished-good unit settings: ${unitSettingsError.message}`);
  const kgPerUnitByCode = new Map((unitSettings || []).map((setting) => [
    String(setting.sage_code || '').trim().toUpperCase(),
    Number(setting.kg_per_sage_unit || 1),
  ]));

  const requestedCodes = (warehouseCodes || []).map((code) => String(code).trim().toUpperCase()).filter(Boolean);
  let warehouses = requestedCodes.length
    ? FINISHED_GOODS_WAREHOUSES.filter((warehouse) => requestedCodes.includes(warehouse.code))
    : FINISHED_GOODS_WAREHOUSES;
  const missingCodes = requestedCodes.filter((code) => !warehouses.some((warehouse) => warehouse.code === code));
  if (missingCodes.length) {
    const { data: configuredWarehouses, error: warehouseError } = await supabase
      .from('warehouses')
      .select('sage_warehouse_code, sage_warehouse_id')
      .in('sage_warehouse_code', missingCodes)
      .eq('type', 'finished_goods')
      .eq('is_active', true);
    if (warehouseError) throw new Error(`Could not load configured Sage branch warehouses: ${warehouseError.message}`);
    const { data: configuredBranches, error: branchError } = await supabase
      .from('branches')
      .select('sage_warehouse_code, sage_warehouse_id')
      .in('sage_warehouse_code', missingCodes)
      .eq('is_active', true);
    if (branchError) throw new Error(`Could not load configured Sage branch warehouses: ${branchError.message}`);
    warehouses = warehouses.concat((configuredWarehouses || []).concat(configuredBranches || [])
      .filter((warehouse) => warehouse.sage_warehouse_code && Number.isInteger(Number(warehouse.sage_warehouse_id)))
      .map((warehouse) => ({ code: String(warehouse.sage_warehouse_code).trim().toUpperCase(), id: Number(warehouse.sage_warehouse_id) })));
  }
  let synced = 0;
  const syncedCodes = new Set();
  const failures = [];
  for (const formulation of formulations || []) {
    const itemCode = (formulation.sage_code || '').trim().toUpperCase();
    if (!itemCode) continue;
    const kgPerSageUnit = kgPerUnitByCode.get(itemCode) || 1;
    for (const warehouse of warehouses) {
      try {
        const stock = await getJson(`${SDK_BASE_URL}/api/v1/stock?itemCode=${encodeURIComponent(itemCode)}&warehouse=${warehouse.code}`);
        const now = new Date().toISOString();
        const hasAvgCost = stock.averageUnitCost != null && Number.isFinite(Number(stock.averageUnitCost)) && Number(stock.averageUnitCost) >= 0;
        const { error } = await supabase.from('sage_stock_balances').upsert({
          raw_material_id: null,
          formulation_id: formulation.id,
          macropack_bom_id: null,
          sage_code: itemCode,
          warehouse_id: warehouse.id,
          // Sage reports the stocked finished-good unit; MES records operational kg.
          quantity: Number(stock.quantity || 0) * kgPerSageUnit,
          average_unit_cost: hasAvgCost ? Number(stock.averageUnitCost) / kgPerSageUnit : null,
          cost_synced_at: hasAvgCost ? (stock.readAtUtc || now) : null,
          cost_currency: hasAvgCost && stock.currency && String(stock.currency).trim()
            ? String(stock.currency).trim().toUpperCase() : null,
          last_synced_at: now,
          updated_at: now,
        }, { onConflict: 'sage_code,warehouse_id' });
        if (error) throw new Error(error.message);
        synced += 1;
        syncedCodes.add(itemCode);
      } catch (error) {
        failures.push(`${itemCode}/${warehouse.code}: ${error.message}`);
      }
    }
  }

  return { formulationCount: (formulations || []).length, synced, failures };
}

module.exports = { syncSageStock, syncFinishedGoodsStock };
