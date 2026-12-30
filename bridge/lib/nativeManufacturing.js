const { supabase, DRY_RUN } = require('./db');
const { requestJson } = require('./manufacturingSdk');
const { getSageProductUnitSettings, toSageUnits } = require('./sageProductUnits');
const { formatFinishedGoodDescription } = require('./finishedGoodDescription');
const { reconcilePackagingDeclaration } = require('./manufacturingReconciliation');
const { ALLOWED_UAT_DATABASES, PRODUCTION_DATABASE, isProductionNativeAllowed } = require('./manufacturingEndpoint');

function isProductionMode() {
  try {
    const hostname = new URL(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL).hostname;
    return isProductionNativeAllowed(hostname);
  } catch {
    return false;
  }
}

const MFP010438_ORDER_ID = 'e68a7f44-52b5-4bd7-9e0d-e30bfe59adf4';
const MFP010440_ORDER_ID = '844df5c9-362b-49af-8876-eab663d1358d';
const MFP010442_ORDER_ID = '8331fa46-8033-4155-8cec-12b296e3bd4d';
const MFP010446_ORDER_ID = '59eea569-34c1-4582-9a17-b2801fefdea8';

function buildUniqueExternalReference(rawExternalRef, batchNumber) {
  const batch = String(batchNumber || '').trim();
  const ext = String(rawExternalRef || '').trim();
  if (!ext) return batch.slice(0, 50);
  if (!batch) return ext.slice(0, 50);
  if (ext.toUpperCase().includes(batch.toUpperCase())) return ext.slice(0, 50);
  const suffix = ` / ${batch}`;
  const maxPrefixLen = Math.max(0, 50 - suffix.length);
  return `${ext.slice(0, maxPrefixLen).trim()}${suffix}`.slice(0, 50);
}

function nativeBody(order, expected, units, itemCode, kgPerSageUnit = null) {
  const dedicatedTest = itemCode === 'UATBSG50' && units === 20;
  const scopedBsg50 = itemCode === 'BSG50' && units === 20
    && order?.id === MFP010438_ORDER_ID && order?.batch_number === 'MFP010438'
    && process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID === MFP010438_ORDER_ID;
  const scopedMfp010440 = itemCode === 'BSG50' && units === 30
    && Number(order?.planned_qty) === 1500
    && order?.id === MFP010440_ORDER_ID && order?.batch_number === 'MFP010440'
    && process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID === MFP010440_ORDER_ID;
  const scopedMfp010442 = itemCode === 'BSG50' && units === 35
    && Number(order?.planned_qty) === 1750
    && order?.id === MFP010442_ORDER_ID && order?.batch_number === 'MFP010442'
    && process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID === MFP010442_ORDER_ID;
  const scopedMfp010446 = itemCode === 'BSG50' && units === 20
    && Number(order?.planned_qty) === 1000
    && order?.id === MFP010446_ORDER_ID && order?.batch_number === 'MFP010446'
    && process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID === MFP010446_ORDER_ID;
  const scopedMfp010447 = itemCode === 'UATBSG50-446' && units === 20
    && Number(order?.planned_qty) === 1000
    && Boolean(order?.id) && order?.batch_number === 'MFP010447'
    && process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID === order.id;
  const lockedUatBatches = new Set(['MFP010438', 'MFP010440', 'MFP010442', 'MFP010446', 'MFP010447']);
  const explicitUatBatches = (process.env.SAGE_NATIVE_MANUFACTURING_BATCHES || '').split(',').map(s => s.trim()).filter(Boolean);
  const scopedExplicitUat = Boolean(itemCode) && units > 0 && Boolean(order?.id) && Boolean(order?.batch_number)
    && !lockedUatBatches.has(order.batch_number)
    && process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID === order.id
    && explicitUatBatches.includes(order.batch_number);
  const productionAuthorized = isProductionMode() && Boolean(itemCode) && units > 0 && Boolean(order?.id) && Boolean(order?.batch_number);
  if (!dedicatedTest && !scopedBsg50 && !scopedMfp010440 && !scopedMfp010442 && !scopedMfp010446 && !scopedMfp010447 && !scopedExplicitUat && !productionAuthorized) {
    throw new Error('Native UAT manufacturing requires the dedicated test item or an exact authorized BSG50/MFP010447 order.');
  }
  const rawMfgDate = order?.planned_start ? String(order.planned_start).slice(0, 10) : '';
  const harareParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Harare',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const p = Object.fromEntries(harareParts.map((part) => [part.type, part.value]));
  const datePart = /^\d{4}-\d{2}-\d{2}$/.test(rawMfgDate) ? rawMfgDate : `${p.year}-${p.month}-${p.day}`;
  const transactionDate = `${datePart}T${p.hour}:${p.minute}:${p.second}`;
  return {
    processReference: order.batch_number,
    externalReference: buildUniqueExternalReference(order.sage_mfp_external_reference, order.batch_number),
    description: formatFinishedGoodDescription(order.sage_mfp_description || order.formulations?.name || itemCode, itemCode, kgPerSageUnit, 50),
    finishedGoodCode: itemCode, quantity: units, warehouseId: 19,
    transactionDate,
    inventoryReference: 'WO-' + order.batch_number,
    inventoryReference2: ('MES production order ' + order.id).substring(0, 50),
    components: expected.map(c => ({ sageCode: c.itemCode, quantity: c.quantity, warehouseId: 19, description: c.description || c.itemCode, unitCost: 0 })),
    confirmPost: true,
  };
}

function hasExplicitWarehouse(receipt, expectedWarehouse) {
  const raw = receipt?.document?.warehouse;
  if (raw === null || raw === undefined) return false;
  const text = String(raw).trim();
  if (!text || !/^\d+$/.test(text)) return false;
  return Number(text) === expectedWarehouse;
}

async function nativeRequest(endpoint, phase, body, { recoverOnly = false } = {}) {
  if (DRY_RUN) return { status: 'dry-run', message: 'Native UAT dry run; no Sage posting.', body };
  const expectedDatabase = process.env.SAGE_EXPECTED_COMPANY_DATABASE || 'Hyperfeeds 2026 UAT';
  const expectedEnv = isProductionMode() ? 'Production' : 'UAT';
  if (expectedEnv === 'UAT' && !ALLOWED_UAT_DATABASES.has(expectedDatabase)) {
    throw new Error('Native UAT manufacturing is restricted to verified UAT databases.');
  }
  if (expectedEnv === 'Production' && expectedDatabase !== PRODUCTION_DATABASE) {
    throw new Error('Native Production manufacturing is restricted to ' + PRODUCTION_DATABASE + '.');
  }
  const route = endpoint + '/api/v1/manufacturing-processes/native/' + phase;
  const validation = await requestJson(route + '/validate', { ...body, confirmPost: false });
  if (!['validated', 'validated-rolled-back', 'already-posted'].includes(validation.status)) throw new Error('Native UAT validation did not pass.');
  if (validation.environment !== expectedEnv || validation.companyDatabase !== expectedDatabase
      || validation.processReference !== body.processReference
      || (phase === 'complete' && (validation.stage !== 'completed'
        || (validation.quantity !== undefined && Number(validation.quantity) !== body.quantity)
        || (validation.document?.item && validation.document.item !== body.finishedGoodCode)
        || (body.processReference === 'MFP010447'
          ? !hasExplicitWarehouse(validation, 19)
          : (validation.document?.warehouse !== undefined && !hasExplicitWarehouse(validation, body.warehouseId)))
        || (validation.finishedGoodCode && validation.finishedGoodCode !== body.finishedGoodCode)))
      || (phase === 'issue' && !['reserved', 'completed'].includes(validation.stage))) {
    throw new Error('Native UAT validation identity or stage was not verified. No post was sent.');
  }
  if (recoverOnly && validation.status !== 'already-posted') {
    throw new Error('Recovery requires an already-posted Sage receipt; no repost was sent.');
  }
  const result = validation.status === 'already-posted'
    ? validation
    : await requestJson(route + '/post', body);
  if (result.environment !== expectedEnv || result.companyDatabase !== expectedDatabase
      || !['posted', 'already-posted'].includes(result.status) || result.processReference !== body.processReference
      || (phase === 'complete' && (result.stage !== 'completed'
        || (result.quantity !== undefined && Number(result.quantity) !== body.quantity)
        || (result.document?.item && result.document.item !== body.finishedGoodCode)
        || (body.processReference === 'MFP010447'
          ? !hasExplicitWarehouse(result, 19)
          : (result.document?.warehouse !== undefined && !hasExplicitWarehouse(result, body.warehouseId)))
        || (result.finishedGoodCode && result.finishedGoodCode !== body.finishedGoodCode)))
      || (phase === 'issue' && !['reserved', 'completed'].includes(result.stage))) {
    throw new Error('Native UAT posting response was not verified. Reconcile before retry.');
  }
  return result;
}

async function issueNative(order, expected, endpoint, sdkIssue) {
  const code = String(order.formulations?.sage_code || '').trim().toUpperCase();
  const { kgPerSageUnit } = await getSageProductUnitSettings(supabase, order.formulations?.id, code);
  const body = nativeBody(order, expected, toSageUnits(order.planned_qty, kgPerSageUnit, code), code, kgPerSageUnit);
  const result = await nativeRequest(endpoint, 'issue', body);
  return { message: result.message || 'Native manufacturing WIP draw posted.', sage_response: result,
    details: { sdkMaterialIssue: sdkIssue, nativeManufacturing: true, postedComponents: result.components || [], sageStatus: result.status } };
}

async function completeNative(order, expected, packaging, endpoint, quantityKg, units, code, options = {}) {
  const scopedMfp010438 = order?.id === MFP010438_ORDER_ID && order?.batch_number === 'MFP010438'
    && Number(order.actual_qty) === 1000 && Number(order.actual_bags) === 20
    && Number(order.rejected_qty || 0) === 0 && quantityKg === 1000 && units === 20;
  const scopedMfp010440 = order?.id === MFP010440_ORDER_ID && order?.batch_number === 'MFP010440'
    && Number(order.planned_qty) === 1500 && Number(order.actual_qty) === 1500
    && Number(order.actual_bags) === 30 && Number(order.rejected_qty || 0) === 0
    && quantityKg === 1500 && units === 30
    && process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID === MFP010440_ORDER_ID;
  const scopedMfp010442 = order?.id === MFP010442_ORDER_ID && order?.batch_number === 'MFP010442'
    && Number(order.planned_qty) === 1750 && Number(order.actual_qty) === 1750
    && Number(order.actual_bags) === 35 && Number(order.rejected_qty || 0) === 0
    && quantityKg === 1750 && units === 35
    && process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID === MFP010442_ORDER_ID;
  const scopedMfp010446 = order?.id === MFP010446_ORDER_ID && order?.batch_number === 'MFP010446'
    && Number(order.planned_qty) === 1000 && Number(order.actual_qty) === 1000
    && Number(order.actual_bags) === 20 && Number(order.rejected_qty || 0) === 0
    && quantityKg === 1000 && units === 20
    && process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID === MFP010446_ORDER_ID;
  const scopedMfp010447 = Boolean(order?.id) && order?.batch_number === 'MFP010447'
    && Number(order.planned_qty) === 1000 && Number(order.actual_qty) === 1000
    && Number(order.actual_bags) === 20 && Number(order.rejected_qty || 0) === 0
    && quantityKg === 1000 && units === 20
    && process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID === order.id;
  const lockedUatBatches = new Set(['MFP010438', 'MFP010440', 'MFP010442', 'MFP010446', 'MFP010447']);
  const explicitUatBatches = (process.env.SAGE_NATIVE_MANUFACTURING_BATCHES || '').split(',').map(s => s.trim()).filter(Boolean);
  const scopedExplicitUat = Boolean(order?.id) && Boolean(order?.batch_number)
    && !lockedUatBatches.has(order.batch_number)
    && process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID === order.id
    && explicitUatBatches.includes(order.batch_number);
  if (code === 'BSG50' && !scopedMfp010438 && !scopedMfp010440 && !scopedMfp010442 && !scopedMfp010446 && !scopedExplicitUat && !isProductionMode()) {
    throw new Error('Completion requires the exact authorized native UAT BSG50 output.');
  }
  if (code === 'UATBSG50-446' && !scopedMfp010447) {
    throw new Error('Completion requires the exact authorized native UAT MFP010447 output.');
  }
  const { data: declarations, error } = await supabase.from('batch_packaging_used')
    .select('bags_used, packaging_skus(sage_stock_code)').eq('production_order_id', order.id);
  if (error) throw new Error('Native completion packaging unavailable: ' + error.message);
  reconcilePackagingDeclaration(packaging, declarations);
  const kgPerSageUnit = quantityKg / units;
  if (kgPerSageUnit >= 5 && Number(order.actual_bags) > 0 && Math.abs(units - Number(order.actual_bags)) > 1e-6) {
    throw new Error(`${code} Sage unit count (${units}) does not match actual_bags (${order.actual_bags}).`);
  }
  const body = nativeBody(order, expected, units, code, kgPerSageUnit);
  const result = await nativeRequest(endpoint, 'complete', body, options);
  return { message: 'Native Sage manufacturing reconciled: ' + quantityKg + 'kg / ' + units + ' units of ' + code,
    sage_response: result, details: { nativeManufacturing: true, manufacturingProcess: result,
      sdkFinishedGoodsReceipt: { itemCode: code, quantity: units, warehouse: 'PD' },
      actualComponentCost: result.componentValue, quantityKg, kgPerSageUnit } };
}
module.exports = { nativeBody, nativeRequest, issueNative, completeNative };
