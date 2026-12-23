// Read-only Sage Cashbook Freight audit synchronizer (GL 2300-DEB-2355).
// Pulls direct cashbook (CB) payouts posted to FREIGHT AND SHIPPING COSTS-DERBYSHIRE-OTHER
// so payments that bypass Supplier AP (PostAP) cannot hide from PlantControl audit controls.
// Strictly SELECT-only against Sage; never writes to Sage.

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
require('dotenv').config({ path: path.join(__dirname, '..', 'sage-sdk-api', '.env') });

const sql = require('mssql');
const { supabase } = require('./lib/db');

const GL_ACCOUNT = (process.env.SAGE_FREIGHT_GL_ACCOUNT || '2300-DEB-2355').trim();
const LOOKBACK_DAYS = Math.max(1, Math.min(180, Number(process.env.SAGE_TRANSPORT_COST_SYNC_LOOKBACK_DAYS || 120)));

async function syncSageFreightCashbook() {
  const database = process.env.SAGE_DATABASE || process.env.HYPER_SAGE_COMPANY_DATABASE;
  const user = process.env.SAGE_USER || process.env.HYPER_SAGE_SQL_USERNAME;
  const password = process.env.SAGE_PASSWORD || process.env.HYPER_SAGE_SQL_PASSWORD;
  const server = process.env.SAGE_SERVER || process.env.HYPER_SAGE_SERVER || 'localhost';
  const port = Number(process.env.SAGE_PORT || 1433);

  if (!database || !user || !password) {
    return { skipped: true, reason: 'Missing SAGE_DATABASE / SAGE_USER / SAGE_PASSWORD in bridge .env' };
  }

  const fromDate = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const pool = await sql.connect({
    server,
    port,
    database,
    user,
    password,
    options: { encrypt: false, trustServerCertificate: true, enableArithAbort: true },
  });

  try {
    const result = await pool
      .request()
      .input('glAccount', sql.VarChar(60), GL_ACCOUNT)
      .input('fromDate', sql.Date, fromDate)
      .query(`
        SELECT
          g.AutoIdx,
          CONVERT(varchar(10), g.TxDate, 23) AS TransactionDate,
          LTRIM(RTRIM(g.Id)) AS TransactionType,
          LTRIM(RTRIM(COALESCE(g.Reference, ''))) AS Reference,
          LTRIM(RTRIM(COALESCE(g.cAuditNumber, ''))) AS AuditNumber,
          LTRIM(RTRIM(COALESCE(g.Description, ''))) AS Description,
          COALESCE(g.Debit, 0) AS Debit,
          COALESCE(g.Credit, 0) AS Credit,
          LTRIM(RTRIM(COALESCE(g.UserName, ''))) AS UserName
        FROM dbo.PostGL g
        INNER JOIN dbo.Accounts a ON a.AccountLink = g.AccountLink
        WHERE a.Master_Sub_Account = @glAccount
          AND g.Id = 'CB'
          AND g.TxDate >= @fromDate
        ORDER BY g.TxDate DESC, g.AutoIdx DESC
      `);

    const now = new Date().toISOString();
    const rows = (result.recordset || []).map((r) => ({
      company_database: database,
      gl_account: GL_ACCOUNT,
      sage_auto_index: Number(r.AutoIdx),
      transaction_date: r.TransactionDate,
      transaction_type: r.TransactionType || 'CB',
      reference: r.Reference || '',
      audit_number: r.AuditNumber || '',
      description: r.Description || '',
      debit: Number(r.Debit || 0),
      credit: Number(r.Credit || 0),
      posting_user: r.UserName || '',
      extracted_at: now,
      imported_at: now,
    }));

    for (let i = 0; i < rows.length; i += 100) {
      const { error } = await supabase
        .from('inbound_transport_sage_cashbook_freight')
        .upsert(rows.slice(i, i + 100), { onConflict: 'company_database,sage_auto_index' });
      if (error) throw new Error(`Failed upserting cashbook freight rows: ${error.message}`);
    }

    return { skipped: false, glAccount: GL_ACCOUNT, fromDate, entries: rows.length };
  } finally {
    await pool.close();
  }
}

module.exports = { syncSageFreightCashbook };
