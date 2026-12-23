import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, ShieldAlert } from 'lucide-react';
import { supabase } from '../../lib/supabase';

type ExceptionRow = {
  exception_type: string;
  severity: 'high' | 'review';
  grn_number: string | null;
  ticket_no: string | null;
  transporter_name: string | null;
  claim_number: string | null;
  expected_amount: number | null;
  sage_charge_amount: number | null;
  sage_paid_amount: number | null;
  detail: string;
  action: string;
  sage_transaction_date: string | null;
  sage_reference: string | null;
  sage_audit_number: string | null;
  sage_posting_user: string | null;
};

const number = (value: number | null) =>
  value == null ? '—' : Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function TransportExceptionsPanel({
  onCountChange,
}: {
  onCountChange?: (total: number, high: number) => void;
}) {
  const [rows, setRows] = useState<ExceptionRow[]>([]);
  const [filter, setFilter] = useState<'all' | 'high' | 'unmatched_payment' | 'cashbook' | 'missing_doc'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    const { data, error: queryError } = await supabase
      .from('v_inbound_transport_exceptions')
      .select('*')
      .limit(250);
    if (queryError) {
      setError('Transport exception monitoring is unavailable until its migration is applied.');
      setRows([]);
      onCountChange?.(0, 0);
    } else {
      const list = (data || []) as ExceptionRow[];
      setRows(list);
      setError('');
      onCountChange?.(list.length, list.filter((r) => r.severity === 'high').length);
    }
    setLoading(false);
  };

  useEffect(() => {
    void load();
  }, []);

  const high = useMemo(() => rows.filter((row) => row.severity === 'high').length, [rows]);
  const unmatchedPayments = useMemo(
    () => rows.filter((row) => row.exception_type === 'sage_payment_unmatched').length,
    [rows]
  );
  const cashbookDirect = useMemo(
    () => rows.filter((row) => row.exception_type.startsWith('sage_cashbook_freight')).length,
    [rows]
  );

  const filteredRows = useMemo(() => {
    if (filter === 'high') return rows.filter((r) => r.severity === 'high');
    if (filter === 'unmatched_payment') return rows.filter((r) => r.exception_type === 'sage_payment_unmatched');
    if (filter === 'cashbook') return rows.filter((r) => r.exception_type.startsWith('sage_cashbook_freight'));
    if (filter === 'missing_doc') return rows.filter((r) => r.exception_type === 'claim_missing_supporting_document');
    return rows;
  }, [rows, filter]);

  return (
    <section
      className="overflow-hidden rounded-xl border border-slate-300/85 bg-[#f7fafd] shadow-sm"
      aria-label="Transport exceptions"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-amber-400/90 bg-gradient-to-r from-[#0a192b] via-[#102238] to-[#1a2940] px-4 py-3 text-white">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-amber-400/40 bg-amber-500/20 text-amber-300">
            <ShieldAlert className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-bold text-white">Suspicious Activity &amp; Control Exceptions</h2>
            <p className="text-[11px] text-slate-300/85">
              Independent audit signals across Weighbridge, GRN, expected freight, and Sage PostAP payments (including Sage posting user)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-white/10 p-0.5 text-[11px] font-bold">
            {(
              [
                { k: 'all', l: `All (${rows.length})` },
                { k: 'high', l: `High Risk (${high})` },
                { k: 'unmatched_payment', l: `Unmatched AP (${unmatchedPayments})` },
                { k: 'cashbook', l: `Cashbook Direct (${cashbookDirect})` },
                { k: 'missing_doc', l: 'Missing Docs' },
              ] as const
            ).map((f) => (
              <button
                key={f.k}
                type="button"
                onClick={() => setFilter(f.k)}
                className={`rounded-md px-2 py-1 ${
                  filter === f.k ? 'bg-amber-400 text-slate-950' : 'text-slate-200 hover:text-white'
                }`}
              >
                {f.l}
              </button>
            ))}
          </div>

          <button
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-white/20 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="m-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
          {error}
        </p>
      ) : loading ? (
        <div className="flex justify-center p-10">
          <Loader2 className="h-5 w-5 animate-spin text-teal-700" />
        </div>
      ) : (
        <>
          <div className="grid gap-3 border-b border-slate-200 bg-[#e7eff7] p-3 sm:grid-cols-3">
            <div className="rounded-lg border border-slate-300/75 bg-white px-4 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Items Requiring Review</p>
              <p className="mt-0.5 font-mono text-xl font-extrabold text-slate-900">{rows.length}</p>
            </div>
            <div className="rounded-lg border border-rose-200 bg-white px-4 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-rose-700">High-Priority Control Gaps</p>
              <p className="mt-0.5 font-mono text-xl font-extrabold text-rose-700">{high}</p>
            </div>
            <div className="rounded-lg border border-amber-200 bg-white px-4 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-amber-800">Unmatched Sage Payments</p>
              <p className="mt-0.5 font-mono text-xl font-extrabold text-amber-800">{unmatchedPayments}</p>
            </div>
          </div>

          {filteredRows.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-14 text-sm font-semibold text-emerald-700">
              <CheckCircle2 className="h-5 w-5" /> No active exceptions in this filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="border-b border-slate-200 bg-[#e6eef7] text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5">Priority</th>
                    <th className="px-3 py-2.5">Delivery Evidence</th>
                    <th className="px-3 py-2.5">Transporter</th>
                    <th className="px-3 py-2.5 text-right">Expected</th>
                    <th className="px-3 py-2.5 text-right">Sage Charge</th>
                    <th className="px-3 py-2.5 text-right">Sage Paid</th>
                    <th className="px-3 py-2.5">Sage Payment Evidence</th>
                    <th className="px-3 py-2.5">Required Review</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {filteredRows.map((row, index) => (
                    <tr
                      key={`${row.exception_type}-${row.claim_number || row.ticket_no || row.sage_audit_number || index}`}
                      className="odd:bg-[#f9fbfd] even:bg-[#eff5fb] align-top hover:bg-amber-50/40"
                    >
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                            row.severity === 'high'
                              ? 'border-rose-200 bg-rose-50 text-rose-700'
                              : 'border-amber-200 bg-amber-50 text-amber-800'
                          }`}
                        >
                          <AlertTriangle className="h-3 w-3" />
                          {row.severity === 'high' ? 'High Risk' : 'Review'}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <p className="font-mono font-bold text-slate-900">{row.claim_number || 'No claim'}</p>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {row.ticket_no || 'No ticket'} · {row.grn_number || 'No GRN'}
                        </p>
                      </td>
                      <td className="px-3 py-2.5 font-semibold text-slate-800">
                        {row.transporter_name || 'Not recorded'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-slate-900">
                        {number(row.expected_amount)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                        {number(row.sage_charge_amount)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-teal-800">
                        {number(row.sage_paid_amount)}
                      </td>
                      <td className="min-w-48 px-3 py-2.5 text-[11px] text-slate-700">
                        {row.sage_audit_number ? (
                          <>
                            <p className="font-mono font-bold text-slate-900">
                              {row.sage_reference || 'No ref'} / {row.sage_audit_number}
                            </p>
                            <p className="mt-0.5 text-slate-500">
                              {row.sage_transaction_date || 'No date'} · Sage user:{' '}
                              <strong className="text-rose-700">{row.sage_posting_user || 'Unknown'}</strong>
                            </p>
                          </>
                        ) : (
                          <span className="text-slate-400">No payment entry</span>
                        )}
                      </td>
                      <td className="min-w-72 px-3 py-2.5">
                        <p className="text-slate-800">{row.detail}</p>
                        <p className="mt-1 font-bold text-teal-800">{row.action}</p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
