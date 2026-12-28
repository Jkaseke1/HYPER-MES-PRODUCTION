// Completion documents use actual posted Sage costs and warehouses.
const { supabase, DRY_RUN } = require('./lib/db');
const { getSageProductUnitSettings, toSageUnits } = require('./lib/sageProductUnits');
const { formatFinishedGoodDescription } = require('./lib/finishedGoodDescription');
const { addPackaging, reconcileIssues, calculateManufacturingCost, reconcileReceipt, reconcilePackagingDeclaration } = require('./lib/manufacturingReconciliation');
const { requestJson } = require('./lib/manufacturingSdk');
const { manufacturingEndpoint, isNativeManufacturingBatch } = require('./lib/manufacturingEndpoint');
const PRODUCTION_WAREHOUSE = (process.env.SAGE_PRODUCTION_WAREHOUSE_CODE || 'PD').trim().toUpperCase();
const FINISHED_GOODS_WAREHOUSE = (process.env.SAGE_FINISHED_GOODS_WAREHOUSE_CODE || 'PD').trim().toUpperCase();

async function handleBatchComplete(syncEvent, options = {}) {
  const { data: order, error } = await supabase.from('production_orders')
    .select('id, batch_number, status, planned_qty, actual_qty, actual_bags, rejected_qty, planned_start, sage_mfp_reference, sage_mfp_external_reference, sage_mfp_description, sage_mfp_posting_status, formulations(id, name, sage_code)')
    .eq('id', syncEvent.reference_id).single();
  if (error || !order) throw new Error('Production order unavailable: ' + (error?.message || syncEvent.reference_id));
  const SDK_BASE_URL = manufacturingEndpoint(order.batch_number);
  if (!['in_progress', 'completed'].includes(order.status)) throw new Error('Production order is not ready for completion.');
  const itemCode = String(order.formulations?.sage_code || '').trim().toUpperCase();
  const quantityKg = Number(order.actual_qty) - Number(order.rejected_qty || 0);
  if (!itemCode || !Number.isFinite(quantityKg) || quantityKg <= 0) {
    throw new Error('Finished-good code and positive output are required.');
  }
  const { kgPerSageUnit, postingCostMode } = await getSageProductUnitSettings(supabase, order.formulations.id, itemCode);
  const sageUnits = toSageUnits(quantityKg, kgPerSageUnit, itemCode);
  const { data: materials, error: materialsError } = await supabase.from('production_order_materials')
    .select('actual_qty, raw_materials(name, sage_code, code)').eq('production_order_id', order.id).eq('issued', true);
  if (materialsError || !materials?.length) throw new Error('Issued material snapshot is unavailable.');
  const { data: packaging, error: packagingError } = await supabase.from('production_order_packaging')
    .select('item_code, description, planned_qty').eq('production_order_id', order.id);
  if (packagingError) throw new Error('Order packaging unavailable: ' + packagingError.message);
  const expected = addPackaging(materials.map(material => {
    const raw = Array.isArray(material.raw_materials) ? material.raw_materials[0] : material.raw_materials;
    return { itemCode: String(raw?.sage_code || raw?.code || '').trim().toUpperCase(),
      quantity: Number(material.actual_qty), description: raw?.name };
  }), packaging);
  const reference = ('WO-' + order.batch_number).substring(0, 50);
  const reference2 = ('MES production order ' + order.id).substring(0, 50);
  if (isNativeManufacturingBatch?.(order.batch_number)) {
    return require('./lib/nativeManufacturing').completeNative(order, expected, packaging, SDK_BASE_URL, quantityKg, sageUnits, itemCode, options);
  }
  if (options.recoverOnly) {
    throw new Error('Recovery is restricted to explicitly scoped native manufacturing batches; legacy completion path is blocked.');
  }
  const inventoryUrl = SDK_BASE_URL + '/api/v1/manufacturing-processes/inventory?reference=' + encodeURIComponent(reference) + '&reference2=' + encodeURIComponent(reference2);
  let ledger = await requestJson(inventoryUrl);
  const components = reconcileIssues(expected, ledger.lines, PRODUCTION_WAREHOUSE);
  const actualCost = calculateManufacturingCost(components, sageUnits);
  const { data: declaredPackaging, error: declarationError } = await supabase.from('batch_packaging_used')
    .select('bags_used, packaging_skus(sage_stock_code)').eq('production_order_id', order.id);
  if (declarationError) throw new Error('Could not verify actual completion packaging: ' + declarationError.message);
  reconcilePackagingDeclaration(packaging, declaredPackaging);
  const fullProductName = formatFinishedGoodDescription(
    order.sage_mfp_description || order.formulations?.name || itemCode,
    itemCode,
    kgPerSageUnit,
    50
  );
  const body = { reference, reference2, itemCode, description: fullProductName,
    warehouse: FINISHED_GOODS_WAREHOUSE, transactionCode: 'MFMF', quantity: sageUnits,
    unitCost: actualCost.unitCost,
    receiptDate: new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Harare' }), confirmPost: true };
  if (DRY_RUN) return { dryRun: true, message: 'DRY RUN: issues reconciled, no receipt posted.',
    details: { sdkFinishedGoodsReceipt: { ...body, confirmPost: false }, components, actualComponentCost: actualCost.totalCost, postingCostMode } };

  // Reconcile committed inventory on retries, including after an API restart.
  const receiptExists = ledger.lines.some(line => Number(line.quantity) !== 0 && Number(line.debit) > 0);
  let result;
  if (receiptExists) {
    reconcileReceipt(itemCode, sageUnits, FINISHED_GOODS_WAREHOUSE, ledger.lines, actualCost.totalCost);
    result = { status: 'already-posted', sagePosting: 'completed', message: 'Existing receipt reconciled; no stock reposted.' };
  } else {
    const receiptCheck = await requestJson(SDK_BASE_URL + '/api/v1/finished-goods-receipts/validate', { ...body, confirmPost: false });
    if (receiptCheck.status !== 'validated') throw new Error('Finished-goods validation did not pass; no receipt was posted.');
    // Check the manufacturing BOM before committing the finished-goods stock receipt.
    const processBody = {
      processReference: (order.sage_mfp_reference || order.batch_number).substring(0, 50),
      externalReference: (order.sage_mfp_external_reference || 'MES-PO-' + order.id).substring(0, 50),
      finishedGoodCode: itemCode, quantity: sageUnits, warehouseId: components[0].warehouseId,
      unitCost: body.unitCost, transactionDate: body.receiptDate,
      inventoryReference: reference, inventoryReference2: reference2, components, confirmPost: false,
    };
    let processCheck;
    try {
      processCheck = await requestJson(SDK_BASE_URL + '/api/v1/manufacturing-processes/validate', processBody);
    } catch (validationError) {
      const missingBom = validationError.statusCode === 400
        && String(validationError.response?.message || '').startsWith('No Sage BOM exists for finished good ');
      if (process.env.SAGE_MANUFACTURING_BOM_SETUP_ENABLED !== 'true' || !missingBom) throw validationError;
      const setup = await requestJson(SDK_BASE_URL + '/api/v1/manufacturing-processes/bom/post', { ...processBody, confirmPost: true });
      if (!['created', 'already-exists'].includes(setup.status)) throw new Error('BOM setup did not pass; no receipt was posted.');
      processCheck = await requestJson(SDK_BASE_URL + '/api/v1/manufacturing-processes/validate', processBody);
    }
    if (processCheck.status !== 'validated') throw new Error('Manufacturing BOM validation did not pass; no receipt was posted.');
    result = await requestJson(SDK_BASE_URL + '/api/v1/finished-goods-receipts/post', body);
    ledger = await requestJson(inventoryUrl);
  }
  let manufacturingProcessResult;
  try {
    const receipt = reconcileReceipt(itemCode, sageUnits, FINISHED_GOODS_WAREHOUSE, ledger.lines, actualCost.totalCost);
    const postedReceipt = ledger.lines.find(line => Number(line.quantity) > 0 && Number(line.debit) > 0);
    const processBody = { processReference: (order.sage_mfp_reference || order.batch_number).substring(0, 50),
      externalReference: (order.sage_mfp_external_reference || 'MES-PO-' + order.id).substring(0, 50),
      finishedGoodCode: itemCode, quantity: sageUnits, warehouseId: receipt.warehouseId,
      unitCost: receipt.unitCost, transactionDate: postedReceipt.transactionDate,
      description: fullProductName,
      inventoryReference: reference, inventoryReference2: reference2, components, confirmPost: true };
    manufacturingProcessResult = await requestJson(SDK_BASE_URL + '/api/v1/manufacturing-processes/post', processBody);
    // The legacy endpoint's existing-document lookup does not verify document contents.
    if (manufacturingProcessResult.status !== 'posted'
        || String(manufacturingProcessResult.processReference || '').trim() !== processBody.processReference) {
      throw new Error('Sage did not confirm the manufacturing document. Reconcile before retry.');
    }
    const { error: saveError } = await supabase.from('production_orders').update({
      sage_mfp_reference: manufacturingProcessResult.processReference,
      sage_mfp_posting_status: 'posted', sage_mfp_posting_message: manufacturingProcessResult.message,
      sage_mfp_posted_at: new Date().toISOString(),
    }).eq('id', order.id);
    if (saveError) throw new Error('Receipt posted but manufacturing reference could not be saved: ' + saveError.message);
  } catch (documentError) {
    let warningError;
    try {
      ({ error: warningError } = await supabase.from('production_orders').update({
        sage_mfp_posting_status: 'warning', sage_mfp_posting_message: documentError.message,
      }).eq('id', order.id));
    } catch (error) {
      warningError = error;
    }
    const warningFailure = warningError ? ' MES could not retain the warning: ' + warningError.message : '';
    const error = new Error('Sage receipt may exist, but the manufacturing document requires reconciliation: '
      + documentError.message + '.' + warningFailure);
    error.postingOutcomeUnknown = true;
    error.cause = documentError;
    throw error;
  }
  const completionMessage = 'Sage receipt reconciled: ' + quantityKg + 'kg / ' + sageUnits + ' units of ' + itemCode + '; document ' + manufacturingProcessResult.status;
  return { message: completionMessage,
    sage_response: result, details: { sdkFinishedGoodsReceipt: body, manufacturingProcess: manufacturingProcessResult,
      quantityKg, kgPerSageUnit, postingCostMode, actualComponentCost: actualCost.totalCost, postedComponents: components } };
}

module.exports = { handleBatchComplete };
