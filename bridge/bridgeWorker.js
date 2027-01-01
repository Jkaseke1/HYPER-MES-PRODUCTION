// bridgeWorker.js - Main bridge worker that polls sync_log and processes events
// Coordinates all auto event handlers and runs continuously
// Uses direct MSSQL for legacy handlers and the validated Sage SDK API for warehouse transfers.

const { supabase, DRY_RUN } = require('./lib/db');
const { handleGoodsReceipt }  = require('./goodsReceiptAuto');
const { handleReturnToSupplier } = require('./returnToSupplierAuto');
const { handleGoodsIssue }    = require('./goodsIssueAuto');
const { handleBatchComplete } = require('./batchCompleteAuto');
const { handleDispatch, handleDispatchIbtToTransit, handleBranchReturnTransfer } = require('./dispatchAuto');
const { handleMaterialTransferToProduction } = require('./materialTransferSdkAuto');
const { handleMaterialTransferReturnToRm } = require('./materialTransferReturnSdkAuto');
const { handleFinishedGoodsTransfer } = require('./finishedGoodsTransferSdkAuto');
const { handleRmCostUpdated } = require('./rmCostUpdatedAuto');
const { handleChickBookingSageSync, handleChickSalesRefresh } = require('./chickBookingSyncAuto');
const { handleQuotationSyncToSage } = require('./quotationSyncAuto');
const { syncSageStock, syncFinishedGoodsStock } = require('./sageStockSync');
const { syncRawMaterials } = require('./syncMasterData');
const { syncPendingTransportersFromSage } = require('./syncTransportersFromSage');
const { syncSageTransportCosts } = require('./sageTransportCostSync');
const { syncSagePriceLists } = require('./syncSagePriceLists');

const DEFAULT_POLL_INTERVAL_MS = 10000;
const MINIMUM_POLL_INTERVAL_MS = 5000;
const configuredPollInterval = Number(process.env.BRIDGE_POLL_INTERVAL_MS);
const POLL_INTERVAL_MS = Number.isFinite(configuredPollInterval)
  ? Math.max(configuredPollInterval, MINIMUM_POLL_INTERVAL_MS)
  : DEFAULT_POLL_INTERVAL_MS;
const configuredStockSyncInterval = Number(process.env.SAGE_STOCK_SYNC_INTERVAL_MS);
const STOCK_SYNC_INTERVAL_MS = Number.isFinite(configuredStockSyncInterval)
  ? Math.max(configuredStockSyncInterval, 10 * 1000)
  : 60 * 1000;
const MASTER_SYNC_ENABLED = process.env.SAGE_MASTER_SYNC_ENABLED === 'true';
const MASTER_SYNC_CODES = (process.env.SAGE_MASTER_SYNC_CODES || '').split(',').map((value) => value.trim()).filter(Boolean);
const MASTER_SYNC_PREFIXES = (process.env.SAGE_MASTER_SYNC_PREFIXES || '').split(',').map((value) => value.trim()).filter(Boolean);
const MASTER_SYNC_SCOPE_CONFIGURED = MASTER_SYNC_CODES.length > 0 || MASTER_SYNC_PREFIXES.length > 0;
const configuredMasterSyncInterval = Number(process.env.SAGE_MASTER_SYNC_INTERVAL_MS);
const MASTER_SYNC_INTERVAL_MS = Number.isFinite(configuredMasterSyncInterval)
  ? Math.max(configuredMasterSyncInterval, 60 * 60 * 1000)
  : 24 * 60 * 60 * 1000;
const TRANSPORTER_SYNC_ENABLED = process.env.SAGE_TRANSPORTER_SYNC_ENABLED === 'true';
const configuredTransporterSyncInterval = Number(process.env.SAGE_TRANSPORTER_SYNC_INTERVAL_MS);
const TRANSPORTER_SYNC_INTERVAL_MS = Number.isFinite(configuredTransporterSyncInterval)
  ? Math.max(configuredTransporterSyncInterval, 5 * 60 * 1000)
  : 15 * 60 * 1000;
const TRANSPORT_COST_SYNC_ENABLED = process.env.SAGE_TRANSPORT_COST_SYNC_ENABLED === 'true';
const configuredTransportCostSyncInterval = Number(process.env.SAGE_TRANSPORT_COST_SYNC_INTERVAL_MS);
const TRANSPORT_COST_SYNC_INTERVAL_MS = Number.isFinite(configuredTransportCostSyncInterval)
  ? Math.max(configuredTransportCostSyncInterval, 5 * 60 * 1000)
  : 15 * 60 * 1000;
let transportCostSyncInFlight = false;
async function refreshSageTransportCosts(reason) {
  if (transportCostSyncInFlight) return;
  transportCostSyncInFlight = true;
  try {
    const result = await syncSageTransportCosts();
    if (result?.skipped) {
      console.log(`  Sage transport cost sync (${reason}): skipped (${result.reason})`);
    } else {
      console.log(`  Sage transport cost sync (${reason}): imported ${result.entries} PostAP entries across ${result.accounts} transporter account(s).`);
    }
  } catch (error) {
    console.error(`  Sage transport cost sync failed (${reason}): ${error.message}`);
  } finally {
    transportCostSyncInFlight = false;
  }
}
const CRM_CUSTOMER_SYNC_ENABLED = process.env.SAGE_CRM_CUSTOMER_SYNC_ENABLED === 'true';
const PRICE_LIST_SYNC_ENABLED = process.env.SAGE_PRICE_LIST_SYNC_ENABLED !== 'false';
const configuredPriceListSyncInterval = Number(process.env.SAGE_PRICE_LIST_SYNC_INTERVAL_MS);
const PRICE_LIST_SYNC_INTERVAL_MS = Number.isFinite(configuredPriceListSyncInterval)
  ? Math.max(configuredPriceListSyncInterval, 5 * 60 * 1000)
  : 30 * 60 * 1000;
let priceListSyncInFlight = false;
async function refreshSagePriceLists(reason) {
  if (priceListSyncInFlight) return;
  priceListSyncInFlight = true;
  try {
    await syncSagePriceLists();
  } catch (err) {
    console.warn(`Sage price list sync (${reason}) failed: ${err.message}`);
  } finally {
    priceListSyncInFlight = false;
  }
}
const configuredCrmCustomerSyncInterval = Number(process.env.SAGE_CRM_CUSTOMER_SYNC_INTERVAL_MS);
const CRM_CUSTOMER_SYNC_INTERVAL_MS = Number.isFinite(configuredCrmCustomerSyncInterval)
  ? Math.max(configuredCrmCustomerSyncInterval, 6 * 60 * 60 * 1000)
  : 6 * 60 * 60 * 1000;
const ALLOWED_EVENT_TYPES = new Set(
  (process.env.BRIDGE_ALLOWED_EVENT_TYPES || '')
    .split(',')
    .map((eventType) => eventType.trim())
    .filter(Boolean),
);
const STOCK_REFRESH_DISABLED = process.env.BRIDGE_DISABLE_STOCK_REFRESH === 'true';
const STOCK_SYNC_ENABLED = !STOCK_REFRESH_DISABLED && process.env.SAGE_STOCK_SYNC_ENABLED === 'true';
const WRITE_EXPIRES_UTC = process.env.BRIDGE_WRITE_EXPIRES_UTC;
const WRITE_EXPIRY_MS = WRITE_EXPIRES_UTC ? Date.parse(WRITE_EXPIRES_UTC) : null;
const MIN_WRITE_WINDOW_MS = 5 * 60 * 1000;
const TARGETED_STOCK_SYNC_ONLY = process.env.BRIDGE_TARGETED_STOCK_SYNC_ONLY === 'true';
const ALLOWED_REFERENCE_IDS = (process.env.BRIDGE_ALLOWED_REFERENCE_IDS || process.env.BRIDGE_ALLOWED_REFERENCE_ID || '')
  .split(',').map(value => value.trim()).filter(Boolean);
const ENFORCE_GRN_ONLY = process.env.BRIDGE_ENFORCE_GRN_ONLY === 'true';
const ENFORCE_SAGE_IDENTITY = process.env.BRIDGE_ENFORCE_SAGE_IDENTITY === 'true';
const MFP010440_ORDER_ID = '844df5c9-362b-49af-8876-eab663d1358d';
const MFP010440_PREFLIGHT = process.env.BRIDGE_MFP010440_PREFLIGHT === 'true';
// A targeted stock refresh is read-only in Sage. It is always allowed through
// the queue so a transfer can validate against a current Sage snapshot.
const READ_ONLY_EVENT_TYPES = new Set(['sage_stock_refresh', 'chick_sales_refresh', 'stock_take_sage_snapshot']);
let stockSyncQueue = Promise.resolve();
let eventProcessingInProgress = false;
let crmCustomerSyncInProgress = false;

async function verifySdkConnection() {
  const baseUrl = (process.env.SAGE_SDK_API_BASE_URL || 'http://127.0.0.1:5088').replace(/\/+$/, '');
  const apiKey = process.env.SAGE_SDK_API_KEY || process.env.HYPER_SAGE_API_KEY;
  if (!apiKey) throw new Error('Missing SAGE_SDK_API_KEY or HYPER_SAGE_API_KEY');

  const maxAttempts = 20;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/v1/sdk/connection`, {
        headers: { 'X-Hyper-Api-Key': apiKey },
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || `Sage SDK connection check failed: HTTP ${response.status}`);
      if (ENFORCE_SAGE_IDENTITY) {
        const expectedEnvironment = process.env.SAGE_EXPECTED_ENVIRONMENT;
        const expectedDatabase = process.env.SAGE_EXPECTED_COMPANY_DATABASE;
        if (!expectedEnvironment || !expectedDatabase) {
          throw new Error('Sage identity enforcement requires SAGE_EXPECTED_ENVIRONMENT and SAGE_EXPECTED_COMPANY_DATABASE');
        }
        if (String(body.environment || '').toLowerCase() !== expectedEnvironment.toLowerCase()) {
          throw new Error(`Sage SDK environment is ${body.environment || 'unknown'}, expected ${expectedEnvironment}`);
        }
        if (String(body.companyDatabase || '').toLowerCase() !== expectedDatabase.toLowerCase()) {
          throw new Error(`Sage SDK database is ${body.companyDatabase || 'unknown'}, expected ${expectedDatabase}`);
        }
      }
      if (process.env.SAGE_MANUFACTURING_SDK_BATCH_ENDPOINTS) {
        const { requestJson } = require('./lib/manufacturingSdk');
        const { manufacturingEndpoint } = require('./lib/manufacturingEndpoint');
        for (const batch of Object.keys(JSON.parse(process.env.SAGE_MANUFACTURING_SDK_BATCH_ENDPOINTS))) {
          if (MFP010440_PREFLIGHT && batch !== 'MFP010440') {
            throw new Error('MFP010440 preflight accepts only the MFP010440 manufacturing SDK endpoint.');
          }
          const endpoint = manufacturingEndpoint(batch);
          const scoped = await requestJson(endpoint + '/api/v1/sdk/connection');
          if (!ALLOWED_REFERENCE_IDS.includes(scoped.trialOrderId) || scoped.trialBatch !== batch) {
            throw new Error('Manufacturing SDK scope or write window is not ready for ' + batch + '. No events claimed.');
          }
          if (MFP010440_PREFLIGHT && (scoped.environment !== 'UAT' ||
            scoped.companyDatabase !== 'Hyperfeeds 2026 UAT' || scoped.writeMode !== 'Disabled')) {
            throw new Error('MFP010440 manufacturing endpoint must target Sage UAT with writes disabled.');
          }
          if (!DRY_RUN && scoped.writeMode !== 'Enabled') {
            const { data: completed, error: completedError } = await supabase.from('production_orders').select('status').eq('id', scoped.trialOrderId).single();
            const { data: confirmation, error: confirmationError } = await supabase.from('sync_log').select('id')
              .eq('reference_id', scoped.trialOrderId).eq('event_type', 'production_completed').eq('status', 'success').limit(1).maybeSingle();
            if (completedError || confirmationError || completed?.status !== 'completed' || !confirmation) {
              throw new Error('UAT write window is closed for unfinished batch ' + batch + '. No events claimed.');
            }
            console.log('Completed trial remains closed: ' + batch + '. No re-arming or stock replay.');
          }
          const ledger = await requestJson(endpoint + '/api/v1/manufacturing-processes/inventory?reference=' + encodeURIComponent('WO-' + batch)
            + '&reference2=' + encodeURIComponent(('MES production order ' + scoped.trialOrderId).slice(0, 50)));
          if (!Array.isArray(ledger.lines)) throw new Error('Updated manufacturing ledger endpoint is required for ' + batch + '.');
          console.log('Manufacturing SDK verified: ' + batch + ' -> ' + endpoint);
        }
      }
      console.log(`PlantControl Sage SDK connection: ${body.sdkConnection || 'verified'}`);
      console.log(`Sage environment: ${body.environment || 'unknown'}`);
      console.log(`Sage company database: ${body.companyDatabase || 'unknown'}`);
      return body;
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts) break;
      console.warn(`Sage SDK not ready (attempt ${attempt}/${maxAttempts}): ${error.message}. Retrying in 3s...`);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }

  throw lastError;
}

let nextFgSyncOffset = 0;

async function queueSageStockSync(itemCodes, reason, options = {}) {
  const run = stockSyncQueue.catch(() => undefined).then(async () => {
    const result = await syncSageStock(itemCodes, options);
    console.log(`  Sage stock sync (${reason}): ${result.synced} warehouse balance(s) refreshed for ${result.materialCount} material(s)`);
    if (result.failures.length) console.warn(`  Sage stock sync warnings: ${result.failures.slice(0, 3).join('; ')}`);
    if (!itemCodes?.length && !options?.warehouseCodes && !options?.fullSync) {
      try {
        const { data: fgRows, error: fgError } = await supabase
          .from('formulations')
          .select('sage_code')
          .eq('status', 'active')
          .not('sage_code', 'is', null)
          .order('sage_code');
        if (!fgError && fgRows?.length) {
          const uniqueCodes = [...new Set(fgRows.map((row) => String(row.sage_code || '').trim().toUpperCase()).filter(Boolean))];
          const fgBatchSize = 25;
          const batchCodes = uniqueCodes.slice(nextFgSyncOffset, nextFgSyncOffset + fgBatchSize);
          nextFgSyncOffset = nextFgSyncOffset + fgBatchSize >= uniqueCodes.length ? 0 : nextFgSyncOffset + fgBatchSize;
          if (batchCodes.length) {
            const fgResult = await syncFinishedGoodsStock(batchCodes, ['PD', 'DEB']);
            console.log(`  Sage FG stock sync (${reason}): ${fgResult.synced} warehouse balance(s) refreshed for ${fgResult.formulationCount} formulation(s)`);
          }
        }
      } catch (fgErr) {
        console.warn(`  Sage FG stock sync warning: ${fgErr.message}`);
      }
      try {
        const { manufacturingEndpoint } = require('./lib/manufacturingEndpoint');
        const { requestJson } = require('./lib/manufacturingSdk');
        const mfpEndpoint = manufacturingEndpoint('MFP000001');
        const latest = await requestJson(`${mfpEndpoint}/api/v1/manufacturing-processes/native/latest-reference`);
        const sageNext = Number(latest?.nextNumber);
        if (Number.isInteger(sageNext) && sageNext >= 10403) {
          const { data: seqRow, error: seqReadError } = await supabase
            .from('batch_sequences')
            .select('id, next_sequence')
            .eq('prefix', 'MFP')
            .eq('year', 0)
            .maybeSingle();
          if (!seqReadError && seqRow && sageNext > Number(seqRow.next_sequence || 0)) {
            const { error: seqUpdateError } = await supabase
              .from('batch_sequences')
              .update({ next_sequence: sageNext, updated_at: new Date().toISOString() })
              .eq('id', seqRow.id)
              .lt('next_sequence', sageNext);
            if (!seqUpdateError) {
              console.log(`  Sage MFP sequence synced: batch_sequences bumped to ${sageNext} (Sage latest MFP${String(latest.latestNumber).padStart(6, '0')})`);
            }
          }
        }
      } catch (mfpErr) {
        console.warn(`  Sage MFP sequence sync warning: ${mfpErr.message}`);
      }
    }
    return result;
  });
  stockSyncQueue = run.catch(() => undefined);
  return run;
}

async function refreshSageStock(itemCodes, reason) {
  try {
    return await queueSageStockSync(itemCodes, reason);
  } catch (error) {
    console.error(`  Sage stock sync failed (${reason}): ${error.message}`);
    return { materialCount: 0, synced: 0, failures: [error.message] };
  }
}

async function refreshRequestedSageStock(event) {
  const itemCodes = [...new Set((event.details?.itemCodes || [])
    .map((itemCode) => String(itemCode || '').trim().toUpperCase())
    .filter(Boolean))];

  if (!itemCodes.length) throw new Error('Stock refresh request does not contain any Sage item codes.');
  if (itemCodes.length > 20) throw new Error('A Sage stock refresh may contain at most 20 materials.');

  const warehouseCodes = [...new Set((event.details?.warehouseCodes || ['PD'])
    .map((code) => String(code || '').trim().toUpperCase()))];
  if (warehouseCodes.length !== 1 || !['RM', 'PD'].includes(warehouseCodes[0])) {
    throw new Error('A Sage stock refresh must request exactly one warehouse: RM or PD.');
  }

  const result = await queueSageStockSync(itemCodes, 'requested stock and cost refresh', { warehouseCodes });
  const syncedSet = new Set(result.syncedCodes || []);
  const missingCodes = itemCodes.filter((code) => !syncedSet.has(code));
  if (result.failures.length || missingCodes.length) {
    throw new Error(`Sage stock refresh incomplete: ${result.failures.join('; ') || `Missing Sage item mapping(s): ${missingCodes.join(', ')}.`}`);
  }

  return {
    message: `Live Sage ${warehouseCodes[0]} stock refreshed for ${itemCodes.length} material${itemCodes.length === 1 ? '' : 's'}.`,
    details: { itemCodes, warehouse: warehouseCodes[0], warehouseCodes, synced: result.synced },
  };
}

async function createStockTakeSageSnapshot(event) {
  const stockTakeId = event.reference_id;
  const mandatoryItemIds = new Set((event.details?.mandatoryItemIds || []).filter(Boolean));
  const targetWarehouse = String(event.details?.warehouse || 'RM').trim().toUpperCase() === 'PD' ? 'PD' : 'RM';
  const targetWarehouseId = targetWarehouse === 'PD' ? 19 : 18;

  if (!stockTakeId) throw new Error('Stock take snapshot event is missing its stock take reference.');

  try {
    await supabase
      .from('stock_takes')
      .update({ baseline_sync_status: 'SYNCING', baseline_sync_message: `Reading live ${targetWarehouse} stock from Sage SDK.`, updated_at: new Date().toISOString() })
      .eq('id', stockTakeId);

    // A stock take requires every active item in the target warehouse at one point in time.
    const result = await queueSageStockSync(undefined, `stock take Sage ${targetWarehouse} snapshot`, { fullSync: true, warehouseCodes: [targetWarehouse] });
    if (result.failures.length) {
      console.warn(`  Sage stock take sync warnings (skipping unmapped): ${result.failures.slice(0, 5).join('; ')}`);
    }

    const [{ data: materials, error: materialsError }, { data: formulations, error: formulationsError }, { data: balances, error: balancesError }, { data: existingLines, error: linesError }] = await Promise.all([
      supabase.from('raw_materials').select('id, code, sage_code, category, unit').eq('is_active', true).order('name'),
      supabase.from('formulations').select('code, sage_code'),
      supabase.from('sage_stock_balances').select('raw_material_id, sage_code, quantity, last_synced_at').eq('warehouse_id', targetWarehouseId),
      supabase.from('stock_take_lines').select('id').eq('stock_take_id', stockTakeId).limit(1),
    ]);
    if (materialsError) throw new Error(`Could not read stock-take materials: ${materialsError.message}`);
    if (formulationsError) throw new Error(`Could not identify finished-good materials: ${formulationsError.message}`);
    if (balancesError) throw new Error(`Could not read the Sage stock snapshot: ${balancesError.message}`);
    if (linesError) throw new Error(`Could not verify stock-take lines: ${linesError.message}`);
    if (existingLines?.length) throw new Error('Stock take already has count lines and cannot be replaced.');

    const NON_STOCK_CODES = new Set(['SERVICE ITEM', 'CIF0001', 'DIS0001']);
    const RAW_CATEGORIES = new Set(['grain', 'protein', 'mineral', 'vitamin', 'additive']);
    const finishedGoodCodes = new Set();
    (formulations || []).forEach((f) => {
      const c1 = String(f.code || '').trim().toUpperCase();
      const c2 = String(f.sage_code || '').trim().toUpperCase();
      if (c1) finishedGoodCodes.add(c1);
      if (c2) finishedGoodCodes.add(c2);
    });
    const rawMaterials = (materials || []).filter((material) => {
      const sageCode = String(material.sage_code || material.code || '').trim().toUpperCase();
      if (!sageCode || NON_STOCK_CODES.has(sageCode)) return false;
      const cat = String(material.category || '').trim().toLowerCase();
      if (cat === 'finished_good' || cat === 'finished_goods') return false;
      // Preserve dual-role manufactured raw materials (e.g. FFS0001 Full Fat Soya Meal)
      if (RAW_CATEGORIES.has(cat)) return true;
      return !finishedGoodCodes.has(sageCode);
    });
    const balancesByMaterial = new Map();
    const balancesByCode = new Map();
    (balances || []).forEach((balance) => {
      const qty = Number(balance.quantity || 0);
      if (!Number.isFinite(qty) || qty >= 2147483647) return;
      if (balance.raw_material_id) balancesByMaterial.set(balance.raw_material_id, qty);
      const codeKey = String(balance.sage_code || '').trim().toUpperCase();
      if (codeKey && !balancesByCode.has(codeKey)) balancesByCode.set(codeKey, qty);
    });
    const resolveBalance = (material) => {
      if (balancesByMaterial.has(material.id)) return balancesByMaterial.get(material.id);
      const codeKey = String(material.sage_code || material.code || '').trim().toUpperCase();
      return codeKey && balancesByCode.has(codeKey) ? balancesByCode.get(codeKey) : undefined;
    };
    const matchedMaterials = rawMaterials.filter((material) => resolveBalance(material) !== undefined);
    const unmatchedMaterials = rawMaterials.filter((material) => resolveBalance(material) === undefined);
    if (matchedMaterials.length === 0) {
      throw new Error(`Sage did not return any ${targetWarehouse} balances (unmatched: ${unmatchedMaterials.slice(0, 5).map((material) => material.sage_code || material.code).join(', ')})`);
    }

    const snapshotAt = new Date().toISOString();
    const lines = matchedMaterials.map((material) => ({
      stock_take_id: stockTakeId,
      raw_material_id: material.id,
      system_qty: resolveBalance(material) || 0,
      unit: material.unit || 'kg',
      is_mandatory: mandatoryItemIds.has(material.id),
    }));
    const { error: insertError } = await supabase.from('stock_take_lines').insert(lines);
    if (insertError) throw new Error(`Could not create Sage stock-take lines: ${insertError.message}`);

    const skippedNote = unmatchedMaterials.length
      ? ` (skipped ${unmatchedMaterials.length} unmapped: ${unmatchedMaterials.slice(0, 4).map((m) => m.sage_code || m.code).join(', ')})`
      : '';

    const { error: takeUpdateError } = await supabase
      .from('stock_takes')
      .update({
        baseline_source: 'sage_sdk',
        baseline_snapshot_at: snapshotAt,
        baseline_sync_status: 'READY',
        baseline_sync_message: `Live Sage ${targetWarehouse} snapshot loaded: ${lines.length} material(s)${skippedNote}.`,
        updated_at: snapshotAt,
      })
      .eq('id', stockTakeId);
    if (takeUpdateError) throw new Error(`Could not mark the Sage snapshot ready: ${takeUpdateError.message}`);

    await supabase.from('stock_take_audit_log').insert({
      stock_take_id: stockTakeId,
      action: 'sage_sdk_snapshot_created',
      changed_by: event.details?.requestedBy || null,
      notes: `Live Sage SDK snapshot captured for ${targetWarehouse} warehouse: ${lines.length} material(s) at ${snapshotAt}.`,
    });

    return {
      message: `Live Sage ${targetWarehouse} snapshot complete: ${lines.length} material(s).`,
      details: { materialCount: lines.length, snapshotAt, warehouse: targetWarehouse },
    };
  } catch (error) {
    await supabase
      .from('stock_takes')
      .update({ baseline_sync_status: 'FAILED', baseline_sync_message: error.message, updated_at: new Date().toISOString() })
      .eq('id', stockTakeId);
    throw error;
  }
}

async function refreshFinishedGoodsStock(itemCodes, reason, warehouseCodes) {
  try {
    const result = await syncFinishedGoodsStock(itemCodes, warehouseCodes);
    console.log(`  Sage finished-goods sync (${reason}): ${result.synced} balance(s) refreshed for ${result.formulationCount} formulation(s)`);
    if (result.failures.length) console.warn(`  Sage finished-goods sync warnings: ${result.failures.slice(0, 3).join('; ')}`);
  } catch (error) {
    console.error(`  Sage finished-goods sync failed (${reason}): ${error.message}`);
  }
}

async function refreshSageMasterData(reason) {
  if (!MASTER_SYNC_ENABLED) return;
  try {
    const result = await syncRawMaterials();
    console.log(`  Sage master sync (${reason}): ${result.synced} inventory item(s) imported or updated; no PlantControl items deleted`);
  } catch (error) {
    console.error(`  Sage master sync failed (${reason}): ${error.message}`);
  }
}

async function refreshPendingTransporters(reason) {
  try {
    const result = await syncPendingTransportersFromSage();
    console.log(`  Sage transporter sync (${reason}): ${result.reconciled}/${result.checked} reconciled; ${result.unmatched} still await Sage master setup.`);
  } catch (error) {
    console.error(`  Sage transporter sync failed (${reason}): ${error.message}`);
  }
}

async function refreshCrmCustomers(reason) {
  if (!CRM_CUSTOMER_SYNC_ENABLED || crmCustomerSyncInProgress) return;
  crmCustomerSyncInProgress = true;
  try {
    const { syncCrmCustomersFromSage } = require('./syncCrmCustomersFromSage');
    const result = await syncCrmCustomersFromSage();
    const cursor = result.changedSince ? ` since ${result.changedSince}` : ' (initial full seed)';
    console.log(`  Sage CRM customer sync (${reason}): ${result.synced}/${result.read} synced${cursor}.`);
  } catch (error) {
    console.error(`  Sage CRM customer sync failed (${reason}): ${error.message}`);
  } finally {
    crmCustomerSyncInProgress = false;
  }
}

function postedStockCodes(eventType, details) {
  if (eventType === 'material_transfer_to_production' || eventType === 'material_transfer_return_to_rm') return [details?.sdkTransfer?.itemCode].filter(Boolean);
  if (eventType === 'materials_issued') return (details?.sdkMaterialIssue?.lines || []).map((line) => line.itemCode).filter(Boolean);
  if (eventType === 'grn_confirmed') return (details?.sdkGoodsReceipt?.lines || []).map((line) => line.itemCode).filter(Boolean);
  if (eventType === 'return_to_supplier_requested') return (details?.sdkReturnToSupplier?.lines || []).map((line) => line.itemCode).filter(Boolean);
  return [];
}

async function processPendingEvents() {
  if (WRITE_EXPIRES_UTC && (!Number.isFinite(WRITE_EXPIRY_MS) || Date.now() >= WRITE_EXPIRY_MS - MIN_WRITE_WINDOW_MS)) {
    console.error('Sage write window has less than five minutes remaining; no events claimed.');
    return { readFailed: true };
  }
  // Do not let a timer tick overlap a slow Sage post.
  if (eventProcessingInProgress) return;
  eventProcessingInProgress = true;

  try {
  if (process.env.SAGE_MANUFACTURING_RECOVERY_ENABLED === 'true') {
    return await recoverScopedManufacturingCompletion();
  }

  let pendingQuery = supabase
    .from('sync_log')
    .select('*')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(100);

  if (ALLOWED_EVENT_TYPES.size > 0) {
    pendingQuery = pendingQuery.in('event_type', [...new Set([
      ...ALLOWED_EVENT_TYPES,
      ...(STOCK_REFRESH_DISABLED ? [] : READ_ONLY_EVENT_TYPES),
    ])]);
  }
  if (STOCK_REFRESH_DISABLED) pendingQuery = pendingQuery.neq('event_type', 'sage_stock_refresh');
  if (ALLOWED_REFERENCE_IDS.length > 0) pendingQuery = pendingQuery.in('reference_id', ALLOWED_REFERENCE_IDS);

  const { data: pending, error } = await pendingQuery;

  if (error) {
    console.error('❌ Failed to read sync_log:', error.message);
    return { readFailed: true };
  }

  if (!pending || pending.length === 0) return { idle: true };

  console.log(`\n[${new Date().toISOString()}] Found ${pending.length} pending event(s)`);

  if (DRY_RUN) {
    for (const event of pending) {
      if (WRITE_EXPIRES_UTC && Date.now() >= WRITE_EXPIRY_MS - MIN_WRITE_WINDOW_MS) {
        console.error('Sage write window has less than five minutes remaining; no further events claimed.');
        return { readFailed: true };
      }
      console.log(`  [DRY RUN] ${event.event_type} - ${event.reference_type} - ${event.reference_id}`);
    }
    console.log('  [DRY RUN] No events were claimed or changed.');
    return;
  }

  // Give users a live FIFO position while another Sage transaction is being
  // posted. The first row is claimed immediately; every later row remains
  // pending and will be picked up as soon as its predecessor finishes.
  const queuedAt = new Date().toISOString();
  await Promise.all(pending.slice(1).map((event, index) =>
    supabase
      .from('sync_log')
      .update({
        message: `Queued for Sage (position ${index + 2} of ${pending.length})`,
        updated_at: queuedAt,
      })
      .eq('id', event.id)
      .eq('status', 'pending')
  ));

  for (const event of pending) {
    const manufacturing = ['materials_issued', 'production_completed'].includes(event.event_type);
    let claimed, claimError;
    if (manufacturing) {
      const result = await supabase.rpc('claim_sage_manufacturing_attempt', {
        p_event_id: event.id, p_order_id: event.reference_id, p_event_type: event.event_type,
      });
      claimError = result.error;
      if (!claimError && !['claimed', 'not_pending', 'reconciliation_required'].includes(result.data)) {
        claimError = { message: 'Manufacturing claim returned an unrecognized result; no Sage post was sent.' };
      }
      claimed = result.data === 'claimed';
      if (result.data === 'reconciliation_required') {
        console.error(`  ❌ Reconciliation required for ${event.event_type} — ${event.reference_id}; no Sage post was sent.`);
      }
    } else {
      const result = await supabase
        .from('sync_log')
        .update({
          status: 'processing',
          message: event.event_type === 'grn_confirmed'
            ? 'Validating GRN for Sage'
            : 'Validating Sage transaction',
          updated_at: new Date().toISOString(),
        })
        .eq('id', event.id)
        .eq('status', 'pending')
        .select('id')
        .maybeSingle();
      claimed = result.data;
      claimError = result.error;
    }

    if (claimError) {
      console.error(`  ❌ Failed to claim ${event.id}: ${claimError.message}`);
      continue;
    }

    if (!claimed) {
      console.log(`  ⏭️  ${event.event_type} for ${event.reference_id} was claimed by another worker`);
      continue;
    }

    console.log(`\nProcessing: ${event.event_type} — ${event.reference_type} — ${event.reference_id}`);

    let handlerCompleted = false;
    try {
      let handlerResult = null;

      // Read-only refreshes are repeatable; stock postings remain deduplicated.
      if (event.event_type !== 'sage_stock_refresh') {
        const { data: alreadyDone, error: duplicateError } = await supabase
          .from('sync_log')
          .select('id')
          .eq('reference_id', event.reference_id)
          .eq('event_type', event.event_type)
          .eq('status', 'success')
          .neq('id', event.id)
          .limit(1);
        if (duplicateError) throw new Error(`Could not check for a duplicate Sage event: ${duplicateError.message}`);
        if (alreadyDone && alreadyDone.length > 0) {
          console.log(`  ⚠️  Duplicate: ${event.event_type} for ${event.reference_id} — already processed, skipping`);
          const { error: duplicateUpdateError } = await supabase
            .from('sync_log')
            .update({ status: 'success', message: 'Duplicate — already processed successfully', updated_at: new Date().toISOString() })
            .eq('id', event.id)
            .eq('status', 'processing');
          if (duplicateUpdateError) throw new Error(`Could not record duplicate event: ${duplicateUpdateError.message}`);
          continue;
        }
      }

      if (event.event_type === 'grn_confirmed') {
        await supabase
          .from('sync_log')
          .update({ message: 'Posting GRV to Sage', updated_at: new Date().toISOString() })
          .eq('id', event.id)
          .eq('status', 'processing');
      }

      if (event.event_type === 'supplier_return' || event.event_type === 'return_to_supplier_requested') {
        await supabase
          .from('sync_log')
          .update({ message: 'Posting RTS to Sage', updated_at: new Date().toISOString() })
          .eq('id', event.id)
          .eq('status', 'processing');
      }

      if (event.event_type === 'stock_take_sage_snapshot') {
        await supabase
          .from('sync_log')
          .update({ message: 'Reading live RM stock from Sage SDK', updated_at: new Date().toISOString() })
          .eq('id', event.id)
          .eq('status', 'processing');
      }

      if (event.event_type === 'sage_stock_refresh') {
        await supabase
          .from('sync_log')
          .update({ message: 'Reading live Sage RM stock', updated_at: new Date().toISOString() })
          .eq('id', event.id)
          .eq('status', 'processing');
      }

      switch (event.event_type) {
        case 'grn_confirmed':
          handlerResult = await handleGoodsReceipt(event);
          break;
        case 'supplier_return':
          handlerResult = await handleReturnToSupplier(event);
          break;
        case 'return_to_supplier_requested':
          handlerResult = await handleReturnToSupplier(event);
          break;
        case 'materials_issued':
          handlerResult = await handleGoodsIssue(event);
          break;
        case 'production_completed':
          handlerResult = await handleBatchComplete(event);
          break;
        case 'dispatch_ibt_to_transit':
          handlerResult = await handleDispatchIbtToTransit(event);
          break;
        case 'dispatch_delivered':
          handlerResult = await handleDispatch(event);
          break;
        case 'branch_return_transfer':
          handlerResult = await handleBranchReturnTransfer(event);
          break;
        case 'material_transfer_to_production':
          handlerResult = await handleMaterialTransferToProduction(event);
          break;
        case 'material_transfer_return_to_rm':
          handlerResult = await handleMaterialTransferReturnToRm(event);
          break;
        case 'finished_goods_transfer_to_dispatch':
          handlerResult = await handleFinishedGoodsTransfer(event);
          break;
        case 'rm_cost_updated':
          handlerResult = await handleRmCostUpdated(event);
          break;
        case 'stock_take_sage_snapshot':
          handlerResult = await createStockTakeSageSnapshot(event);
          break;
        case 'sage_stock_refresh':
          handlerResult = await refreshRequestedSageStock(event);
          break;
        case 'chick_booking_sage_sync':
          handlerResult = await handleChickBookingSageSync(event);
          break;
        case 'chick_sales_refresh':
          handlerResult = await handleChickSalesRefresh(event);
          break;
        case 'quotation_sync_to_sage':
          handlerResult = await handleQuotationSyncToSage(event);
          break;
        default:
          console.log(`  ⚠️  Unknown event type: ${event.event_type} — skipping`);
          await supabase
            .from('sync_log')
            .update({ status: 'success', message: `Unknown event type skipped: ${event.event_type}`, updated_at: new Date().toISOString() })
            .eq('id', event.id);
          continue;
      }

      handlerCompleted = true;
      const successUpdate = {
        status: 'success',
        updated_at: new Date().toISOString(),
      };

      if (event.retried_at) {
        successUpdate.resolved_at = new Date().toISOString();
      }

      if (handlerResult?.message) successUpdate.message = handlerResult.message;
      if (handlerResult?.sage_response) successUpdate.sage_response = handlerResult.sage_response;
      if (handlerResult?.details) successUpdate.details = handlerResult.details;

      if (event.event_type === 'production_completed' && handlerResult?.details?.nativeManufacturing === true) {
        const sageResult = handlerResult.sage_response;
        const { data: completedEvent, error: completionError } = await supabase.rpc('finalize_sage_manufacturing_completion', {
          p_order_id: event.reference_id,
          p_event_id: event.id,
          p_sage_result: { ...sageResult, status: 'posted', sdkStatus: sageResult.status },
        });
        if (completionError) throw new Error(`Sage completion verified, but MES finalization failed: ${completionError.message}`);
        if (completedEvent?.id !== event.id || completedEvent.status !== 'success') {
          throw new Error('MES finalization did not confirm success for the claimed event. Reconcile before retry.');
        }
      } else {
        if (event.event_type === 'production_completed') {
          const { data: completedOrder, error: completionError } = await supabase
            .from('production_orders')
            .update({ status: 'completed', actual_end: new Date().toISOString() })
            .eq('id', event.reference_id)
            .eq('status', 'in_progress')
            .select('id')
            .maybeSingle();
          if (completionError) throw new Error(`Sage posted finished goods, but MES could not finalize the batch: ${completionError.message}`);
          if (!completedOrder) throw new Error('Sage posted finished goods, but the MES order was not in progress; reconcile before retry.');
        }

        const { data: recordedSuccess, error: syncSuccessError } = await supabase
          .from('sync_log')
          .update(successUpdate)
          .eq('id', event.id)
          .eq('status', 'processing')
          .select('id')
          .maybeSingle();
        if (syncSuccessError) throw new Error(`Sage posted successfully, but MES could not record the Sage result: ${syncSuccessError.message}`);
        if (!recordedSuccess) throw new Error('Sage result could not be recorded against the claimed event; reconcile before retry.');
      }

      console.log(`  ✅ ${event.event_type} processed successfully`);

      if (!STOCK_REFRESH_DISABLED) {
        const itemCodes = postedStockCodes(event.event_type, handlerResult?.details);
        if (itemCodes.length) {
          void refreshSageStock([...new Set(itemCodes)], `after ${event.event_type}`);
        }
        if (event.event_type === 'production_completed') {
          const finishedGoodCode = handlerResult?.details?.sdkFinishedGoodsReceipt?.itemCode;
          if (finishedGoodCode) void refreshFinishedGoodsStock([finishedGoodCode], 'after production_completed');
        }
        if (event.event_type === 'finished_goods_transfer_to_dispatch') {
          const finishedGoodCode = handlerResult?.details?.sdkFinishedGoodsTransfer?.itemCode;
          if (finishedGoodCode) void refreshFinishedGoodsStock([finishedGoodCode], 'after finished_goods_transfer_to_dispatch', ['PD', 'DEB']);
        }
        if (event.event_type === 'dispatch_ibt_to_transit' || event.event_type === 'dispatch_delivered') {
          const transfer = handlerResult?.details?.sdkBranchDispatchTransfer;
          const finishedGoodCodes = transfer?.items?.map((item) => item.itemCode).filter(Boolean) || [];
          if (finishedGoodCodes.length) void refreshFinishedGoodsStock(finishedGoodCodes, `after ${event.event_type}`, [transfer.sourceWarehouse, transfer.destinationWarehouse]);
        }
        if (event.event_type === 'branch_return_transfer') {
          const transfer = handlerResult?.details?.sdkBranchReturnTransfer;
          if (transfer?.itemCode) void refreshFinishedGoodsStock([transfer.itemCode], 'after branch_return_transfer', [transfer.sourceWarehouse, transfer.destinationWarehouse]);
        }
      }

    } catch (err) {
      console.error(`  ❌ Failed: ${err.message}`);
      const reconciliationRequired = handlerCompleted || Boolean(err.postingOutcomeUnknown)
        || ['materials_issued', 'production_completed'].includes(event.event_type);

      if (event.event_type === 'dispatch_ibt_to_transit' && !reconciliationRequired) {
        await supabase
          .from('dispatch_orders')
          .update({
            ibt_transit_status: 'failed',
            ibt_transit_sage_response: { status: 'failed', message: err.message, failed_at: new Date().toISOString() },
            updated_at: new Date().toISOString(),
          })
          .eq('id', event.reference_id)
          .eq('ibt_transit_status', 'queued');
      }

      if (event.event_type === 'branch_return_transfer' && !reconciliationRequired) {
        await supabase
          .from('branch_return_transfers')
          .update({
            status: 'failed',
            sage_response: { status: 'failed', message: err.message, failed_at: new Date().toISOString() },
            updated_at: new Date().toISOString(),
          })
          .eq('id', event.reference_id)
          .eq('status', 'posting');
      }

      if (event.event_type === 'finished_goods_transfer_to_dispatch' && !reconciliationRequired) {
        const { error: transferUpdateError } = await supabase
          .from('finished_goods_transfers')
          .update({
            status: 'failed',
            sage_response: {
              status: 'failed',
              message: err.message,
              statusCode: err.statusCode || null,
              response: err.response || null,
              failed_at: new Date().toISOString(),
            },
            updated_at: new Date().toISOString(),
          })
          .eq('id', event.reference_id)
          .eq('status', 'pending');
        if (transferUpdateError) console.error(`  Failed to mark finished-goods transfer as failed in MES: ${transferUpdateError.message}`);
      }

      const { error: failureUpdateError } = await supabase
        .from('sync_log')
        .update({
          status:        'failed',
          message:       err.message,
          error_details: {
            message: err.message,
            stack: err.stack,
            statusCode: err.statusCode || null,
            response: err.response || null,
            postingOutcomeUnknown: reconciliationRequired,
          },
          last_failed_at: new Date().toISOString(),
          last_failure_message: err.message,
          last_failure_details: {
            message: err.message,
            statusCode: err.statusCode || null,
            response: err.response || null,
          },
          resolved_at: null,
          retry_count:   (event.retry_count || 0) + 1,
          next_retry_at: reconciliationRequired ? null : new Date(Date.now() + 5 * 60 * 1000).toISOString(),
          updated_at:    new Date().toISOString(),
        })
        .eq('id', event.id)
        .eq('status', 'processing');
      if (failureUpdateError) console.error(`  Failed to record event failure in MES: ${failureUpdateError.message}`);
    }
  }
  } finally {
    eventProcessingInProgress = false;
  }
}

async function preflightMfp010440Queue() {
  const { data: events, error } = await supabase.from('sync_log')
    .select('id,status,reference_type')
    .eq('reference_id', MFP010440_ORDER_ID)
    .eq('event_type', 'materials_issued')
    .limit(2);
  if (error) throw new Error(`MFP010440 queue read failed: ${error.message}`);
  if (events.length !== 1 || events[0].status !== 'pending' || events[0].reference_type !== 'production_orders') {
    const statuses = events.map((event) => event.status).join(', ') || 'none';
    throw new Error(`Expected exactly one pending MFP010440 material issue event with no prior issue events. Found: ${statuses}.`);
  }
  console.log(`[DRY RUN] MFP010440 pending material issue event: ${events[0].id}. No events claimed or changed.`);
}

async function recoverFailedManufacturingCompletion(event) {
  if (!event || event.event_type !== 'production_completed' || event.status !== 'failed') {
    throw new Error('Recovery requires a failed production_completed event.');
  }
  if (event.error_details?.postingOutcomeUnknown !== true) {
    throw new Error('Recovery is restricted to events with postingOutcomeUnknown = true.');
  }
  if (process.env.SAGE_NATIVE_MANUFACTURING_ENABLED !== 'true'
      || process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID !== event.reference_id) {
    throw new Error('Recovery requires native manufacturing enabled for the exact order ID; legacy path is blocked.');
  }
  const handlerResult = await handleBatchComplete(event, { recoverOnly: true });
  if (handlerResult?.details?.nativeManufacturing !== true || handlerResult?.sage_response?.status !== 'already-posted') {
    throw new Error('Recovery requires an independently verified already-posted native Sage receipt.');
  }
  const sageResult = handlerResult.sage_response;
  const { data: completedEvent, error: completionError } = await supabase.rpc('finalize_sage_manufacturing_completion', {
    p_order_id: event.reference_id,
    p_event_id: event.id,
    p_sage_result: { ...sageResult, status: 'posted', sdkStatus: sageResult.status },
  });
  if (completionError) throw new Error(`Sage receipt verified, but MES recovery failed: ${completionError.message}`);
  if (completedEvent?.id !== event.id || completedEvent.status !== 'success') {
    throw new Error('MES recovery did not confirm success for the claimed event. Reconcile manually.');
  }
  return completedEvent;
}

async function recoverScopedManufacturingCompletion() {
  if (process.env.SAGE_MANUFACTURING_RECOVERY_ENABLED !== 'true') {
    return { skipped: true };
  }
  if (DRY_RUN) {
    throw new Error('Scoped recovery cannot run in DRY_RUN mode.');
  }
  let hostname = '';
  try {
    hostname = new URL(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL).hostname;
  } catch {
    hostname = '';
  }
  if (hostname !== 'appyuqxetlphuxfybmus.supabase.co'
      || process.env.SAGE_EXPECTED_ENVIRONMENT !== 'UAT'
      || process.env.SAGE_EXPECTED_COMPANY_DATABASE !== 'Hyperfeeds UAT Bench 20261124') {
    throw new Error('Scoped recovery is restricted to Plant Control UAT (appyuqxetlphuxfybmus) and Hyperfeeds UAT Bench 20261124.');
  }
  const orderId = String(process.env.SAGE_MANUFACTURING_RECOVERY_ORDER_ID || '').trim();
  const eventId = String(process.env.SAGE_MANUFACTURING_RECOVERY_EVENT_ID || '').trim();
  if (!orderId || !eventId) {
    throw new Error('Scoped recovery requires SAGE_MANUFACTURING_RECOVERY_ORDER_ID and SAGE_MANUFACTURING_RECOVERY_EVENT_ID.');
  }
  if (ALLOWED_REFERENCE_IDS.length !== 1 || ALLOWED_REFERENCE_IDS[0] !== orderId) {
    throw new Error(`Scoped recovery requires BRIDGE_ALLOWED_REFERENCE_IDS to contain only ${orderId}.`);
  }
  if (process.env.SAGE_NATIVE_MANUFACTURING_ENABLED !== 'true'
      || process.env.SAGE_NATIVE_MANUFACTURING_ORDER_ID !== orderId) {
    throw new Error('Scoped recovery requires native manufacturing enabled for the exact allowlisted order.');
  }
  const { data: event, error } = await supabase
    .from('sync_log')
    .select('id, event_type, reference_id, reference_type, status, error_details')
    .eq('id', eventId)
    .eq('reference_id', orderId)
    .eq('event_type', 'production_completed')
    .eq('status', 'failed')
    .maybeSingle();
  if (error) throw new Error(`Failed to load scoped recovery event: ${error.message}`);
  if (!event) throw new Error(`Scoped recovery event ${eventId} for order ${orderId} was not found in failed status.`);
  return recoverFailedManufacturingCompletion(event);
}

async function startWorker() {
  const supabaseHost = new URL(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL).hostname;
  if (WRITE_EXPIRES_UTC && (!Number.isFinite(WRITE_EXPIRY_MS) || Date.now() >= WRITE_EXPIRY_MS - MIN_WRITE_WINDOW_MS)) {
    throw new Error('Sage write window must have at least five minutes remaining. No events claimed.');
  }
  if (MFP010440_PREFLIGHT && (
    !DRY_RUN ||
    supabaseHost !== 'appyuqxetlphuxfybmus.supabase.co' ||
    !ENFORCE_SAGE_IDENTITY ||
    process.env.SAGE_EXPECTED_ENVIRONMENT !== 'UAT' ||
    process.env.SAGE_EXPECTED_COMPANY_DATABASE !== 'Hyperfeeds 2026 UAT' ||
    ALLOWED_REFERENCE_IDS.length !== 1 ||
    ALLOWED_REFERENCE_IDS[0] !== MFP010440_ORDER_ID
  )) {
    throw new Error('MFP010440 preflight requires dry run, the UAT project, verified Sage UAT identity, and the exact order ID.');
  }
  if (ENFORCE_GRN_ONLY && (ALLOWED_EVENT_TYPES.size !== 1 || !ALLOWED_EVENT_TYPES.has('grn_confirmed'))) {
    throw new Error('Production GRN scope lock requires BRIDGE_ALLOWED_EVENT_TYPES=grn_confirmed');
  }

  console.log('==============================================');
  console.log(' PlantControl — HYPER MES Sage Pastel Bridge Worker');
  console.log(` Mode: ${DRY_RUN ? 'DRY RUN (safe — no Sage writes)' : 'WRITES ENABLED (target identity verified below)'}`);
  if (ALLOWED_REFERENCE_IDS.length) console.log(` Reference scope: ${ALLOWED_REFERENCE_IDS.join(', ')}`);
  console.log(` Poll interval: ${POLL_INTERVAL_MS / 1000}s`);
  console.log(` Event scope: ${ALLOWED_EVENT_TYPES.size > 0 ? [...ALLOWED_EVENT_TYPES].join(', ') : 'all supported Sage events'}`);
  console.log(` All stock refreshes: ${STOCK_REFRESH_DISABLED ? 'DISABLED' : 'allowed'}`);
  console.log(` Sage stock sync: ${STOCK_SYNC_ENABLED ? 'ENABLED' : 'DISABLED'}`);
  console.log(` Sage master sync: ${MASTER_SYNC_ENABLED ? `ENABLED (${MASTER_SYNC_INTERVAL_MS / (60 * 60 * 1000)}h; scope=${MASTER_SYNC_SCOPE_CONFIGURED ? 'configured' : 'missing, safe no-op'})` : 'DISABLED'}`);
  console.log(` Sage transporter sync: ${TRANSPORTER_SYNC_ENABLED ? `ENABLED (${TRANSPORTER_SYNC_INTERVAL_MS / (60 * 1000)}m; read-only Vendor lookup)` : 'DISABLED'}`);
  console.log(` Sage transport cost sync: ${TRANSPORT_COST_SYNC_ENABLED ? `ENABLED (${TRANSPORT_COST_SYNC_INTERVAL_MS / (60 * 1000)}m; read-only PostAP reconciliation)` : 'DISABLED'}`);
  console.log(` Sage CRM customer sync: ${CRM_CUSTOMER_SYNC_ENABLED ? `ENABLED (${CRM_CUSTOMER_SYNC_INTERVAL_MS / (60 * 60 * 1000)}h; incremental after first seed)` : 'DISABLED'}`);
  console.log('==============================================\n');
  console.log('Watching sync_log for pending events...');
  console.log('Idempotency check: ENABLED — no duplicate processing\n');

  // Initialise the Evolution SDK before claiming any event. This prevents a
  // fresh API process from accepting a bridge event before Sage is ready.
  try {
    const sdk = await verifySdkConnection();
    if (MFP010440_PREFLIGHT && sdk.writeMode !== 'Disabled') {
      throw new Error('MFP010440 preflight requires Sage SDK write mode Disabled.');
    }
  } catch (error) {
    console.error(`Sage SDK startup check failed: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  if (MFP010440_PREFLIGHT) {
    await preflightMfp010440Queue();
    return;
  }

  // Opening balances remain authoritative until live Sage reconciliation is approved.
  if (STOCK_SYNC_ENABLED && !DRY_RUN && !TARGETED_STOCK_SYNC_ONLY) {
    void refreshSageStock(undefined, 'startup reconciliation batch');
  }
  if (MASTER_SYNC_ENABLED && !DRY_RUN) {
    void refreshSageMasterData('startup catalogue refresh');
  }
  if (TRANSPORTER_SYNC_ENABLED && !DRY_RUN) {
    void refreshPendingTransporters('startup reconciliation');
  }
  if (TRANSPORT_COST_SYNC_ENABLED && !DRY_RUN) {
    void refreshSageTransportCosts('startup PostAP pull');
  }
  if (PRICE_LIST_SYNC_ENABLED && !DRY_RUN && !TARGETED_STOCK_SYNC_ONLY) {
    void refreshSagePriceLists('startup selling price pull');
  }

  if (supabaseHost === 'appyuqxetlphuxfybmus.supabase.co') {
    const { startAdaptiveQueuePolling } = require('./lib/adaptiveQueuePoller');
    console.log('UAT queue reads: active >=15s; idle up to 60s; database errors back off up to 5 minutes.');
    startAdaptiveQueuePolling(processPendingEvents, { intervalMs: POLL_INTERVAL_MS });
  } else {
    await processPendingEvents();
    setInterval(processPendingEvents, POLL_INTERVAL_MS);
  }
  if (STOCK_SYNC_ENABLED && !DRY_RUN && !TARGETED_STOCK_SYNC_ONLY) {
    setInterval(() => { refreshSageStock(undefined, 'scheduled refresh'); }, STOCK_SYNC_INTERVAL_MS);
  }
  if (MASTER_SYNC_ENABLED && !DRY_RUN) {
    setInterval(() => { refreshSageMasterData('scheduled catalogue refresh'); }, MASTER_SYNC_INTERVAL_MS);
  }
  if (TRANSPORTER_SYNC_ENABLED && !DRY_RUN) {
    setInterval(() => { refreshPendingTransporters('scheduled reconciliation'); }, TRANSPORTER_SYNC_INTERVAL_MS);
  }
  if (TRANSPORT_COST_SYNC_ENABLED && !DRY_RUN) {
    setInterval(() => { refreshSageTransportCosts('scheduled PostAP pull'); }, TRANSPORT_COST_SYNC_INTERVAL_MS);
  }
  if (CRM_CUSTOMER_SYNC_ENABLED && !DRY_RUN) {
    setInterval(() => { refreshCrmCustomers('scheduled incremental pull'); }, CRM_CUSTOMER_SYNC_INTERVAL_MS);
  }
  if (PRICE_LIST_SYNC_ENABLED && !DRY_RUN && !TARGETED_STOCK_SYNC_ONLY) {
    setInterval(() => { refreshSagePriceLists('scheduled selling price refresh'); }, PRICE_LIST_SYNC_INTERVAL_MS);
  }
}

process.on('SIGINT',  () => { console.log('\n📡 Shutting down...'); process.exit(0); });
process.on('SIGTERM', () => { console.log('\n📡 Shutting down...'); process.exit(0); });

startWorker().catch((error) => {
  console.error(`Bridge stopped: ${error.message}`);
  process.exitCode = 1;
});
