import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Landmark, Layers, Loader2, RefreshCw, RotateCcw, Search } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import {
  classifySageTransportRefGroups,
  sageTransportRefKey,
} from '../../lib/sageTransportRefClassification';

type HistoryRow = {
  id: string;
  supplier_account: string;
  transaction_date: string;
  transaction_type: 'APTx' | 'CBAP';
  description: string;
  reference: string;
  batch_reference: string;
  audit_number: string;
  debit: number;
  credit: number;
  outstanding_at_extract: number;
  sage_currency_id: number;
  posting_user: string;
  extracted_at: string;
};
type CashbookRow = {
  id: string;
  gl_account: string;
  transaction_date: string;
  transaction_type: string;
  reference: string;
  audit_number: string;
  description: string;
  debit: number;
  credit: number;
  net_amount: number;
  posting_user: string;
  extracted_at: string;
};
type SyncRun = {
  status: 'running' | 'success' | 'failed';
  finished_at: string | null;
  entry_count: number;
  message: string | null;
};
type ReconciliationException = { exception_type: string; severity: string; detail: string };

const FALLBACK_SUPPLIERS: Record<string, string> = {
  DUMB0001: 'Dumbarimwe Transport',
  LUBL0001: 'Lubline',
  LUL0001: 'Lulo Transport',
  PAR0001: 'Paraclete Investments',
  SEAR0001: 'Searchcraft Trading',
};

const amount = (value: number) =>
  Number(value || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function SageTransportHistory() {
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [cashbookRows, setCashbookRows] = useState<CashbookRow[]>([]);
  const [supplierMap, setSupplierMap] = useState<Record<string, string>>(FALLBACK_SUPPLIERS);
  const [account, setAccount] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'APTx' | 'CBAP' | 'CASHBOOK'>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [latestRun, setLatestRun] = useState<SyncRun | null>(null);
  const [exceptions, setExceptions] = useState<ReconciliationException[]>([]);

  const load = async () => {
    setLoading(true);
    const [result, runResult, exceptionResult, transportersResult, cashbookResult] = await Promise.all([
      supabase
        .from('inbound_transport_sage_history')
        .select('*')
        .eq('company_database', 'Hyperfeeds 2024')
        .gte('transaction_date', '2026-09-01')
        .order('transaction_date', { ascending: false })
        .order('audit_number')
        .range(0, 999),
      supabase
        .from('inbound_transport_sage_sync_runs')
        .select('status, finished_at, entry_count, message')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase.from('v_inbound_transport_sage_exceptions').select('exception_type, severity, detail').limit(100),
      supabase
        .from('inbound_transporters')
        .select('name, sage_supplier_account, transporter_code')
        .eq('is_active', true)
        .order('name'),
      supabase
        .from('inbound_transport_sage_cashbook_freight')
        .select('*')
        .gte('transaction_date', '2026-09-01')
        .order('transaction_date', { ascending: false })
        .limit(500),
    ]);

    if (!cashbookResult.error && cashbookResult.data) {
      setCashbookRows(cashbookResult.data as CashbookRow[]);
    }

    if (!transportersResult.error && transportersResult.data) {
      const nextMap: Record<string, string> = { ...FALLBACK_SUPPLIERS };
      transportersResult.data.forEach((t: any) => {
        const key = String(t.sage_supplier_account || '').trim().toUpperCase();
        if (key) nextMap[key] = t.name;
      });
      setSupplierMap(nextMap);
    }

    if (result.error) {
      setError('Sage history unavailable. Apply the verified transporter history migration and refresh.');
    } else {
      setRows((result.data || []) as HistoryRow[]);
      setLatestRun(runResult.error ? null : (runResult.data as SyncRun | null));
      setExceptions(exceptionResult.error ? [] : ((exceptionResult.data || []) as ReconciliationException[]));
      setError('');
    }
    setLoading(false);
  };

  useEffect(() => {
    void load();
  }, []);

  const filteredCashbook = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cashbookRows.filter((row) => {
      if (!q) return true;
      return (
        (row.reference || '').toLowerCase().includes(q) ||
        (row.audit_number || '').toLowerCase().includes(q) ||
        (row.description || '').toLowerCase().includes(q) ||
        (row.posting_user || '').toLowerCase().includes(q)
      );
    });
  }, [cashbookRows, search]);

  const filtered = useMemo(() => {
    if (typeFilter === 'CASHBOOK') return [];
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (account && row.supplier_account.toUpperCase() !== account.toUpperCase()) return false;
      if (typeFilter !== 'all' && row.transaction_type !== typeFilter) return false;
      if (!q) return true;
      return (
        row.supplier_account.toLowerCase().includes(q) ||
        (supplierMap[row.supplier_account] || '').toLowerCase().includes(q) ||
        (row.reference || '').toLowerCase().includes(q) ||
        (row.audit_number || '').toLowerCase().includes(q) ||
        (row.description || '').toLowerCase().includes(q) ||
        (row.posting_user || '').toLowerCase().includes(q)
      );
    });
  }, [rows, account, typeFilter, search, supplierMap]);

  const summaries = useMemo(() => {
    const currencies = new Map<number, { charges: number; payments: number; outstanding: number }>();
    filtered.forEach((row) => {
      const summary = currencies.get(row.sage_currency_id) || { charges: 0, payments: 0, outstanding: 0 };
      if (row.transaction_type === 'APTx') summary.charges += Number(row.credit) - Number(row.debit);
      if (row.transaction_type === 'CBAP') summary.payments += Number(row.debit) - Number(row.credit);
      summary.outstanding += Number(row.outstanding_at_extract);
      currencies.set(row.sage_currency_id, summary);
    });
    return [...currencies.entries()];
  }, [filtered]);

  const referenceClassifications = useMemo(
    () => classifySageTransportRefGroups(rows),
    [rows],
  );

  const extractedAt = rows[0]?.extracted_at;

  return (
    <section
      className="min-w-0 overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm"
      aria-label="Sage transporter history"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 bg-gradient-to-r from-[#0a192b] via-[#0e2339] to-[#0f3040] px-4 py-3 text-white">
        <div className="flex items-center gap-2.5">
          <Landmark className="h-4 w-4 text-teal-300" />
          <div>
            <h2 className="text-sm font-bold text-white">Sage PostAP Transport Ledger (Read-Only)</h2>
            <p className="text-[11px] text-slate-300/85">
              Hyperfeeds 2024 · Supplier charges (APTx) &amp; cashbook payments (CBAP) imported for audit reconciliation
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-white/10 p-0.5 text-[11px] font-bold">
            {(
              [
                { k: 'all', l: 'All AP' },
                { k: 'APTx', l: 'Charges' },
                { k: 'CBAP', l: 'Payments' },
                { k: 'CASHBOOK', l: `Cashbook Direct (${cashbookRows.length})` },
              ] as const
            ).map((t) => (
              <button
                key={t.k}
                type="button"
                onClick={() => setTypeFilter(t.k)}
                className={`rounded-md px-2 py-1 ${typeFilter === t.k ? 'bg-teal-400 text-slate-950' : 'text-slate-200 hover:text-white'}`}
              >
                {t.l}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter Sage transporter history"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-semibold text-white [&>option]:text-slate-900"
          >
            <option value="">All mapped transporters ({Object.keys(supplierMap).length})</option>
            {Object.entries(supplierMap)
              .sort((a, b) => a[1].localeCompare(b[1]))
              .map(([code, name]) => (
                <option key={code} value={code}>
                  {name} · {code}
                </option>
              ))}
          </select>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Ref, audit, user..."
              className="w-40 rounded-lg border border-white/15 bg-white/10 py-1.5 pl-8 pr-2.5 text-xs text-white placeholder:text-slate-400 focus:border-teal-400 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            title="Refresh imported history"
            className="rounded-lg border border-white/15 bg-white/10 p-1.5 text-white hover:bg-white/20 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="m-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
          {error}
        </p>
      ) : loading ? (
        <div role="status" className="flex justify-center p-10">
          <Loader2 className="h-5 w-5 animate-spin text-teal-700" />
        </div>
      ) : (
        <>
          <div
            className={`border-b px-4 py-2.5 text-xs font-medium ${
              latestRun?.status === 'failed'
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : latestRun?.status === 'success'
                  ? 'border-teal-200 bg-teal-50 text-teal-900'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
            }`}
          >
            {latestRun?.status === 'success'
              ? `Live Sage PostAP sync succeeded ${latestRun.finished_at ? new Date(latestRun.finished_at).toLocaleString() : ''} — ${latestRun.entry_count} entries checked.`
              : latestRun?.status === 'failed'
                ? `Sage PostAP sync needs attention: ${latestRun.message || 'Check bridge log.'}`
                : 'Automatic Sage PostAP sync is ready — enable SAGE_TRANSPORT_COST_SYNC_ENABLED=true on the Sage bridge server to pull live charges & payments every 15 minutes.'}
          </div>

          {exceptions.length > 0 && (
            <div className="border-b border-amber-200 bg-amber-50/70 px-4 py-2 text-xs text-amber-900">
              <strong>
                {exceptions.length} Sage reconciliation alert{exceptions.length === 1 ? '' : 's'}
              </strong>{' '}
              — payments remain unmatched until supplier, reference, audit number, and amount agree.
            </div>
          )}

          {summaries.map(([currency, summary]) => (
            <div key={currency} className="border-b border-slate-200 bg-[#e7eff7] px-4 py-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-slate-300/75 bg-white px-3 py-2">
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Imported Charges (Curr {currency})
                  </dt>
                  <dd className="mt-0.5 font-mono text-base font-extrabold text-slate-900">{amount(summary.charges)}</dd>
                </div>
                <div className="rounded-lg border border-teal-200 bg-white px-3 py-2">
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-teal-700">
                    Imported Sage Payments
                  </dt>
                  <dd className="mt-0.5 font-mono text-base font-extrabold text-teal-800">{amount(summary.payments)}</dd>
                </div>
                <div className="rounded-lg border border-slate-300/75 bg-white px-3 py-2">
                  <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Open on Extracted Entries
                  </dt>
                  <dd className="mt-0.5 font-mono text-base font-extrabold text-slate-800">{amount(summary.outstanding)}</dd>
                </div>
              </div>
            </div>
          ))}

          {typeFilter === 'CASHBOOK' ? (
            <div className="overflow-x-auto">
              <div className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
                <strong>Direct Cashbook Freight (`2300-DEB-2355`):</strong> Payments made straight out of cashbook bypassing Sage Supplier AP. Verify every entry without a GRV number immediately.
              </div>
              <table className="w-full text-xs">
                <thead className="border-b border-slate-200 bg-[#e6eef7] text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5">Date</th>
                    <th className="px-3 py-2.5">GL Account</th>
                    <th className="px-3 py-2.5">Description &amp; Control Signal</th>
                    <th className="px-3 py-2.5">Reference</th>
                    <th className="px-3 py-2.5">Audit #</th>
                    <th className="px-3 py-2.5 text-right">Net Paid</th>
                    <th className="px-3 py-2.5">Sage User</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/75">
                  {filteredCashbook.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        No direct cashbook freight rows synced yet. Run <code>node runTransportCostSync.js</code> on the Sage server after applying the cashbook migration.
                      </td>
                    </tr>
                  ) : (
                    filteredCashbook.map((row) => {
                      const hasGrv = /GRV\s*\d+/i.test(row.description || '');
                      return (
                        <tr key={row.id} className="odd:bg-[#f9fbfd] even:bg-[#eff5fb] hover:bg-amber-50/40">
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-600">{row.transaction_date}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono font-semibold text-slate-700">{row.gl_account}</td>
                          <td className="min-w-64 px-3 py-2.5">
                            <span className="block font-semibold text-slate-900">{row.description}</span>
                            {!hasGrv && Number(row.debit) - Number(row.credit) >= 50 ? (
                              <span className="mt-1 inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                                <AlertTriangle className="h-3 w-3" /> No GRV # — Verify Voucher
                              </span>
                            ) : (
                              <span className="mt-1 inline-flex rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                                Cashbook Bypass (No AP Vendor)
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono font-semibold text-slate-900">{row.reference || '—'}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-600">{row.audit_number || '—'}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-bold text-rose-800">
                            {amount(Number(row.debit || 0) - Number(row.credit || 0))}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-semibold text-slate-700">{row.posting_user || '—'}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="border-b border-slate-200 bg-[#e6eef7] text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  {[
                    'Date',
                    'Transporter',
                    'Entry / Description',
                    'Reference',
                    'Audit / Batch',
                    'Charges',
                    'Payments',
                    'Open',
                    'Sage User',
                  ].map((label) => (
                    <th key={label} className="whitespace-nowrap px-3 py-2.5">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/75">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-400">
                      No imported Sage entries match this filter.
                    </td>
                  </tr>
                ) : (
                  filtered.map((row) => {
                    const refClass = referenceClassifications.get(sageTransportRefKey(row));
                    const refBadgeToneClass =
                      refClass?.tone === 'rose'
                        ? 'bg-rose-100 text-rose-800 border border-rose-200'
                        : refClass?.tone === 'amber'
                          ? 'bg-amber-100 text-amber-800 border border-amber-200'
                          : refClass?.tone === 'sky'
                            ? 'bg-sky-100 text-sky-800 border border-sky-200'
                            : 'bg-slate-100 text-slate-600 border border-slate-200';
                    return (
                      <tr key={row.id} className="odd:bg-[#f9fbfd] even:bg-[#eff5fb] hover:bg-teal-50/50">
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-600">{row.transaction_date}</td>
                        <td className="px-3 py-2.5">
                          <p className="font-bold text-slate-900">
                            {supplierMap[row.supplier_account] || row.supplier_account}
                          </p>
                          <p className="font-mono text-[10.5px] text-slate-500">{row.supplier_account}</p>
                        </td>
                        <td className="min-w-52 px-3 py-2.5">
                          <span
                            className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              row.transaction_type === 'CBAP'
                                ? 'bg-teal-100 text-teal-800'
                                : 'bg-sky-100 text-sky-800'
                            }`}
                          >
                            {row.transaction_type === 'APTx' ? 'Charge (APTx)' : 'Payment (CBAP)'}
                          </span>
                          <p className="mt-1 text-slate-600">{row.description}</p>
                        </td>
                        <td className="px-3 py-2.5">
                          <p className="font-mono font-semibold text-slate-900">{row.reference || '—'}</p>
                          {refClass && (
                            <span
                              className={`mt-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold ${refBadgeToneClass}`}
                              title={refClass.detail}
                            >
                              {refClass.isAlert ? (
                                <AlertTriangle className="h-3 w-3" />
                              ) : refClass.kind === 'split_invoice' ? (
                                <Layers className="h-3 w-3" />
                              ) : (
                                <RotateCcw className="h-3 w-3" />
                              )}
                              {refClass.label}
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono">
                          <span className="font-semibold text-slate-800">{row.audit_number}</span>
                          {row.batch_reference && (
                            <p className="text-[10px] text-slate-500">{row.batch_reference}</p>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold text-slate-800">
                          {row.transaction_type === 'APTx' ? amount(Number(row.credit) - Number(row.debit)) : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-teal-800">
                          {row.transaction_type === 'CBAP' ? amount(Number(row.debit) - Number(row.credit)) : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-slate-600">
                          {amount(row.outstanding_at_extract)}
                        </td>
                        <td className="px-3 py-2.5 font-semibold text-slate-700">{row.posting_user || '—'}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          )}
          <p className="border-t border-slate-200 bg-[#e7eff7] px-4 py-2.5 text-[11px] text-slate-600">
            Latest Sage read: <strong>{extractedAt ? new Date(extractedAt).toLocaleString() : 'Not synced yet'}</strong> · Showing {filtered.length} of {rows.length} entries.
          </p>
        </>
      )}
    </section>
  );
}
