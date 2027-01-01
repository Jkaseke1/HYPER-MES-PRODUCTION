// quotationSyncAuto.js - Logs approved PlantControl Quotations to Sage 200 Evolution
// strictly as Unprocessed Quotations (SalesOrderQuotation: DocType = 4, DocState = 2).
// Never converts quotes into orders/invoices and causes zero stock or GL movement.

const { sdkJson } = require('./lib/sdkHttp');
const { supabase, DRY_RUN } = require('./lib/db');

const DEFAULT_SDK_BASE_URL = 'http://127.0.0.1:5090';
const SDK_BASE_URL = (process.env.SAGE_SDK_API_BASE_URL || DEFAULT_SDK_BASE_URL).replace(/\/+$/, '');
const SDK_API_KEY = process.env.SAGE_SDK_API_KEY || process.env.HYPER_SAGE_API_KEY;
const DEFAULT_WAREHOUSE = (process.env.SAGE_DEFAULT_QUOTE_WAREHOUSE || 'DEB').trim().toUpperCase();

function postSdkJson(urlString, body) {
  return sdkJson(urlString, { method: 'POST', apiKey: SDK_API_KEY, body, timeoutMs: 120000 });
}

async function resolveWarehouseCode(branchId) {
  if (!branchId) return DEFAULT_WAREHOUSE;
  try {
    const { data } = await supabase
      .from('branches')
      .select('sage_warehouse_code, code')
      .eq('id', branchId)
      .maybeSingle();
    const wh = String(data?.sage_warehouse_code || '').trim().toUpperCase();
    return wh || DEFAULT_WAREHOUSE;
  } catch {
    return DEFAULT_WAREHOUSE;
  }
}

function buildQuotePayload(quote, warehouseCode, confirmPost) {
  const lines = Array.isArray(quote.lines) ? quote.lines : [];
  return {
    quoteNumber: String(quote.quote_number || '').trim(),
    accountCode: String(quote.account_code || 'GRA0001').trim(),
    customerName: String(quote.customer_name || '').trim(),
    customerPhone: String(quote.customer_phone || '').trim(),
    customerVatNumber: String(quote.customer_vat_number || '').trim(),
    customerBpNumber: String(quote.customer_bp_number || '').trim(),
    shipTo: String(quote.ship_to || quote.customer_name || '').trim(),
    quoteDate: quote.quote_date || new Date().toISOString().slice(0, 10),
    validUntil: quote.valid_until || null,
    orderReference: String(quote.order_reference || '').trim(),
    currency: String(quote.currency || 'USD').trim().toUpperCase(),
    exchangeRate: 0,
    warehouseCode,
    repName: String(quote.rep_name || '').trim(),
    notes: String(quote.notes || '').trim(),
    confirmPost: Boolean(confirmPost),
    lines: lines
      .map((line) => ({
        itemCode: String(line?.item_code || '').trim(),
        description: String(line?.description || '').trim(),
        quantity: Number(line?.quantity || 0),
        unitPrice: Number(line?.unit_price || 0),
        discountPct: Number(line?.discount_pct || 0),
        vatPct: Number(line?.vat_pct || 0),
        isCustom: Boolean(line?.is_custom),
      }))
      .filter((line) => Number.isFinite(line.quantity) && line.quantity > 0),
  };
}

async function handleQuotationSyncToSage(event) {
  console.log('\n  -> CRM Quotation Sync to Sage Evolution (Unprocessed Quote SOQ)');
  if (!SDK_API_KEY) throw new Error('Missing SAGE_SDK_API_KEY or HYPER_SAGE_API_KEY');

  const quoteId = event.reference_id;
  const { data: quote, error } = await supabase
    .from('crm_quotations')
    .select('*')
    .eq('id', quoteId)
    .single();

  if (error || !quote) throw new Error(`Quotation not found: ${quoteId}`);
  if (quote.status !== 'approved' && quote.status !== 'converted') {
    throw new Error(`Quotation ${quote.quote_number} is not approved yet (status: ${quote.status}).`);
  }

  if (quote.sage_sync_status === 'synced' && quote.sage_quote_number) {
    return {
      message: `Quotation ${quote.quote_number} already synced as Sage ${quote.sage_quote_number}.`,
      sage_response: quote.sage_sync_response || { status: 'already-exists', sageQuoteNumber: quote.sage_quote_number },
      details: { quoteNumber: quote.quote_number, sageQuoteNumber: quote.sage_quote_number, skipped: true },
    };
  }

  const warehouseCode = await resolveWarehouseCode(quote.branch_id);
  const validatePayload = buildQuotePayload(quote, warehouseCode, false);
  if (!validatePayload.lines.length) {
    throw new Error(`Quotation ${quote.quote_number} has no valid positive-quantity lines.`);
  }

  try {
    console.log(`  Validating Sage Quote: ${quote.quote_number} (${validatePayload.lines.length} line(s), ${validatePayload.currency}, WH=${warehouseCode})`);
    const validation = await postSdkJson(`${SDK_BASE_URL}/api/v1/crm/quotations/validate`, validatePayload);

    if (validation?.status === 'already-exists' && validation?.sageQuoteNumber) {
      await supabase
        .from('crm_quotations')
        .update({
          sage_quote_id: validation.sageQuoteId || null,
          sage_quote_number: validation.sageQuoteNumber,
          sage_sync_status: 'synced',
          sage_sync_message: validation.message || `Already exists in Sage as ${validation.sageQuoteNumber}`,
          sage_synced_at: new Date().toISOString(),
          sage_sync_response: validation,
          updated_at: new Date().toISOString(),
        })
        .eq('id', quote.id);

      return {
        message: `Linked existing Sage Quote ${validation.sageQuoteNumber} for ${quote.quote_number}.`,
        sage_response: validation,
        details: { quoteNumber: quote.quote_number, sageQuoteNumber: validation.sageQuoteNumber, alreadyExists: true },
      };
    }

    if (DRY_RUN) {
      return {
        dryRun: true,
        message: `DRY RUN: ${quote.quote_number} validated cleanly against Sage (${validation?.sageQuoteNumber || 'rolled back'}).`,
        sage_response: validation,
        details: { quoteNumber: quote.quote_number, warehouseCode },
      };
    }

    const postPayload = buildQuotePayload(quote, warehouseCode, true);
    console.log(`  Saving Unprocessed Sage Quote: ${quote.quote_number} -> Sage SOQ...`);
    const posted = await postSdkJson(`${SDK_BASE_URL}/api/v1/crm/quotations/post`, postPayload);
    const sageQuoteNumber = posted?.sageQuoteNumber || null;

    if (!sageQuoteNumber && posted?.status !== 'posted' && posted?.status !== 'already-exists') {
      throw new Error(posted?.message || `Unexpected Sage response for quotation ${quote.quote_number}.`);
    }

    await supabase
      .from('crm_quotations')
      .update({
        sage_quote_id: posted.sageQuoteId || null,
        sage_quote_number: sageQuoteNumber,
        sage_sync_status: 'synced',
        sage_sync_message: posted.message || `Saved in Sage as ${sageQuoteNumber}`,
        sage_synced_at: new Date().toISOString(),
        sage_sync_response: posted,
        updated_at: new Date().toISOString(),
      })
      .eq('id', quote.id);

    return {
      message: `Saved ${quote.quote_number} in Sage as ${sageQuoteNumber} (Unprocessed Quotation)`,
      sage_response: posted,
      details: {
        quoteNumber: quote.quote_number,
        sageQuoteId: posted.sageQuoteId || null,
        sageQuoteNumber,
        customerAccount: posted.customerAccount || null,
        warehouse: posted.warehouse || warehouseCode,
        currency: posted.currency || validatePayload.currency,
        lineCount: posted.lineCount || validatePayload.lines.length,
        customLineCount: posted.customLineCount || 0,
        poaLineCount: posted.poaLineCount || 0,
      },
    };
  } catch (err) {
    const errMsg = String(err?.message || 'Sage quotation sync failed').slice(0, 500);
    await supabase
      .from('crm_quotations')
      .update({
        sage_sync_status: 'failed',
        sage_sync_message: errMsg,
        updated_at: new Date().toISOString(),
      })
      .eq('id', quote.id);
    throw err;
  }
}

module.exports = { handleQuotationSyncToSage };
