// Dispatch-to-branch & reverse branch-transfer Sage handlers.
// Posts only Finance-approved transfers through the Evolution SDK; never writes Sage SQL tables directly.

const http = require('http');
const https = require('https');
const { supabase, DRY_RUN } = require('./lib/db');
const { getSageProductUnitSettings, toSageUnits } = require('./lib/sageProductUnits');

const SDK_BASE_URL = (process.env.SAGE_SDK_API_BASE_URL || 'http://127.0.0.1:5088').replace(/\/+$/, '');
const SDK_API_KEY = process.env.SAGE_SDK_API_KEY || process.env.HYPER_SAGE_API_KEY;
const TRANSIT_WAREHOUSE_CODE = (process.env.SAGE_TRANSIT_WAREHOUSE_CODE || 'GIT').trim().toUpperCase();

function postJson(urlString, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString); const payload = JSON.stringify(body); const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request({ method: 'POST', hostname: url.hostname, port: url.port || (url.protocol === 'https:' ? 443 : 80), path: `${url.pathname}${url.search}`, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), 'X-Hyper-Api-Key': SDK_API_KEY } }, (response) => {
      let responseBody = ''; response.setEncoding('utf8'); response.on('data', (chunk) => { responseBody += chunk; });
      response.on('end', () => { let parsed = {}; try { parsed = responseBody ? JSON.parse(responseBody) : {}; } catch (_) { parsed = { message: responseBody }; }
        if (response.statusCode >= 200 && response.statusCode < 300) return resolve(parsed);
        const message = parsed?.exceptionMessage || parsed?.Message || parsed?.message || responseBody || `HTTP ${response.statusCode}`;
        const error = new Error(`Sage branch transfer API failed: ${message}`); error.statusCode = response.statusCode; error.response = parsed; reject(error); });
    });
    request.on('error', (error) => reject(new Error(`Sage branch transfer API connection failed: ${error.message}`))); request.write(payload); request.end();
  });
}

// Stage 1 IBT: Finance raises IBT from D-Note -> moves stock from DEB (17) to GIT (Goods In Transit, 14)
async function handleDispatchIbtToTransit(syncEvent) {
  console.log('\n  -> Dispatch IBT to Goods In Transit (DEB -> GIT) (SDK)');
  if (!SDK_API_KEY) throw new Error('Missing SAGE_SDK_API_KEY or HYPER_SAGE_API_KEY for protected Sage SDK API');
  const { data: dispatch, error } = await supabase.from('dispatch_orders')
    .select('id, dispatch_number, physical_dnote_number, dispatch_type, status, branch_id, extra_items, ibt_transit_status, ibt_transit_reference, branches(id, name, sage_warehouse_code, sage_warehouse_id), warehouses(code, name)')
    .eq('id', syncEvent.reference_id).single();
  if (error || !dispatch) throw new Error(`Dispatch not found: ${syncEvent.reference_id}`);
  if (dispatch.dispatch_type !== 'branch_transfer') throw new Error(`Dispatch ${dispatch.dispatch_number} is not a branch transfer.`);
  if (dispatch.ibt_transit_status === 'posted') {
    return { message: `IBT to ${TRANSIT_WAREHOUSE_CODE} already posted for ${dispatch.dispatch_number}.`, details: { alreadyPosted: true } };
  }
  if (dispatch.ibt_transit_status !== 'queued') {
    throw new Error(`Dispatch ${dispatch.dispatch_number} is not queued for IBT to ${TRANSIT_WAREHOUSE_CODE} (status: ${dispatch.ibt_transit_status}).`);
  }

  const sourceWarehouse = String(dispatch.warehouses?.code || 'DEB').trim().toUpperCase();
  const { data: items, error: itemsError } = await supabase.from('dispatch_items')
    .select('id, quantity, unit, formulations(id, name, sage_code)').eq('dispatch_order_id', dispatch.id);
  if (itemsError || !items?.length) throw new Error(`No items found for dispatch ${dispatch.dispatch_number}`);

  const ibtRef = (dispatch.ibt_transit_reference || `IBT-${dispatch.dispatch_number}`).substring(0, 50);
  const posted = [];
  for (const item of items) {
    const itemCode = String(item.formulations?.sage_code || '').trim().toUpperCase();
    const quantityKg = Number(item.quantity || 0);
    if (!itemCode) throw new Error('A dispatch line has no Sage item code.');
    if (!Number.isFinite(quantityKg) || quantityKg <= 0) throw new Error(`Invalid quantity for ${itemCode}: ${item.quantity}`);
    const { kgPerSageUnit } = await getSageProductUnitSettings(supabase, item.formulations?.id, itemCode);
    const sageUnits = toSageUnits(quantityKg, kgPerSageUnit, itemCode);
    const dnoteRef = dispatch.physical_dnote_number || dispatch.dispatch_number;
    const body = {
      itemCode,
      fromWarehouse: sourceWarehouse,
      toWarehouse: TRANSIT_WAREHOUSE_CODE,
      quantity: sageUnits,
      reference: ibtRef,
      reference2: `DN ${dnoteRef} | ${dispatch.dispatch_number} -> ${dispatch.branches?.name || ''}`.substring(0, 50),
      confirmPost: true,
    };
    console.log(`  ${itemCode}: ${quantityKg}kg (${sageUnits} Sage unit(s) x ${kgPerSageUnit}kg) ${sourceWarehouse} -> ${TRANSIT_WAREHOUSE_CODE}`);
    const res = DRY_RUN ? { dryRun: true } : await postJson(`${SDK_BASE_URL}/api/v1/warehouse-transfers/post`, body);
    posted.push({ itemCode, quantityKg, kgPerSageUnit, sageUnits, body, response: res });
  }

  // Also post Sage-tracked non-feed equipment/vet items (e.g. WF3, TF6, ASHO100, LH) in units; skip non-stock stationery/supplies
  const sageExtraItems = Array.isArray(dispatch.extra_items)
    ? dispatch.extra_items.filter((ex) => ex && ex.post_to_sage && ex.sage_code && Number(ex.quantity) > 0)
    : [];
  for (const ex of sageExtraItems) {
    const itemCode = String(ex.sage_code).trim().toUpperCase();
    const qtyUnits = Math.round(Number(ex.quantity));
    const dnoteRef = dispatch.physical_dnote_number || dispatch.dispatch_number;
    const body = {
      itemCode,
      fromWarehouse: sourceWarehouse,
      toWarehouse: TRANSIT_WAREHOUSE_CODE,
      quantity: qtyUnits,
      reference: ibtRef,
      reference2: `DN ${dnoteRef} | ${dispatch.dispatch_number} -> ${dispatch.branches?.name || ''}`.substring(0, 50),
      confirmPost: true,
    };
    console.log(`  [Non-Feed] ${itemCode}: ${qtyUnits} unit(s) ${sourceWarehouse} -> ${TRANSIT_WAREHOUSE_CODE}`);
    const res = DRY_RUN ? { dryRun: true } : await postJson(`${SDK_BASE_URL}/api/v1/warehouse-transfers/post`, body);
    posted.push({ itemCode, quantityKg: 0, kgPerSageUnit: 1, sageUnits: qtyUnits, body, response: res });
  }

  if (!DRY_RUN) {
    const { error: updateErr } = await supabase.from('dispatch_orders').update({
      ibt_transit_status: 'posted',
      ibt_transit_reference: ibtRef,
      ibt_transit_posted_at: new Date().toISOString(),
      ibt_transit_sage_response: { status: 'posted', items: posted.map(({ itemCode, sageUnits, response }) => ({ itemCode, sageUnits, response })) },
      status: dispatch.status === 'delivered' ? 'delivered' : 'in_transit',
      updated_at: new Date().toISOString(),
    }).eq('id', dispatch.id);
    if (updateErr) throw new Error(`Sage posted ${sourceWarehouse} -> ${TRANSIT_WAREHOUSE_CODE}, but MES update failed: ${updateErr.message}`);
  }

  return {
    message: `Posted IBT ${ibtRef}: ${posted.length} item(s) from ${sourceWarehouse} to ${TRANSIT_WAREHOUSE_CODE} (Goods In Transit).`,
    details: {
      sdkBranchDispatchTransfer: {
        dispatchNumber: dispatch.dispatch_number,
        sourceWarehouse,
        destinationWarehouse: TRANSIT_WAREHOUSE_CODE,
        items: posted,
      },
    },
  };
}

// Stage 2 IBT: Upon Branch Confirmation, Finance processes final IBT -> GIT (14) -> Branch Warehouse
// (Falls back to DEB -> Branch for legacy dispatches that did not go through GIT)
async function handleDispatch(syncEvent) {
  console.log('\n  -> Branch Dispatch Final IBT Transfer (SDK)');
  if (!SDK_API_KEY) throw new Error('Missing SAGE_SDK_API_KEY or HYPER_SAGE_API_KEY for protected Sage SDK API');
  const { data: dispatch, error } = await supabase.from('dispatch_orders')
    .select('id, dispatch_number, physical_dnote_number, dispatch_type, status, branch_id, extra_items, ibt_transit_status, ibt_transit_reference, branch_confirmation_status, accounts_posting_status, branches(id, name, sage_warehouse_code, sage_warehouse_id), warehouses(code, name)')
    .eq('id', syncEvent.reference_id).single();
  if (error || !dispatch) throw new Error(`Dispatch not found: ${syncEvent.reference_id}`);
  if (dispatch.dispatch_type !== 'branch_transfer') throw new Error(`Dispatch ${dispatch.dispatch_number} is not a branch transfer; direct-customer dispatches require their sales-document workflow.`);
  if (dispatch.status !== 'delivered') throw new Error(`Dispatch ${dispatch.dispatch_number} is not delivered yet.`);
  if (dispatch.branch_confirmation_status !== 'confirmed') throw new Error(`Dispatch ${dispatch.dispatch_number} has not been confirmed by the receiving branch.`);
  if (dispatch.accounts_posting_status !== 'approved') throw new Error(`Dispatch ${dispatch.dispatch_number} has not been released by Finance.`);

  const usedTransit = dispatch.ibt_transit_status === 'posted';
  const sourceWarehouse = usedTransit
    ? TRANSIT_WAREHOUSE_CODE
    : String(dispatch.warehouses?.code || '').trim().toUpperCase();
  if (!sourceWarehouse || !dispatch.branch_id) throw new Error(`Dispatch ${dispatch.dispatch_number} is missing its source warehouse or destination branch.`);
  const destinationWarehouse = String(dispatch.branches?.sage_warehouse_code || '').trim().toUpperCase();
  if (!destinationWarehouse) throw new Error(`The finished-goods warehouse for ${dispatch.branches?.name || 'this branch'} has no Sage warehouse code. Configure it before releasing this dispatch.`);

  const { data: items, error: itemsError } = await supabase.from('dispatch_items')
    .select('id, quantity, received_qty, unit, formulations(id, name, sage_code)').eq('dispatch_order_id', dispatch.id);
  if (itemsError || !items?.length) throw new Error(`No items found for dispatch ${dispatch.dispatch_number}`);
  const posted = [];
  for (const item of items) {
    const itemCode = String(item.formulations?.sage_code || '').trim().toUpperCase();
    const quantityKg = Number(item.received_qty != null && Number(item.received_qty) > 0 ? item.received_qty : (item.quantity || 0));
    if (!itemCode) throw new Error('A dispatch line has no Sage item code.');
    if (!Number.isFinite(quantityKg) || quantityKg <= 0) throw new Error(`Invalid quantity for ${itemCode}: ${item.quantity}`);
    const { kgPerSageUnit } = await getSageProductUnitSettings(supabase, item.formulations?.id, itemCode);
    const sageUnits = toSageUnits(quantityKg, kgPerSageUnit, itemCode);
    const dnoteRef = dispatch.physical_dnote_number || dispatch.dispatch_number;
    const body = {
      itemCode,
      fromWarehouse: sourceWarehouse,
      toWarehouse: destinationWarehouse,
      quantity: sageUnits,
      reference: (dispatch.ibt_transit_reference || dispatch.dispatch_number).substring(0, 50),
      reference2: `DN ${dnoteRef} | ${dispatch.dispatch_number} -> ${dispatch.branches?.name || ''}`.substring(0, 50),
      confirmPost: true,
    };
    console.log(`  ${itemCode}: ${quantityKg}kg (${sageUnits} Sage unit(s) x ${kgPerSageUnit}kg) ${sourceWarehouse} -> ${destinationWarehouse}`);
    if (!DRY_RUN) await postJson(`${SDK_BASE_URL}/api/v1/warehouse-transfers/post`, body);
    posted.push({ itemCode, quantityKg, kgPerSageUnit, sageUnits, body });
  }

  // Also post Sage-tracked non-feed equipment/vet items (e.g. WF3, TF6, ASHO100, LH) in units; skip non-stock stationery/supplies
  const sageExtraItems = Array.isArray(dispatch.extra_items)
    ? dispatch.extra_items.filter((ex) => ex && ex.post_to_sage && ex.sage_code && Number(ex.quantity) > 0)
    : [];
  for (const ex of sageExtraItems) {
    const itemCode = String(ex.sage_code).trim().toUpperCase();
    const qtyUnits = Math.round(Number(ex.quantity));
    const dnoteRef = dispatch.physical_dnote_number || dispatch.dispatch_number;
    const body = {
      itemCode,
      fromWarehouse: sourceWarehouse,
      toWarehouse: destinationWarehouse,
      quantity: qtyUnits,
      reference: (dispatch.ibt_transit_reference || dispatch.dispatch_number).substring(0, 50),
      reference2: `DN ${dnoteRef} | ${dispatch.dispatch_number} -> ${dispatch.branches?.name || ''}`.substring(0, 50),
      confirmPost: true,
    };
    console.log(`  [Non-Feed] ${itemCode}: ${qtyUnits} unit(s) ${sourceWarehouse} -> ${destinationWarehouse}`);
    if (!DRY_RUN) await postJson(`${SDK_BASE_URL}/api/v1/warehouse-transfers/post`, body);
    posted.push({ itemCode, quantityKg: 0, kgPerSageUnit: 1, sageUnits: qtyUnits, body });
  }
  return {
    message: `Posted branch transfer ${dispatch.dispatch_number}: ${posted.length} item(s) from ${sourceWarehouse} to ${destinationWarehouse}.`,
    details: {
      sdkBranchDispatchTransfer: {
        dispatchNumber: dispatch.dispatch_number,
        sourceWarehouse,
        destinationWarehouse,
        destinationWarehouseId: dispatch.branches?.sage_warehouse_id || null,
        items: posted,
      },
    },
  };
}

// Reverse Branch Transfers: Branch -> PD (Expired / Quality Issues) OR Branch -> DEB (Recall for Customer Invoicing)
async function handleBranchReturnTransfer(syncEvent) {
  console.log('\n  -> Reverse Branch Transfer (Branch -> PD / DEB) (SDK)');
  if (!SDK_API_KEY) throw new Error('Missing SAGE_SDK_API_KEY or HYPER_SAGE_API_KEY for protected Sage SDK API');

  const { data: transfer, error } = await supabase
    .from('branch_return_transfers')
    .select('id, transfer_number, transfer_type, destination_warehouse_code, quantity_kg, quantity_bags, reason, status, branches(id, name, sage_warehouse_code, sage_warehouse_id), formulations(id, name, sage_code)')
    .eq('id', syncEvent.reference_id)
    .single();
  if (error || !transfer) throw new Error(`Branch return/recall transfer not found: ${syncEvent.reference_id}`);
  if (transfer.status !== 'posting') {
    throw new Error(`Transfer ${transfer.transfer_number} is not ready to post (current status: ${transfer.status}).`);
  }

  const sourceWarehouse = String(transfer.branches?.sage_warehouse_code || '').trim().toUpperCase();
  const destinationWarehouse = String(transfer.destination_warehouse_code || '').trim().toUpperCase();
  const itemCode = String(transfer.formulations?.sage_code || '').trim().toUpperCase();
  const quantityKg = Number(transfer.quantity_kg || 0);
  if (!sourceWarehouse) throw new Error(`Source branch ${transfer.branches?.name || transfer.id} has no Sage warehouse code.`);
  if (!['PD', 'DEB'].includes(destinationWarehouse)) throw new Error(`Invalid destination warehouse: ${destinationWarehouse}`);
  if (!itemCode) throw new Error(`Finished good ${transfer.formulations?.name || transfer.id} has no Sage item code.`);
  if (!Number.isFinite(quantityKg) || quantityKg <= 0) throw new Error(`Invalid transfer quantity: ${transfer.quantity_kg}`);

  const { kgPerSageUnit } = await getSageProductUnitSettings(supabase, transfer.formulations?.id, itemCode);
  const sageUnits = toSageUnits(quantityKg, kgPerSageUnit, itemCode);
  const ref2Prefix = transfer.transfer_type === 'branch_to_pd' ? 'Branch Return PD' : 'Branch Recall DEB';
  const body = {
    itemCode,
    fromWarehouse: sourceWarehouse,
    toWarehouse: destinationWarehouse,
    quantity: sageUnits,
    reference: transfer.transfer_number,
    reference2: `${ref2Prefix}: ${transfer.branches?.name || sourceWarehouse}`.substring(0, 50),
    confirmPost: true,
  };

  console.log(`  ${itemCode}: ${quantityKg}kg (${sageUnits} Sage unit(s) x ${kgPerSageUnit}kg) ${sourceWarehouse} -> ${destinationWarehouse}`);
  if (DRY_RUN) {
    return { dryRun: true, message: `DRY RUN: ${body.reference} would move ${itemCode} from ${sourceWarehouse} to ${destinationWarehouse}` };
  }

  const result = await postJson(`${SDK_BASE_URL}/api/v1/warehouse-transfers/post`, body);
  const { error: updateErr } = await supabase
    .from('branch_return_transfers')
    .update({
      status: 'posted',
      posted_at: new Date().toISOString(),
      sage_response: result,
      updated_at: new Date().toISOString(),
    })
    .eq('id', transfer.id);
  if (updateErr) throw new Error(`Sage posted ${transfer.transfer_number}, but MES update failed: ${updateErr.message}`);

  return {
    message: `Posted ${transfer.transfer_number}: ${quantityKg}kg (${sageUnits} Sage unit(s)) of ${itemCode} from ${sourceWarehouse} to ${destinationWarehouse}.`,
    sage_response: result,
    details: {
      sdkBranchReturnTransfer: {
        transferNumber: transfer.transfer_number,
        sourceWarehouse,
        destinationWarehouse,
        itemCode,
        quantityKg,
        sageUnits,
      },
    },
  };
}

module.exports = { handleDispatch, handleDispatchIbtToTransit, handleBranchReturnTransfer };
