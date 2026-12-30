// goodsIssueAuto.js - Posts approved production-order material issues through the Sage SDK API.

const { supabase, DRY_RUN } = require('./lib/db');
const { addPackaging, reconcileIssues } = require('./lib/manufacturingReconciliation');
const { getSageProductUnitSettings, toSageUnits } = require('./lib/sageProductUnits');
const { requestJson } = require('./lib/manufacturingSdk');
const { manufacturingEndpoint, isNativeManufacturingBatch } = require('./lib/manufacturingEndpoint');

const VALID_PACK_SIZES = new Set([5, 10, 15, 20, 25, 40, 50]);

function inferPackagingSizeKg(code, description) {
  const desc = String(description || '').trim().toUpperCase();
  const dm = desc.match(/(?:^|[^0-9])0*(50|40|25|20|15|10|5)\s*KG\b/);
  if (dm && VALID_PACK_SIZES.has(Number(dm[1]))) return Number(dm[1]);
  const c = String(code || '').trim().toUpperCase();
  const cm = c.match(/[A-Z\-]0*(50|40|25|20|15|10|5)(?:KG)?$/);
  if (cm && VALID_PACK_SIZES.has(Number(cm[1]))) return Number(cm[1]);
  return null;
}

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
    .select('id, batch_number, status, planned_qty, planned_bags, actual_bags, unit_size, planned_start, sage_mfp_external_reference, sage_mfp_description, formulations(id, name, sage_code)')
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

  // Hard pre-write pack-size & packaging integrity guard (blocks BEFORE any Sage WIP draw)
  const fgCode = String(order.formulations?.sage_code || '').trim().toUpperCase();
  if (fgCode && Number(order.planned_qty) > 0) {
    const { kgPerSageUnit } = await getSageProductUnitSettings(supabase, order.formulations?.id, fgCode);
    const orderUnitSize = Number(order.unit_size || 0);
    if (kgPerSageUnit > 1 && orderUnitSize > 0 && Math.abs(kgPerSageUnit - orderUnitSize) > 0.001) {
      throw new Error(`Blocked before Sage WIP draw: ${fgCode} is a ${kgPerSageUnit}kg SKU, but order unit_size is ${orderUnitSize}kg.`);
    }
    const expectedSageUnits = toSageUnits(order.planned_qty, kgPerSageUnit, fgCode);
    const recordedBags = Number(order.actual_bags || order.planned_bags || 0);
    if (kgPerSageUnit > 1 && recordedBags > 0 && Math.abs(expectedSageUnits - recordedBags) > 0.01) {
      throw new Error(`Blocked before Sage WIP draw: ${fgCode} (${kgPerSageUnit}kg/bag) requires ${expectedSageUnits} bags for ${order.planned_qty}kg, not ${recordedBags} bags.`);
    }
    if (kgPerSageUnit > 1 && Array.isArray(packaging)) {
      for (const pkg of packaging) {
        const pkgKg = inferPackagingSizeKg(pkg.item_code, pkg.description);
        if (pkgKg && Math.abs(pkgKg - kgPerSageUnit) > 0.001) {
          throw new Error(`Blocked before Sage WIP draw: Packaging ${pkg.item_code} (${pkgKg}kg) does not match ${fgCode} (${kgPerSageUnit}kg).`);
        }
      }
    }
  }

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
