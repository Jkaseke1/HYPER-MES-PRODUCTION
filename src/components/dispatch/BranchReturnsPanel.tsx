import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock, DollarSign, Loader2, Package, Plus, RefreshCw, RotateCcw, Search, Truck, X } from 'lucide-react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import type { Branch, Formulation } from '../../types/database';
import { bagSizeKg, kgFromBags } from '../../lib/bagUnits';

interface Props {
  mode: 'branch_to_pd' | 'branch_to_deb';
  branches: Branch[];
  formulations: Formulation[];
  isFinance: boolean;
}

interface ReturnTransferRow {
  id: string;
  transfer_number: string;
  transfer_type: 'branch_to_pd' | 'branch_to_deb';
  branch_id: string;
  destination_warehouse_code: 'PD' | 'DEB';
  formulation_id: string;
  quantity_bags: number;
  bag_size_kg: number;
  quantity_kg: number;
  reason: string;
  batch_number: string | null;
  vehicle_number: string | null;
  driver_name: string | null;
  notes: string | null;
  status: 'requested' | 'in_transit' | 'received_confirmed' | 'posting' | 'posted' | 'failed' | 'cancelled';
  requested_at: string;
  received_at: string | null;
  posted_at: string | null;
  sage_response: any;
  branches?: { name: string; code: string; sage_warehouse_code?: string | null } | null;
  formulations?: { name: string; code: string; sage_code?: string | null } | null;
}

const PD_REASONS = ['Expired Feed', 'Damaged / Torn Bags', 'Quality Issue / Rework', 'Moisture / Contamination', 'Wrong Product Delivered'];
const DEB_REASONS = ['Customer Invoice Recall', 'Urgent Head Office Order', 'Branch Overstock Re-allocation'];

export default function BranchReturnsPanel({ mode, branches, formulations, isFinance }: Props) {
  const { profile } = useAuth();
  const isPd = mode === 'branch_to_pd';
  const destCode: 'PD' | 'DEB' = isPd ? 'PD' : 'DEB';
  const reasons = isPd ? PD_REASONS : DEB_REASONS;

  const [rows, setRows] = useState<ReturnTransferRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [branchId, setBranchId] = useState('');
  const [formulationId, setFormulationId] = useState('');
  const [bags, setBags] = useState('');
  const [bagKg, setBagKg] = useState(50);
  const [reason, setReason] = useState(reasons[0]);
  const [batchNumber, setBatchNumber] = useState('');
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [driverName, setDriverName] = useState('');
  const [notes, setNotes] = useState('');

  const loadRows = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    const { data, error } = await supabase
      .from('branch_return_transfers')
      .select('*, branches(name, code, sage_warehouse_code), formulations(name, code, sage_code)')
      .eq('transfer_type', mode)
      .order('created_at', { ascending: false })
      .limit(100);
    if (!error && data) {
      setRows(data as ReturnTransferRow[]);
    }
    if (!silent) setLoading(false);
  }, [mode]);

  useEffect(() => {
    setReason(reasons[0]);
    void loadRows();
  }, [loadRows]);

  useEffect(() => {
    const channel = supabase
      .channel(`branch-returns-live-${mode}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'branch_return_transfers' }, (payload) => {
        const updated = payload.new as any;
        if (updated?.transfer_type !== mode) return;
        if (updated?.status === 'posted') {
          toast.success(`Sage confirmed ${updated.transfer_number} → ${destCode}!`);
        } else if (updated?.status === 'failed') {
          toast.error(`${updated.transfer_number} failed in Sage — check error details.`);
        }
        void loadRows(true);
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [mode, destCode, loadRows]);

  const hasPosting = useMemo(() => rows.some((r) => r.status === 'posting'), [rows]);
  useEffect(() => {
    if (!hasPosting) return;
    const timer = window.setInterval(() => void loadRows(true), 3000);
    return () => window.clearInterval(timer);
  }, [hasPosting, loadRows]);

  const openNewModal = () => {
    setBranchId('');
    setFormulationId('');
    setBags('');
    setBagKg(50);
    setReason(reasons[0]);
    setBatchNumber('');
    setVehicleNumber('');
    setDriverName('');
    setNotes('');
    setModalOpen(true);
  };

  const handleFormulationSelect = (id: string) => {
    setFormulationId(id);
    const f = formulations.find((x) => x.id === id);
    if (f) {
      const m = String(f.name || '').match(/(\d+)\s*kg/i) || String(f.sage_code || f.code || '').match(/(\d+)$/);
      setBagKg(m ? bagSizeKg(m[1], 50) : 50);
    }
  };

  const handleCreate = async () => {
    const qtyBags = Number(bags || 0);
    if (!branchId) return toast.error('Select the source branch.');
    if (!formulationId) return toast.error('Select the finished good.');
    if (!(qtyBags > 0)) return toast.error('Enter a valid number of bags.');
    const qtyKg = kgFromBags(qtyBags, bagKg);

    setSaving(true);
    try {
      const { error } = await supabase.from('branch_return_transfers').insert({
        transfer_type: mode,
        branch_id: branchId,
        destination_warehouse_code: destCode,
        formulation_id: formulationId,
        quantity_bags: qtyBags,
        bag_size_kg: bagKg,
        quantity_kg: qtyKg,
        reason,
        batch_number: batchNumber.trim() || null,
        vehicle_number: vehicleNumber.trim() || null,
        driver_name: driverName.trim() || null,
        notes: notes.trim() || null,
        status: 'requested',
        requested_by: profile?.id || null,
      });
      if (error) throw error;
      toast.success(isPd ? 'Branch → PD return request logged.' : 'Branch → DEB recall request logged.');
      setModalOpen(false);
      await loadRows(true);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to create transfer request.');
    } finally {
      setSaving(false);
    }
  };

  const confirmReceived = async (row: ReturnTransferRow) => {
    setBusyId(row.id);
    try {
      const { error } = await supabase
        .from('branch_return_transfers')
        .update({
          status: 'received_confirmed',
          received_by: profile?.id || null,
          received_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', row.id);
      if (error) throw error;
      toast.success(`Confirmed ${row.quantity_bags} bags received at ${destCode}. Ready for Finance to process in Sage.`);
      await loadRows(true);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to confirm receipt.');
    } finally {
      setBusyId(null);
    }
  };

  const approveAndPostToSage = async (row: ReturnTransferRow) => {
    if (!isFinance) return toast.error('Only Finance / Admin can process this transfer in Sage.');
    setBusyId(row.id);
    try {
      const { data: claimed, error } = await supabase
        .from('branch_return_transfers')
        .update({
          status: 'posting',
          finance_approved_by: profile?.id || null,
          finance_approved_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', row.id)
        .in('status', ['received_confirmed', 'failed'])
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!claimed) {
        toast.error(`${row.transfer_number} is already posting or posted to Sage.`);
        await loadRows(true);
        return;
      }
      toast.success(`Queued ${row.transfer_number} — posting ${row.branches?.sage_warehouse_code || 'Branch'} → ${destCode} in Sage...`);
      await loadRows(true);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to queue Sage transfer.');
    } finally {
      setBusyId(null);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      r.transfer_number.toLowerCase().includes(q) ||
      (r.branches?.name || '').toLowerCase().includes(q) ||
      (r.formulations?.name || '').toLowerCase().includes(q) ||
      (r.formulations?.sage_code || '').toLowerCase().includes(q) ||
      (r.reason || '').toLowerCase().includes(q)
    );
  }, [rows, search]);

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div>
          <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
            <RotateCcw className={`h-4 w-4 ${isPd ? 'text-amber-600' : 'text-teal-600'}`} />
            {isPd
              ? 'Branch → Production Warehouse (PD · 19) Returns'
              : 'Branch → Dispatch Warehouse (DEB · 17) Stock Recalls'}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {isPd
              ? 'Return expired, damaged, or quality-issue feed from any Branch back to PD (19) for rework/control.'
              : 'Recall finished feed from any Branch back to DEB (17) so DEB can invoice a customer.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search BRT #, branch, product..."
              className="w-56 rounded-xl border border-slate-300 bg-slate-50/70 pl-8 pr-3 py-1.5 text-xs focus:border-teal-600 focus:bg-white focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadRows()}
            className="rounded-xl border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-50"
            title="Refresh"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={openNewModal}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-extrabold text-white shadow-sm ${
              isPd ? 'bg-amber-600 hover:bg-amber-700' : 'bg-teal-700 hover:bg-teal-800'
            }`}
          >
            <Plus className="h-3.5 w-3.5" />
            {isPd ? 'New Branch → PD Return' : 'New Branch → DEB Recall'}
          </button>
        </div>
      </div>

      {/* Transfer List */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-900 text-slate-200 uppercase text-[10px] tracking-wider">
              <tr>
                <th className="text-left px-4 py-3">Transfer #</th>
                <th className="text-left px-4 py-3">Route (Sage)</th>
                <th className="text-left px-4 py-3">Finished Product</th>
                <th className="text-right px-4 py-3">Qty</th>
                <th className="text-left px-4 py-3">Reason / Truck</th>
                <th className="text-center px-4 py-3">Status</th>
                <th className="text-right px-4 py-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-mono font-bold text-slate-900">
                    <div>{r.transfer_number}</div>
                    <div className="text-[10px] font-normal text-slate-400">{format(new Date(r.requested_at), 'dd MMM yyyy HH:mm')}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="inline-flex items-center gap-1.5 font-bold text-slate-800">
                      <span className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[10px] font-mono text-indigo-800">
                        {r.branches?.sage_warehouse_code || r.branches?.code}
                      </span>
                      <ArrowRight className="h-3 w-3 text-slate-400" />
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-mono border ${
                        isPd ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      }`}>
                        {r.destination_warehouse_code}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5">{r.branches?.name}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-bold text-slate-900">{r.formulations?.name}</div>
                    <div className="font-mono text-[10px] text-slate-400">{r.formulations?.sage_code || r.formulations?.code}</div>
                  </td>
                  <td className="px-4 py-3 text-right font-mono">
                    <div className="font-extrabold text-slate-900">{Number(r.quantity_bags).toLocaleString()} bags</div>
                    <div className="text-[10px] text-teal-700 font-bold">{Number(r.quantity_kg).toLocaleString()} kg</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-800">{r.reason}</div>
                    {(r.vehicle_number || r.driver_name) && (
                      <div className="text-[10px] text-slate-500 flex items-center gap-1 mt-0.5">
                        <Truck className="h-3 w-3" /> {r.vehicle_number || '—'} {r.driver_name ? `· ${r.driver_name}` : ''}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center">
                    {r.status === 'posted' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-[10px] font-bold text-emerald-800">
                        <CheckCircle2 className="h-3 w-3" /> Posted to Sage
                      </span>
                    ) : r.status === 'posting' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-bold text-amber-800">
                        <Loader2 className="h-3 w-3 animate-spin" /> Posting to Sage...
                      </span>
                    ) : r.status === 'received_confirmed' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-teal-100 px-2.5 py-1 text-[10px] font-bold text-teal-800">
                        <CheckCircle2 className="h-3 w-3" /> Received at {destCode}
                      </span>
                    ) : r.status === 'failed' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-1 text-[10px] font-bold text-rose-800" title={r.sage_response?.message || 'Sage posting failed'}>
                        Failed in Sage
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-700">
                        <Clock className="h-3 w-3" /> Requested
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {(r.status === 'requested' || r.status === 'in_transit') && (
                        <button
                          type="button"
                          disabled={busyId === r.id}
                          onClick={() => void confirmReceived(r)}
                          className="inline-flex items-center gap-1 rounded-lg bg-teal-600 hover:bg-teal-700 px-3 py-1.5 text-[10px] font-bold text-white disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3 w-3" /> Confirm {destCode} Receipt
                        </button>
                      )}
                      {(r.status === 'received_confirmed' || r.status === 'failed') && isFinance && (
                        <button
                          type="button"
                          disabled={busyId === r.id}
                          onClick={() => void approveAndPostToSage(r)}
                          className="inline-flex items-center gap-1 rounded-lg bg-purple-600 hover:bg-purple-700 px-3 py-1.5 text-[10px] font-bold text-white disabled:opacity-50"
                        >
                          <DollarSign className="h-3 w-3" /> {r.status === 'failed' ? 'Retry Sage IBT' : 'Finance Process IBT'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!filtered.length && (
                <tr>
                  <td colSpan={7} className="py-14 text-center text-slate-400">
                    <Package className="h-10 w-10 mx-auto mb-2 text-slate-300" />
                    <p className="font-bold text-slate-600">No {isPd ? 'Branch → PD returns' : 'Branch → DEB recalls'} yet</p>
                    <p className="text-[11px] mt-0.5">Click the button above to log a new transfer.</p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Return / Recall Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white flex items-start justify-between">
              <div>
                <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-teal-300">
                  Sage Warehouse Transfer · Branch → {destCode}
                </span>
                <h3 className="mt-1.5 text-lg font-extrabold">
                  {isPd ? 'New Branch → PD Return (Expired / Issues)' : 'New Branch → DEB Recall (For Customer Invoicing)'}
                </h3>
              </div>
              <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg p-1 text-slate-300 hover:bg-white/10 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Source Branch *</label>
                  <select
                    value={branchId}
                    onChange={(e) => setBranchId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-900 focus:border-teal-600 focus:outline-none"
                  >
                    <option value="">Select branch...</option>
                    {branches.map((b: any) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.sage_warehouse_code || b.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Destination Warehouse</label>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono font-bold text-slate-800">
                    {isPd ? 'PD · Production (19)' : 'DEB · Dispatch (17)'}
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Finished Good *</label>
                <select
                  value={formulationId}
                  onChange={(e) => handleFormulationSelect(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-900 focus:border-teal-600 focus:outline-none"
                >
                  <option value="">Select finished product...</option>
                  {formulations.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.sage_code || f.code} — {f.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Bags *</label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={bags}
                    onChange={(e) => setBags(e.target.value)}
                    placeholder="e.g. 20"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono font-bold text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Bag Size (kg)</label>
                  <input
                    type="number"
                    min="1"
                    value={bagKg}
                    onChange={(e) => setBagKg(Number(e.target.value) || 50)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono font-bold text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Total Weight</label>
                  <div className="rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 font-mono font-extrabold text-teal-800">
                    {kgFromBags(Number(bags || 0), bagKg).toLocaleString()} kg
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Reason *</label>
                  <select
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-900 focus:border-teal-600 focus:outline-none"
                  >
                    {reasons.map((rs) => <option key={rs} value={rs}>{rs}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Batch / Ref (Optional)</label>
                  <input
                    value={batchNumber}
                    onChange={(e) => setBatchNumber(e.target.value)}
                    placeholder="e.g. MFP011117"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Truck Reg (Optional)</label>
                  <input
                    value={vehicleNumber}
                    onChange={(e) => setVehicleNumber(e.target.value)}
                    placeholder="e.g. ABG 1234"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Driver (Optional)</label>
                  <input
                    value={driverName}
                    onChange={(e) => setDriverName(e.target.value)}
                    placeholder="Driver name"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Notes</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={isPd ? 'Describe issue / expiry date...' : 'Customer / invoice reference...'}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleCreate()}
                className={`inline-flex items-center gap-1.5 rounded-xl px-5 py-2 text-xs font-extrabold text-white shadow-sm disabled:opacity-50 ${
                  isPd ? 'bg-amber-600 hover:bg-amber-700' : 'bg-teal-700 hover:bg-teal-800'
                }`}
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
                {saving ? 'Saving...' : isPd ? 'Log Return to PD' : 'Log Recall to DEB'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
