import { useMemo, useState } from 'react';
import { CheckCircle2, Link2, Loader2, ReceiptText, Sparkles, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';

export type SageHistoryEntry = {
  id: string;
  supplier_account: string;
  transaction_type: 'APTx' | 'CBAP';
  reference: string;
  audit_number: string;
  description: string;
  transaction_date: string;
  debit: number;
  credit: number;
};
export type SageAllocation = { claim_id: string; sage_history_id: string; allocated_amount: number };
export type ClaimReconciliation = {
  claim_id: string;
  charge_allocated: number;
  payment_allocated: number;
  outstanding_amount: number;
  charge_evidence: string | null;
  payment_evidence: string | null;
  reconciliation_status: 'awaiting_sage_charge' | 'awaiting_payment' | 'part_paid' | 'paid';
};

type Props = {
  claim: {
    id: string;
    claim_number: string;
    calculated_amount: number;
    currency_code: string;
    invoice_number: string | null;
    waybill_reference: string | null;
    inbound_transporters?: { name: string; sage_supplier_account?: string | null };
  };
  evidence: { ticketNo?: string; grnNumber?: string; manualGrvNumber?: string | null };
  reconciliation?: ClaimReconciliation;
  entries: SageHistoryEntry[];
  chargeAllocations: SageAllocation[];
  paymentAllocations: SageAllocation[];
  onClose: () => void;
  onSaved: () => Promise<void>;
};

const amount = (value: number) =>
  Number(value || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ledgerAmount = (entry: SageHistoryEntry) =>
  entry.transaction_type === 'APTx'
    ? Number(entry.credit) - Number(entry.debit)
    : Number(entry.debit) - Number(entry.credit);

export default function TransportClaimReconciliationDialog({
  claim,
  evidence,
  reconciliation,
  entries,
  chargeAllocations,
  paymentAllocations,
  onClose,
  onSaved,
}: Props) {
  const [entryId, setEntryId] = useState('');
  const [allocation, setAllocation] = useState('');
  const [mode, setMode] = useState<'APTx' | 'CBAP'>(
    Number(reconciliation?.charge_allocated || 0) > 0 && Number(reconciliation?.payment_allocated || 0) < Number(claim.calculated_amount || 0)
      ? 'CBAP'
      : 'APTx'
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const supplier = claim.inbound_transporters?.sage_supplier_account?.trim().toUpperCase();
  const total = Number(claim.calculated_amount || 0);
  const selectedAllocations = mode === 'APTx' ? chargeAllocations : paymentAllocations;

  const usedFor = (historyId: string) =>
    selectedAllocations
      .filter((item) => item.sage_history_id === historyId)
      .reduce((sum, item) => sum + Number(item.allocated_amount), 0);
  const alreadyOnClaim = (historyId: string) =>
    selectedAllocations.find((item) => item.claim_id === claim.id && item.sage_history_id === historyId)
      ?.allocated_amount || 0;

  const docNeedle = (claim.invoice_number || claim.waybill_reference || '').trim().toUpperCase();
  const grvDigits = String(evidence.manualGrvNumber || '').replace(/\D/g, '');

  const rankedCandidates = useMemo(() => {
    return entries
      .filter(
        (entry) =>
          entry.transaction_type === mode &&
          entry.supplier_account.trim().toUpperCase() === supplier
      )
      .map((entry) => {
        const avail = Math.max(ledgerAmount(entry) - usedFor(entry.id) + Number(alreadyOnClaim(entry.id)), 0);
        const exactAmount = Math.abs(avail - total) <= 0.5 || Math.abs(ledgerAmount(entry) - total) <= 0.5;
        const grvMatch =
          grvDigits.length >= 4 &&
          (entry.description.includes(grvDigits) || entry.reference.includes(grvDigits));
        const refMatch =
          Boolean(docNeedle) &&
          (entry.reference.toUpperCase().includes(docNeedle) ||
            entry.description.toUpperCase().includes(docNeedle));
        const score = (grvMatch ? 8 : 0) + (refMatch ? 4 : 0) + (exactAmount ? 3 : 0) + (avail > 0 ? 1 : -5);
        return { entry, avail, exactAmount, grvMatch, refMatch, score };
      })
      .sort((a, b) => b.score - a.score || b.entry.transaction_date.localeCompare(a.entry.transaction_date));
  }, [entries, mode, supplier, selectedAllocations, claim.id, total, docNeedle, grvDigits]);

  const bestSuggestion = rankedCandidates.find((c) => c.avail > 0 && (c.grvMatch || c.refMatch || c.exactAmount));
  const selected = rankedCandidates.find((c) => c.entry.id === entryId)?.entry;
  const remainingClaim =
    mode === 'APTx'
      ? Math.max(total - Number(reconciliation?.charge_allocated || 0) + Number(alreadyOnClaim(entryId)), 0)
      : Math.max(total - Number(reconciliation?.payment_allocated || 0) + Number(alreadyOnClaim(entryId)), 0);
  const remainingEntry = selected
    ? Math.max(ledgerAmount(selected) - usedFor(selected.id) + Number(alreadyOnClaim(selected.id)), 0)
    : 0;

  const selectEntry = (id: string) => {
    setEntryId(id);
    const found = rankedCandidates.find((c) => c.entry.id === id);
    if (!found) {
      setAllocation('');
      return;
    }
    const current = alreadyOnClaim(id);
    const claimAvailable =
      mode === 'APTx'
        ? total - Number(reconciliation?.charge_allocated || 0) + Number(current)
        : total - Number(reconciliation?.payment_allocated || 0) + Number(current);
    setAllocation(String(Math.max(0, Math.min(found.avail, claimAvailable)).toFixed(2)));
  };

  const save = async () => {
    if (!selected || Number(allocation) <= 0) {
      setError('Select an imported Sage entry and enter a positive allocation.');
      return;
    }
    if (Number(allocation) > remainingClaim + 0.01 || Number(allocation) > remainingEntry + 0.01) {
      setError('Allocation exceeds the remaining claim or Sage entry amount.');
      return;
    }
    setSaving(true);
    setError('');
    const { error: rpcError } = await supabase.rpc('allocate_inbound_transport_sage_entry', {
      p_claim_id: claim.id,
      p_sage_history_id: selected.id,
      p_allocated_amount: Number(allocation),
      p_entry_type: mode,
    });
    if (rpcError) {
      setError(rpcError.message);
      setSaving(false);
      return;
    }
    await onSaved();
    setSaving(false);
  };

  const state = reconciliation?.reconciliation_status || 'awaiting_sage_charge';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="transport-reconciliation-title"
    >
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-300 bg-white shadow-2xl">
        <header className="flex items-start justify-between bg-gradient-to-r from-[#07111f] via-[#0c2036] to-[#0f3443] px-5 py-4 text-white">
          <div>
            <h2 id="transport-reconciliation-title" className="text-base font-extrabold text-white">
              Sage Delivery &amp; Payment Reconciliation · {claim.claim_number}
            </h2>
            <p className="mt-0.5 text-xs text-slate-300">
              Match imported Sage PostAP charges &amp; cashbook payments to this verified delivery. Read-only against Sage.
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg border border-white/15 bg-white/10 p-1.5 text-slate-200 hover:bg-white/20"
            title="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-4 p-5">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Delivery Evidence</span>
              <strong className="mt-1 block font-mono text-sm text-slate-900">
                {evidence.ticketNo || 'Ticket unavailable'}
              </strong>
              <span className="mt-0.5 block text-xs text-slate-500">
                {evidence.manualGrvNumber || evidence.grnNumber || 'GRN unavailable'}
              </span>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Transporter</span>
              <strong className="mt-1 block text-sm text-slate-900">
                {claim.inbound_transporters?.name || 'Not recorded'}
              </strong>
              <span className="mt-0.5 block font-mono text-xs text-slate-500">
                {supplier || 'Sage supplier not mapped'}
              </span>
            </div>
            <div className="rounded-xl border border-teal-200 bg-teal-50 p-3">
              <span className="text-[10px] font-bold uppercase tracking-wider text-teal-700">Approved Claim Value</span>
              <strong className="mt-1 block font-mono text-lg text-teal-900">
                {claim.currency_code} {amount(total)}
              </strong>
              <span className="mt-0.5 block text-xs text-teal-700">
                {claim.invoice_number || claim.waybill_reference || 'No supplier document recorded'}
              </span>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 p-3">
              <span className="text-xs text-slate-500">Sage Charge Matched</span>
              <strong className="mt-0.5 block font-mono text-slate-900">
                {amount(Number(reconciliation?.charge_allocated || 0))}
              </strong>
              <span className="mt-0.5 block text-[11px] text-slate-500">
                {reconciliation?.charge_evidence || 'Not yet allocated'}
              </span>
            </div>
            <div className="rounded-xl border border-slate-200 p-3">
              <span className="text-xs text-slate-500">Sage Payment Matched</span>
              <strong className="mt-0.5 block font-mono text-teal-800">
                {amount(Number(reconciliation?.payment_allocated || 0))}
              </strong>
              <span className="mt-0.5 block text-[11px] text-slate-500">
                {reconciliation?.payment_evidence || 'Not yet allocated'}
              </span>
            </div>
            <div className="rounded-xl border border-slate-200 p-3">
              <span className="text-xs text-slate-500">Reconciliation Status</span>
              <strong className="mt-0.5 block capitalize text-slate-900">{state.replace(/_/g, ' ')}</strong>
              <span className="mt-0.5 block text-[11px] text-slate-500">
                Outstanding: {amount(Number(reconciliation?.outstanding_amount ?? total))}
              </span>
            </div>
          </div>

          {!supplier ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Map this transporter to its verified Sage supplier account before reconciling.
            </div>
          ) : (
            <>
              <div className="flex gap-2 border-b border-slate-200">
                <button
                  onClick={() => {
                    setMode('APTx');
                    setEntryId('');
                    setAllocation('');
                    setError('');
                  }}
                  className={`border-b-2 px-3 py-2 text-xs font-bold ${
                    mode === 'APTx' ? 'border-teal-600 text-teal-800' : 'border-transparent text-slate-500'
                  }`}
                >
                  <ReceiptText className="mr-1 inline h-4 w-4" /> 1. Match Sage Charge (APTx)
                </button>
                <button
                  onClick={() => {
                    setMode('CBAP');
                    setEntryId('');
                    setAllocation('');
                    setError('');
                  }}
                  className={`border-b-2 px-3 py-2 text-xs font-bold ${
                    mode === 'CBAP' ? 'border-teal-600 text-teal-800' : 'border-transparent text-slate-500'
                  }`}
                >
                  <CheckCircle2 className="mr-1 inline h-4 w-4" /> 2. Match Sage Payment (CBAP)
                </button>
              </div>

              {mode === 'CBAP' && Number(reconciliation?.charge_allocated || 0) <= 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                  Allocate the supplier&apos;s Sage charge (APTx) first. This ensures every payment is tied to a verified charge and delivery.
                </div>
              )}

              {/* Smart Auto-Match Suggestion */}
              {bestSuggestion && !(mode === 'CBAP' && Number(reconciliation?.charge_allocated || 0) <= 0) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-300 bg-teal-50/80 px-3.5 py-2.5 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <Sparkles className="h-4 w-4 shrink-0 text-teal-700" />
                    <div className="min-w-0">
                      <p className="font-bold text-teal-950">
                        Suggested Match: {bestSuggestion.entry.reference} / {bestSuggestion.entry.audit_number}
                      </p>
                      <p className="truncate text-[11px] text-teal-800">
                        {bestSuggestion.entry.transaction_date} · Available {amount(bestSuggestion.avail)}
                        {bestSuggestion.grvMatch
                          ? ` · GRV ${grvDigits} matched in Sage description!`
                          : bestSuggestion.refMatch
                            ? ' · Document ref matches!'
                            : ' · Exact amount match!'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => selectEntry(bestSuggestion.entry.id)}
                    className="shrink-0 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-teal-800"
                  >
                    Use Suggestion
                  </button>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
                <label className="text-xs font-bold text-slate-700">
                  Imported Sage {mode === 'APTx' ? 'Charge' : 'Payment'} ({rankedCandidates.length} found)
                  <select
                    value={entryId}
                    onChange={(event) => selectEntry(event.target.value)}
                    disabled={mode === 'CBAP' && Number(reconciliation?.charge_allocated || 0) <= 0}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    <option value="">Select imported Sage evidence...</option>
                    {rankedCandidates.map(({ entry, avail, exactAmount, grvMatch, refMatch }) => (
                      <option key={entry.id} value={entry.id}>
                        {grvMatch ? '★ GRV MATCH · ' : refMatch ? '★ REF MATCH · ' : exactAmount ? '★ EXACT AMT · ' : ''}
                        {entry.transaction_date} · {entry.reference} / {entry.audit_number} · avail {amount(avail)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-bold text-slate-700">
                  Allocation Amount
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={allocation}
                    onChange={(event) => setAllocation(event.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs font-bold"
                  />
                </label>
              </div>

              {selected && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                  <div className="flex items-center gap-2 font-bold text-slate-900">
                    <Link2 className="h-4 w-4 text-teal-700" />
                    {selected.reference} / {selected.audit_number}
                  </div>
                  <p className="mt-1">{selected.description}</p>
                  <p className="mt-1.5 font-mono text-[11px]">
                    Entry available: <strong>{amount(remainingEntry)}</strong> · Claim remaining:{' '}
                    <strong>{amount(remainingClaim)}</strong>
                  </p>
                </div>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
              {error}
            </p>
          )}
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
          >
            Close
          </button>
          <button
            onClick={save}
            disabled={
              saving ||
              !supplier ||
              !entryId ||
              (mode === 'CBAP' && Number(reconciliation?.charge_allocated || 0) <= 0)
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2 text-xs font-bold text-white hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Allocate Sage {mode === 'APTx' ? 'Charge' : 'Payment'}
          </button>
        </footer>
      </div>
    </div>
  );
}
