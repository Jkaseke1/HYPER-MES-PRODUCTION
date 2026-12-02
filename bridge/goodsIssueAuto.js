// goodsIssueAuto.js - Posts approved production-order material issues through the Sage SDK API.

const { supabase, DRY_RUN } = require('./lib/db');
const { addPackaging, reconcileIssues } = require('./lib/manufacturingReconciliation');
const { requestJson } = require('./lib/manufacturingSdk');
const { manufacturingEndpoint, isNativeManufacturingBatch } = require('./lib/manufacturingEndpoint');

const DEFAULT_SDK_BASE_URL = 'http://127.0.0.1:5088';
const SDK_API_KEY = process.env.SAGE_SDK_API_KEY || process.env.HYPER_SAGE_API_KEY;
const PRODUCTION_WAREHOUSE = (process.env.SAGE_PRODUCTION_WAREHOUSE_CODE || 'PD').trim().toUpperCase();

function localDateValue() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

async function handleGoodsIssue(syncEvent) {
  console.log('\n  -> Material Issue to Production (SDK)');
  if (!SDK_API_KEY) throw new Error('Missing SAGE_SDK_API_KEY or HYPER_SAGE_API_KEY for protected Sage SDK API');
  if (syncEvent.reference_type && syncEvent.reference_type !== 'production_orders') {
    throw new Error(`Material issue event must reference production_orders, received ${syncEvent.reference_type}`);
  }

  const orderId = syncEvent.reference_id;
  const { data: order, error: orderError } = await supabase
    .from('production_orders')
    .select('id, batch_number, status, planned_qty, planned_start, sage_mfp_external_reference, sage_mfp_description, formulations(id, name, sage_code)')
    .eq('id', orderId)
    .single();
  if (orderError || !order) throw new Error(`Production order not found: ${orderId} - ${orderError?.message || 'no row returned'}`);
  const SDK_BASE_URL = manufacturingEndpoint(order.batch_number);
  if (!['materials_issued', 'in_progress', 'completed'].includes(order.status)) {
    throw new Error(`Production order ${order.batch_number || order.id} is not ready for Sage issue; current status is ${order.status}`);
  }

  const { data: materials, error: materialsError } = await supabase
    .from('production_order_materials')
    .select('id, actual_qty, issued, raw_material_id, raw_materials(id, name, code, sage_code)')
    .eq('production_order_id', orderId)
    .eq('issued', true);
  if (materialsError) throw new Error(`Issued materials query failed: ${materialsError.message}`);
  if (!materials || materials.length === 0) throw new Error(`No issued materials found for production order ${order.batch_number || order.id}`);

  const materialLines = materials.map((material) => {
    const rawMaterial = Array.isArray(material.raw_materials) ? material.raw_materials[0] : material.raw_materials;
    const itemCode = (rawMaterial?.sage_code || rawMaterial?.code || '').trim();
    const quantity = Number(material.actual_qty || 0);
    if (!itemCode) throw new Error(`No Sage item code for ${rawMaterial?.name || material.raw_material_id}`);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`Invalid issued quantity for ${itemCode}: ${material.actual_qty}`);
    return {
      itemCode,
      description: `Issue to ${order.batch_number || order.id}: ${rawMaterial?.name || itemCode}`.substring(0, 255),
      quantity,
    };
  });

  const { data: packaging, error: packagingError } = await supabase
    .from('production_order_packaging')
    .select('item_code, description, planned_qty')
    .eq('production_order_id', orderId);
  if (packagingError) throw new Error(`Could not load order packaging: ${packagingError.message}`);
  const lines = addPackaging(materialLines, packaging);

  if (syncEvent.details?.pdWarehouseIssue === true) {
    if (process.env.SAGE_PD_WAREHOUSE_ISSUE_ENABLED !== 'true' || DRY_RUN
        || PRODUCTION_WAREHOUSE !== 'PD' || !isNativeManufacturingBatch(order.batch_number)) {
      throw new Error('PD warehouse issue requires the scoped native Sage UAT worker.');
    }
    const { data: reservations, error } = await supabase.from('pd_warehouse_reservations')
      .select('sage_code, quantity, company_database, warehouse_id').eq('order_id', order.id);
    if (error) throw new Error('Could not verify PD reservations: ' + error.message);
    const demand = new Map();
    for (const { itemCode, quantity } of lines) {
      const code = itemCode.trim().toUpperCase();
      demand.set(code, (demand.get(code) || 0) + quantity);
    }
    const expectedDatabase = process.env.SAGE_EXPECTED_COMPANY_DATABASE || 'Hyperfeeds 2026 UAT';
    if (reservations?.length !== demand.size || reservations.some(row =>
      row.company_database !== expectedDatabase || row.warehouse_id !== 19
      || !demand.has(row.sage_code) || Math.abs(Number(row.quantity) - demand.get(row.sage_code)) > 1e-8
    )) throw new Error('Order materials and packaging differ from the verified PD reservations.');
  }

  const reference = `WO-${order.batch_number || String(order.id).slice(0, 16)}`.substring(0, 50);
  const body = {
    reference,
    reference2: `MES production order ${order.id}`.substring(0, 50),
    warehouse: PRODUCTION_WAREHOUSE,
    transactionCode: 'MFDR',
    issueDate: localDateValue(),
    lines,
    confirmPost: true,
  };

  console.log(`  Batch: ${order.batch_number || order.id}`);
  console.log(`  Lines: ${lines.length}, warehouse ${PRODUCTION_WAREHOUSE}, reference ${reference}`);

  if (isNativeManufacturingBatch?.(order.batch_number)) {
    return require('./lib/nativeManufacturing').issueNative(order, lines, SDK_BASE_URL, body);
  }

  if (DRY_RUN) {
    console.log(`[DRY RUN] Would POST ${SDK_BASE_URL}/api/v1/material-issues/post`);
    return {
      dryRun: true,
      message: `DRY RUN: ${reference} would issue ${lines.length} material line(s) through Sage SDK`,
      details: { sdkMaterialIssue: { ...body, confirmPost: false } },
    };
  }

  const inventoryRoute = `/api/v1/manufacturing-processes/inventory?reference=${encodeURIComponent(reference)}&reference2=${encodeURIComponent(body.reference2)}`;
  const before = await requestJson(SDK_BASE_URL + inventoryRoute);
  let result;
  let postedComponents;
  if (before.lines.length) {
    postedComponents = reconcileIssues(lines, before.lines, PRODUCTION_WAREHOUSE);
    result = { status: 'already-posted', sagePosting: 'completed', message: 'Existing complete issue reconciled; no stock reposted.' };
  } else {
    result = await requestJson(`${SDK_BASE_URL}/api/v1/material-issues/post`, body);
    const posted = await requestJson(SDK_BASE_URL + inventoryRoute);
    postedComponents = reconcileIssues(lines, posted.lines, PRODUCTION_WAREHOUSE);
  }
  console.log(`  Sage SDK response: ${result.status || 'ok'} - ${result.message || 'posted'}`);
  return {
    message: `Posted ${lines.length} material issue line(s) to Sage from production order ${order.batch_number || order.id}`,
    sage_response: result,
    details: {
      sdkMaterialIssue: body,
      postedComponents,
      sageStatus: result.status || 'posted',
      sageMessage: result.message || null,
    },
  };
}

module.exports = { handleGoodsIssue };
