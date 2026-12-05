// chickBookingSyncAuto.js - Posts paid Chick Branch Bookings to Sage (Direct GRV or RM -> Branch IBT)
// and refreshes live Sage POS sales (Inv/OInv) against active chick bookings.

const { sdkJson } = require('./lib/sdkHttp');
const { sql, sageConfig, supabase, DRY_RUN } = require('./lib/db');

const DEFAULT_SDK_BASE_URL = 'http://127.0.0.1:5088';
const SDK_BASE_URL = (process.env.SAGE_SDK_API_BASE_URL || DEFAULT_SDK_BASE_URL).replace(/\/+$/, '');
const SDK_API_KEY = process.env.SAGE_SDK_API_KEY || process.env.HYPER_SAGE_API_KEY;
const CHICK_SAGE_WRITE_ENABLED = process.env.CHICK_SAGE_WRITE_ENABLED === 'true';
const DIRECT_GRV_BRANCHES = new Set(['BIN', 'BUL', 'GWE', 'AMT', 'RM']);
const CHICK_SKU_CODES = ['DOC', 'LDOC001', 'C4', 'DOC0002'];

function postSdkJson(urlString, body) {
  return sdkJson(urlString, { method: 'POST', apiKey: SDK_API_KEY, body, timeoutMs: 120000 });
}

async function resolveSupplier(supplierName) {
  const cleanName = String(supplierName || '').trim();
  if (cleanName) {
    const { data } = await supabase
      .from('suppliers')
      .select('code, sage_code, name')
      .ilike('name', `%${cleanName}%`)
      .limit(1)
      .maybeSingle();
    if (data) {
      return {
        code: (data.sage_code || data.code || '').trim() || (cleanName.toLowerCase().includes('hukuru') ? 'HUK001' : 'IRV001'),
        name: data.name || cleanName,
      };
    }
  }
  return {
    code: cleanName.toLowerCase().includes('hukuru') ? 'HUK001' : 'IRV001',
    name: cleanName || 'Irvines',
  };
}

async function handleChickBookingSageSync(event) {
  console.log('\n  -> Chick Booking Sage Sync (GRV / WIBT)');
  if (!CHICK_SAGE_WRITE_ENABLED) {
    console.log('  ⏸️  Chick Sage write operations are disabled (CHICK_SAGE_WRITE_ENABLED != true)');
    if (event?.reference_id) {
      await supabase
        .from('chick_branch_bookings')
        .update({
          sage_sync_status: 'not_queued',
          sage_sync_error: 'Chick Sage writes disabled (read-only mode)',
          updated_at: new Date().toISOString(),
        })
        .eq('id', event.reference_id);
    }
    return {
      message: 'Skipped: Chick Sage write operations are disabled (read-only mode)',
      details: { writeEnabled: false, referenceId: event?.reference_id || null },
    };
  }
  if (!SDK_API_KEY) throw new Error('Missing SAGE_SDK_API_KEY or HYPER_SAGE_API_KEY');

  const bookingId = event.reference_id;
  const { data: booking, error } = await supabase
    .from('chick_branch_bookings')
    .select('*')
    .eq('id', bookingId)
    .single();

  if (error || !booking) throw new Error(`Chick booking not found: ${bookingId}`);
  if (booking.status === 'cancelled') throw new Error(`Chick booking ${bookingId} is cancelled`);
  if (!booking.paid_confirmed) throw new Error(`Chick booking for ${booking.branch_code} is not paid-confirmed yet`);

  const qty = Number(booking.booked_qty || 0);
  if (!Number.isFinite(qty) || qty <= 0) throw new Error(`Invalid booked_qty: ${booking.booked_qty}`);

  const branchCode = String(booking.branch_code || '').trim().toUpperCase();
  const skuCode = String(booking.sku_code || 'DOC').trim().toUpperCase();
  const isDirect = DIRECT_GRV_BRANCHES.has(branchCode);
  const sageRoute = isDirect ? 'DIRECT_GRV' : 'CENTRAL_IBT';
  const targetGrvWhse = isDirect ? branchCode : 'RM';
  const unitCost = Number(booking.unit_cost_usd || 0.814);
  const supplier = await resolveSupplier(booking.supplier_name);
  const bookingRef = `CHK-${branchCode}-${String(booking.weekending_date || '').replace(/-/g, '')}-${String(booking.id).slice(0, 6).toUpperCase()}`;

  try {
    let grvNumber = booking.sage_grv_number || null;
    let ibtReference = booking.sage_ibt_reference || null;

    if (!grvNumber) {
      const grvBody = {
        reference: bookingRef,
        supplierCode: supplier.code,
        supplierName: supplier.name,
        supplierInvoiceNo: booking.payment_ref || bookingRef,
        supplierDeliveryNoteNo: booking.payment_ref || '',
        warehouse: targetGrvWhse,
        receivedDate: new Date().toISOString().slice(0, 10),
        userName: (booking.requested_by_name || 'PlantControl').substring(0, 50),
        lines: [
          {
            itemCode: skuCode,
            description: `${skuCode} Chicks (${supplier.name})`.substring(0, 100),
            quantity: qty,
            unitCost,
            warehouse: targetGrvWhse,
            lotNumber: booking.weekending_date || '',
          },
        ],
        confirmPost: true,
      };

      console.log(`  Posting Chick GRV: ${qty} x ${skuCode} into ${targetGrvWhse} (${supplier.name})`);
      if (DRY_RUN) {
        return {
          dryRun: true,
          message: `DRY RUN: ${bookingRef} would post GRV (${targetGrvWhse})${isDirect ? '' : ` + WIBT (RM -> ${branchCode})`}`,
          details: { grvBody },
        };
      }

      const grvResult = await postSdkJson(`${SDK_BASE_URL}/api/v1/goods-receipts/post`, grvBody);
      grvNumber = grvResult.grvNumber || grvResult.goodsReceipt?.grvNumber || grvResult.documentNumber || bookingRef;

      await supabase
        .from('chick_branch_bookings')
        .update({
          sage_route: sageRoute,
          sage_grv_number: grvNumber,
          updated_at: new Date().toISOString(),
        })
        .eq('id', booking.id);
    }

    if (!isDirect && !ibtReference) {
      const ibtBody = {
        itemCode: skuCode,
        fromWarehouse: 'RM',
        toWarehouse: branchCode,
        quantity: qty,
        reference: bookingRef,
        reference2: `Chick IBT ${grvNumber || ''}`.trim().substring(0, 50),
        confirmPost: true,
      };

      console.log(`  Posting Chick WIBT: ${qty} x ${skuCode} RM -> ${branchCode}`);
      const ibtResult = await postSdkJson(`${SDK_BASE_URL}/api/v1/warehouse-transfers/post`, ibtBody);
      ibtReference = ibtResult.transferNumber || ibtResult.reference || bookingRef;
    }

    await supabase
      .from('chick_branch_bookings')
      .update({
        sage_sync_status: 'posted',
        sage_route: sageRoute,
        sage_grv_number: grvNumber,
        sage_ibt_reference: ibtReference,
        sage_sync_error: null,
        sage_synced_at: new Date().toISOString(),
        status: booking.status === 'pending_payment' ? 'confirmed' : booking.status,
        updated_at: new Date().toISOString(),
      })
      .eq('id', booking.id);

    return {
      message: isDirect
        ? `Posted Direct Chick GRV ${grvNumber} (${qty} x ${skuCode} -> ${branchCode})`
        : `Posted Chick GRV ${grvNumber} (RM) + WIBT ${ibtReference} (RM -> ${branchCode})`,
      details: { sageRoute, grvNumber, ibtReference, qty, skuCode, branchCode },
    };
  } catch (err) {
    await supabase
      .from('chick_branch_bookings')
      .update({
        sage_sync_status: 'failed',
        sage_route: sageRoute,
        sage_sync_error: err.message,
        updated_at: new Date().toISOString(),
      })
      .eq('id', booking.id);
    throw err;
  }
}

async function handleChickSalesRefresh() {
  console.log('\n  -> Refreshing Live Sage Chick POS Sales (PostST)');
  const { data: activeBookings, error } = await supabase
    .from('chick_branch_bookings')
    .select('id, weekending_date, branch_code, sku_code')
    .neq('status', 'cancelled')
    .order('weekending_date', { ascending: false })
    .limit(200);

  if (error) throw new Error(`Failed loading chick bookings: ${error.message}`);
  if (!activeBookings || activeBookings.length === 0) {
    return { message: 'No active chick bookings to reconcile against Sage POS sales', details: { updated: 0 } };
  }

  let pool;
  try {
    pool = await sql.connect(sageConfig);
    const res = await pool.request().query(`
      SELECT
        UPPER(LTRIM(RTRIM(w.Code))) AS WhseCode,
        UPPER(LTRIM(RTRIM(s.Code))) AS ItemCode,
        CONVERT(varchar(10), p.TxDate, 23) AS TxDate,
        SUM(CASE WHEN p.Quantity > 0 THEN p.Quantity ELSE 0 END) AS SoldQty
      FROM dbo.PostST p
      INNER JOIN dbo.StkItem s ON s.StockLink = p.AccountLink
      INNER JOIN dbo.WhseMst w ON w.WhseLink = p.WarehouseID
      WHERE UPPER(LTRIM(RTRIM(s.Code))) IN (${CHICK_SKU_CODES.map((c) => `'${c}'`).join(',')})
        AND p.Id IN ('Inv', 'OInv')
        AND p.TxDate >= DATEADD(day, -45, GETDATE())
      GROUP BY UPPER(LTRIM(RTRIM(w.Code))), UPPER(LTRIM(RTRIM(s.Code))), CONVERT(varchar(10), p.TxDate, 23)
    `);

    const rows = res.recordset || [];
    let updatedCount = 0;

    for (const b of activeBookings) {
      const weDate = new Date(`${b.weekending_date}T00:00:00`);
      const startDate = new Date(weDate);
      startDate.setDate(weDate.getDate() - 6);
      const endDate = new Date(weDate);
      endDate.setDate(weDate.getDate() + 1);
      const startIso = startDate.toISOString().slice(0, 10);
      const endIso = endDate.toISOString().slice(0, 10);

      const branchCode = String(b.branch_code || '').trim().toUpperCase();
      const skuCode = String(b.sku_code || 'DOC').trim().toUpperCase();

      const totalSold = rows
        .filter((r) => r.WhseCode === branchCode && r.ItemCode === skuCode && r.TxDate >= startIso && r.TxDate <= endIso)
        .reduce((sum, r) => sum + Number(r.SoldQty || 0), 0);

      const { error: updErr } = await supabase
        .from('chick_branch_bookings')
        .update({
          sold_qty: Math.round(totalSold),
          sage_sales_synced_at: new Date().toISOString(),
        })
        .eq('id', b.id);

      if (!updErr) updatedCount += 1;
    }

    return {
      message: `Synced Sage POS chick sales for ${updatedCount} booking(s)`,
      details: { updated: updatedCount, sageRowsScanned: rows.length },
    };
  } finally {
    if (pool) await pool.close().catch(() => {});
  }
}

module.exports = { handleChickBookingSageSync, handleChickSalesRefresh };
