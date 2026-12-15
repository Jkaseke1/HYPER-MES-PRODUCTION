import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  Factory,
  FileText,
  FileWarning,
  FlaskConical,
  Plus,
  Printer,
  RefreshCw,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import ProductionNoticeAttachments from '../components/production/ProductionNoticeAttachments';
import { printProductionNoticeWindow, type ProductionNoticeRecord } from '../components/formulations/ProductionNoticeModal';
import { useRealtimeRefresh } from '../hooks/useRealtimeRefresh';
import { canAccessProductionNotices } from '../lib/roleAccess';

type ControlTab = 'declarations' | 'formula_notices' | 'exceptions' | 'stock_take';

type Order = {
  id: string;
  batch_number: string;
  status: string;
  planned_qty: number;
  actual_qty?: number | null;
  planned_end?: string;
  created_at: string;
  formulations?: { name?: string; code?: string; sage_code?: string } | null;
};

type Notice = {
  id: string;
  production_order_id: string;
  output_qty_kg: number;
  output_bags: number;
  rejected_qty_kg: number;
  recycle_qty_kg: number;
  variance_reason: string;
  declaration_notes: string;
  status: string;
  submitted_at?: string;
  verified_at?: string;
};

type FgTransfer = {
  id: string;
  transfer_number: string;
  production_order_id: string | null;
  quantity: number;
  unit: string | null;
  status: string;
  created_at: string;
};

type StockTakeSummary = {
  id: string;
  take_number: string;
  status: string;
  title?: string | null;
  started_at: string;
  baseline_sync_status?: string | null;
};

const activeStatuses = ['materials_issued', 'in_progress', 'completed'];

export default function ProductionControlCentrePage() {
  const { profile } = useAuth();
  const [tab, setTab] = useState<ControlTab>('declarations');
  const [loading, setLoading] = useState(true);
  const [orders, setOrders] = useState<Order[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [formulaNotices, setFormulaNotices] = useState<ProductionNoticeRecord[]>([]);
  const [fgTransfers, setFgTransfers] = useState<FgTransfer[]>([]);
  const [latestStockTake, setLatestStockTake] = useState<StockTakeSummary | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [form, setForm] = useState({ outputQty: '', outputBags: '', rejectedQty: '0', recycleQty: '0', varianceReason: '', notes: '' });
  const [saving, setSaving] = useState(false);
  const [noticeFilter, setNoticeFilter] = useState<'all' | 'submitted' | 'verified'>('all');

  const userRole = (profile?.role || '').toLowerCase();
  const canVerify = ['admin', 'administrator', 'production_manager', 'supervisor', 'finance', 'finance_manager', 'accountant', 'md', 'managing_director'].some((r) => userRole.includes(r));
  const canSeeProductionNotices = canAccessProductionNotices(profile);

  const load = useCallback(async () => {
    setLoading(true);
    const [orderResult, noticeResult, formulaNoticesResult, fgResult, stResult] = await Promise.all([
      supabase
        .from('production_orders')
        .select('id,batch_number,status,planned_qty,actual_qty,planned_end,created_at,formulations(name,code,sage_code)')
        .in('status', activeStatuses)
        .order('created_at', { ascending: false })
        .limit(100),
      supabase.from('production_notices').select('*').order('updated_at', { ascending: false }).limit(100),
      supabase.from('formula_production_notices').select('*').order('issued_at', { ascending: false }).limit(50),
      supabase.from('finished_goods_transfers').select('id,transfer_number,production_order_id,quantity,unit,status,created_at').order('created_at', { ascending: false }).limit(30),
      supabase.from('stock_takes').select('id,take_number,status,title,started_at,baseline_sync_status').order('started_at', { ascending: false }).limit(1).maybeSingle(),
    ]);

    if (orderResult.error || noticeResult.error) {
      toast.error(orderResult.error?.message || noticeResult.error?.message || 'Unable to load production controls');
      setLoading(false);
      return;
    }
    setOrders((orderResult.data as Order[]) || []);
    setNotices((noticeResult.data as Notice[]) || []);
    if (!formulaNoticesResult.error && formulaNoticesResult.data) {
      setFormulaNotices(formulaNoticesResult.data as ProductionNoticeRecord[]);
    }
    if (!fgResult.error && fgResult.data) {
      setFgTransfers(fgResult.data as FgTransfer[]);
    }
    if (!stResult.error) {
      setLatestStockTake((stResult.data as StockTakeSummary | null) || null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtimeRefresh(
    'production-control-centre-live',
    ['production_orders', 'production_notices', 'formula_production_notices', 'finished_goods_transfers', 'stock_takes'],
    load
  );

  const noticeByOrder = useMemo(() => new Map(notices.map((n) => [n.production_order_id, n])), [notices]);
  const overdueOrders = useMemo(
    () =>
      orders.filter((order) => {
        const notice = noticeByOrder.get(order.id);
        if (notice?.status === 'verified') return false;
        return Date.now() - new Date(order.planned_end || order.created_at).getTime() > 24 * 60 * 60 * 1000;
      }),
    [orders, noticeByOrder]
  );

  const awaitingVerification = useMemo(() => notices.filter((n) => n.status === 'submitted'), [notices]);
  const pendingFgTransfers = useMemo(() => fgTransfers.filter((t) => t.status === 'pending'), [fgTransfers]);

  const filteredNotices = useMemo(() => {
    if (noticeFilter === 'all') return notices;
    return notices.filter((n) => n.status === noticeFilter);
  }, [notices, noticeFilter]);

  const handleSelectOrder = (orderId: string) => {
    setSelectedOrderId(orderId);
    const order = orders.find((o) => o.id === orderId);
    if (order) {
      const qty = order.actual_qty ?? order.planned_qty ?? 0;
      setForm((prev) => ({
        ...prev,
        outputQty: qty > 0 ? String(qty) : prev.outputQty,
        outputBags: qty > 0 ? String(Math.round(qty / 50)) : prev.outputBags,
      }));
    }
  };

  const submitNotice = async () => {
    if (!profile?.id || !selectedOrderId) return toast.error('Select a production order first');
    const outputQty = Number(form.outputQty);
    const outputBags = Number(form.outputBags);
    if (!Number.isFinite(outputQty) || outputQty < 0 || !Number.isFinite(outputBags) || outputBags < 0) {
      return toast.error('Enter valid output kilograms and bags.');
    }
    setSaving(true);
    const payload = {
      production_order_id: selectedOrderId,
      output_qty_kg: outputQty,
      output_bags: outputBags,
      rejected_qty_kg: Number(form.rejectedQty || 0),
      recycle_qty_kg: Number(form.recycleQty || 0),
      variance_reason: form.varianceReason.trim() || 'Standard output',
      declaration_notes: form.notes.trim() || '',
      status: 'submitted',
      submitted_by: profile.id,
      submitted_at: new Date().toISOString(),
      verified_by: null,
      verified_at: null,
      verification_notes: '',
    };
    const { error } = await supabase.from('production_notices').upsert(payload, { onConflict: 'production_order_id' });
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success('Digital Production Notice submitted for verification.');
    setForm({ outputQty: '', outputBags: '', rejectedQty: '0', recycleQty: '0', varianceReason: '', notes: '' });
    setSelectedOrderId('');
    void load();
  };

  const verify = async (notice: Notice) => {
    if (!profile?.id) return;
    const { error } = await supabase
      .from('production_notices')
      .update({ status: 'verified', verified_by: profile.id, verified_at: new Date().toISOString() })
      .eq('id', notice.id);
    if (error) return toast.error(error.message);
    toast.success('Production Notice verified.');
    void load();
  };

  return (
    <div className="space-y-5 p-1 sm:p-4 lg:p-6 max-w-[1600px] mx-auto">
      {/* Navy & Teal Command Hero */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] text-white shadow-xl shadow-slate-950/15">
        <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-500/10 blur-3xl" />
        <div className="pointer-events-none absolute -left-16 bottom-0 h-48 w-48 rounded-full bg-[#f39200]/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4 px-5 py-5 lg:px-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="border border-teal-400/50 bg-teal-500/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-teal-300">
                Production Assurance
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                <ShieldCheck className="h-3 w-3" /> Linked to Orders, Formulas &amp; Sage
              </span>
            </div>
            <h1 className="mt-2 text-2xl font-extrabold tracking-tight text-white">Production Control Centre</h1>
            <p className="mt-1 max-w-2xl text-xs sm:text-sm text-slate-300">
              Digital floor declarations, Finance &amp; MD formula notices, 24-hour exceptions, finished-goods transfers, and stock take control.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-white/10 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <Link
              to="/formulations"
              className="inline-flex items-center gap-2 rounded-lg border border-teal-400/30 bg-teal-500/20 px-3.5 py-2 text-xs sm:text-sm font-bold text-teal-200 hover:bg-teal-500/30"
            >
              <FlaskConical className="h-4 w-4" />
              Formulas &amp; Notices
            </Link>
            <Link
              to="/production-orders"
              className="inline-flex items-center gap-2 rounded-lg bg-[#f39200] px-4 py-2 text-xs sm:text-sm font-bold text-white hover:bg-[#e08500]"
            >
              <Factory className="h-4 w-4" />
              Production Orders
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 border-t border-white/10 bg-white/[0.03]">
          <button type="button" onClick={() => setTab('exceptions')} className="text-left px-5 py-3.5 border-r border-b lg:border-b-0 border-white/10 hover:bg-white/5 transition-colors">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Overdue Declarations</p>
            <p className={`mt-1 text-2xl font-extrabold tabular-nums ${overdueOrders.length > 0 ? 'text-rose-300' : 'text-emerald-300'}`}>{overdueOrders.length}</p>
            <p className="mt-0.5 text-[11px] text-slate-400">&gt;24h without verification</p>
          </button>
          <button type="button" onClick={() => { setTab('declarations'); setNoticeFilter('submitted'); }} className="text-left px-5 py-3.5 lg:border-r border-b lg:border-b-0 border-white/10 hover:bg-white/5 transition-colors">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Awaiting Verification</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-amber-300">{awaitingVerification.length}</p>
            <p className="mt-0.5 text-[11px] text-slate-400">Supervisor / Finance review</p>
          </button>
          {canSeeProductionNotices && (
            <button type="button" onClick={() => setTab('formula_notices')} className="text-left px-5 py-3.5 border-r border-white/10 hover:bg-white/5 transition-colors">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Formula Notices Issued</p>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-teal-300">{formulaNotices.length}</p>
              <p className="mt-0.5 text-[11px] text-slate-400">MD, Admin &amp; Matthew only</p>
            </button>
          )}
          <button type="button" onClick={() => setTab('stock_take')} className="text-left px-5 py-3.5 hover:bg-white/5 transition-colors">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">FG Transfers &amp; Stock Take</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">{pendingFgTransfers.length} <span className="text-xs font-semibold text-slate-300">pending</span></p>
            <p className="mt-0.5 text-[11px] text-slate-400">{latestStockTake ? `${latestStockTake.take_number} · ${latestStockTake.status}` : 'No stock take yet'}</p>
          </button>
        </div>
      </section>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 rounded-xl border border-slate-200/80 bg-slate-100/80 p-1.5 w-fit">
        {[
          { key: 'declarations' as ControlTab, label: 'Output Declarations', icon: ClipboardCheck, badge: awaitingVerification.length },
          ...(canSeeProductionNotices ? [{ key: 'formula_notices' as ControlTab, label: 'Formula Notices (PN)', icon: FileText, badge: formulaNotices.length }] : []),
          { key: 'exceptions' as ControlTab, label: 'Overdue & FG Transfers', icon: FileWarning, badge: overdueOrders.length },
          { key: 'stock_take' as ControlTab, label: 'Stock Take & RM', icon: ShieldCheck, badge: 0 },
        ].map(({ key, label, icon: Icon, badge }) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs sm:text-sm font-semibold transition-colors ${
              tab === key ? 'bg-[#0c1b2a] text-white shadow-2xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'
            }`}
          >
            <Icon className="h-4 w-4" />
            <span>{label}</span>
            {badge > 0 && (
              <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${tab === key ? 'bg-white/15 text-teal-200' : 'bg-amber-100 text-amber-800'}`}>
                {badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* TAB 1: OUTPUT DECLARATIONS */}
      {tab === 'declarations' && (() => {
        const selectedOrder = orders.find((o) => o.id === selectedOrderId);
        const outKg = Number(form.outputQty || 0);
        const yieldPct = selectedOrder && selectedOrder.planned_qty > 0 ? Math.round((outKg / selectedOrder.planned_qty) * 1000) / 10 : null;
        return (
          <div className="grid gap-6 xl:grid-cols-[1.08fr_.92fr]">
            <section className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-gradient-to-r from-slate-50 via-white to-teal-50/40 px-5 py-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-600 text-white shadow-xs">
                    <Plus className="h-5 w-5" />
                  </span>
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-teal-700">Floor Declaration</p>
                    <h2 className="text-base font-extrabold text-slate-900">Submit Digital Production Notice</h2>
                  </div>
                </div>
                {yieldPct !== null && (
                  <span className={`rounded-full px-3 py-1 text-xs font-extrabold tabular-nums ${yieldPct >= 95 ? 'bg-emerald-100 text-emerald-800' : yieldPct >= 85 ? 'bg-amber-100 text-amber-800' : 'bg-rose-100 text-rose-800'}`}>
                    Yield: {yieldPct}%
                  </span>
                )}
              </div>

              <div className="p-5 space-y-4">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">Production Order *</label>
                  <select
                    value={selectedOrderId}
                    onChange={(e) => handleSelectOrder(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-slate-300 bg-slate-50/70 px-3.5 py-2.5 text-sm font-semibold text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/15"
                  >
                    <option value="">Select production order...</option>
                    {orders.map((order) => (
                      <option key={order.id} value={order.id}>
                        {order.batch_number} — {order.formulations?.name || 'Production batch'} ({order.planned_qty.toLocaleString()} kg · {order.status})
                      </option>
                    ))}
                  </select>
                  {selectedOrder && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50/60 px-3.5 py-2 text-xs">
                      <span className="font-semibold text-teal-950">{selectedOrder.formulations?.name || 'Batch'}</span>
                      <span className="font-mono font-bold text-teal-800">Planned: {selectedOrder.planned_qty.toLocaleString()} kg · {selectedOrder.status}</span>
                    </div>
                  )}
                </div>

                <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="text-xs font-bold text-slate-700">Actual output (kg)</span>
                    <input
                      type="number"
                      min="0"
                      placeholder="e.g. 1,200"
                      value={form.outputQty}
                      onChange={(e) => setForm({ ...form, outputQty: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm font-bold text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/15"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-bold text-slate-700">Actual output (bags)</span>
                    <input
                      type="number"
                      min="0"
                      placeholder="e.g. 24"
                      value={form.outputBags}
                      onChange={(e) => setForm({ ...form, outputBags: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm font-bold text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/15"
                    />
                  </label>
                </div>

                <div className="grid gap-3 rounded-xl border border-amber-200/70 bg-amber-50/30 p-3.5 sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="text-xs font-bold text-slate-700">Rejected or damaged (kg)</span>
                    <input
                      type="number"
                      min="0"
                      value={form.rejectedQty}
                      onChange={(e) => setForm({ ...form, rejectedQty: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm font-bold text-slate-900 outline-none focus:border-teal-600"
                    />
                    <span className="block text-[11px] text-slate-500">Stock that cannot be released as finished goods.</span>
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-bold text-slate-700">Approved recycle (kg)</span>
                    <input
                      type="number"
                      min="0"
                      value={form.recycleQty}
                      onChange={(e) => setForm({ ...form, recycleQty: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm font-bold text-slate-900 outline-none focus:border-teal-600"
                    />
                    <span className="block text-[11px] text-slate-500">Output approved to return for controlled rework.</span>
                  </label>
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-bold text-slate-700">Variance reason</label>
                  <div className="flex flex-wrap gap-1.5">
                    {['Standard output', 'Moisture / evaporation loss', 'Floor spillage', 'Rework / recycle added'].map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => setForm({ ...form, varianceReason: chip })}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                          form.varianceReason === chip ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {chip}
                      </button>
                    ))}
                  </div>
                  <input
                    placeholder="Explain any difference from the planned batch..."
                    value={form.varianceReason}
                    onChange={(e) => setForm({ ...form, varianceReason: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/15"
                  />
                </div>

                <label className="block space-y-1">
                  <span className="text-xs font-bold text-slate-700">Declaration and handover notes</span>
                  <textarea
                    placeholder="Materials, output bags, exceptions and handover details..."
                    value={form.notes}
                    onChange={(e) => setForm({ ...form, notes: e.target.value })}
                    className="min-h-20 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/15"
                  />
                </label>

                <button
                  disabled={saving}
                  onClick={submitNotice}
                  className="inline-flex w-full sm:w-auto items-center justify-center gap-2 rounded-xl bg-teal-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-teal-700 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {saving ? 'Submitting...' : 'Submit for Verification'}
                </button>
              </div>
            </section>

            <section className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-gradient-to-r from-slate-50 via-white to-slate-50 px-5 py-4">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">Verification Queue</p>
                  <h2 className="text-base font-extrabold text-slate-900">Notice Register</h2>
                </div>
                <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-xs font-semibold">
                  {(['all', 'submitted', 'verified'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setNoticeFilter(f)}
                      className={`rounded-lg px-3 py-1 capitalize transition ${noticeFilter === f ? 'bg-[#0c1b2a] text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'}`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex-1 p-5 space-y-3">
                {filteredNotices.length === 0 ? (
                  <div className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 p-8 text-center">
                    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-slate-400 shadow-xs border border-slate-200">
                      <ClipboardCheck className="h-6 w-6" />
                    </span>
                    <p className="mt-3 text-sm font-bold text-slate-700">No digital production notices yet</p>
                    <p className="mt-1 max-w-xs text-xs text-slate-500">
                      Select an order on the left to record actual output, bags, and handover notes for supervisor verification.
                    </p>
                  </div>
                ) : (
                  filteredNotices.map((notice) => {
                    const order = orders.find((o) => o.id === notice.production_order_id);
                    return (
                      <div key={notice.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs transition hover:border-teal-200 hover:bg-slate-50/50">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-sm font-extrabold text-slate-900">{order?.batch_number || 'Production order'}</span>
                              {order?.formulations?.name && <span className="text-xs text-slate-500">· {order.formulations.name}</span>}
                            </div>
                            <div className="mt-1.5 flex flex-wrap gap-2 text-xs">
                              <span className="rounded-md bg-teal-50 px-2 py-0.5 font-mono font-bold text-teal-800">{notice.output_qty_kg.toLocaleString()} kg</span>
                              <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono font-semibold text-slate-700">{notice.output_bags} bags</span>
                              {notice.rejected_qty_kg > 0 && <span className="rounded-md bg-rose-50 px-2 py-0.5 font-mono font-semibold text-rose-700">Rej: {notice.rejected_qty_kg} kg</span>}
                              {notice.recycle_qty_kg > 0 && <span className="rounded-md bg-amber-50 px-2 py-0.5 font-mono font-semibold text-amber-800">Rec: {notice.recycle_qty_kg} kg</span>}
                            </div>
                            {notice.variance_reason && <p className="mt-1.5 text-xs text-slate-600">{notice.variance_reason}</p>}
                          </div>
                          <span className={`h-fit rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide ${notice.status === 'verified' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                            {notice.status}
                          </span>
                        </div>
                        {notice.status === 'submitted' && canVerify && (
                          <button onClick={() => verify(notice)} className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-teal-700">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Verify Notice
                          </button>
                        )}
                        {notice.status === 'submitted' && !canVerify && <p className="mt-2 text-xs text-slate-500">Awaiting supervisor or Finance verification.</p>}
                        <ProductionNoticeAttachments noticeId={notice.id} />
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </div>
        );
      })()}

      {/* TAB 2: FORMULA PRODUCTION NOTICES */}
      {tab === 'formula_notices' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Finance &amp; MD Controlled</p>
              <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Issued Formula Production Notices</h2>
              <p className="text-xs text-slate-500">Incremental serial log (`PN-YYYY-XXXX`) issued from Formulations with batch scaling and formula-change flags.</p>
            </div>
            <Link to="/formulations" className="inline-flex items-center gap-1.5 rounded-lg bg-[#f39200] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#d98100]">
              Issue New Notice <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          {formulaNotices.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No Formula Production Notices issued yet — go to <strong>Formulations (BOM)</strong> and click <strong>Print Production Notice</strong>.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-left">Serial #</th>
                    <th className="px-4 py-2.5 text-left">Formula</th>
                    <th className="px-4 py-2.5 text-center">Ver</th>
                    <th className="px-4 py-2.5 text-right">Batch Qty</th>
                    <th className="px-4 py-2.5 text-left">Formula Status</th>
                    <th className="px-4 py-2.5 text-left">Issued By</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {formulaNotices.map((n) => (
                    <tr key={n.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono font-bold text-slate-900">{n.serial_number}</td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-800">{n.formulation_name}</div>
                        <div className="font-mono text-[11px] text-slate-400">{n.formulation_code}</div>
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono text-xs">v{n.version}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900">{Number(n.target_batch_qty).toLocaleString()} {n.batch_unit}</td>
                      <td className="px-4 py-2.5 text-xs">
                        {n.is_formula_changed ? (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 font-bold text-amber-800">
                            <AlertTriangle className="h-3 w-3" /> Changed
                          </span>
                        ) : (
                          <span className="text-slate-400">Standard</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">
                        <div>{n.issued_by_name || 'Finance / MD'}</div>
                        <div className="text-[11px] text-slate-400">{new Date(n.issued_at).toLocaleString()}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => printProductionNoticeWindow(n)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          <Printer className="h-3.5 w-3.5" /> Reprint
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 3: OVERDUE & FG TRANSFERS */}
      {tab === 'exceptions' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="border-b border-slate-200 px-5 py-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-rose-700">24-hour exceptions</p>
              <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Overdue Output Declarations ({overdueOrders.length})</h2>
            </div>
            <div className="divide-y divide-slate-100">
              {overdueOrders.length === 0 ? (
                <p className="p-8 text-center text-sm text-slate-500">All production orders have verified declarations.</p>
              ) : (
                overdueOrders.map((o) => (
                  <div key={o.id} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-rose-50/30">
                    <div>
                      <p className="font-mono text-sm font-bold text-slate-900">{o.batch_number}</p>
                      <p className="text-xs text-slate-500">{o.formulations?.name || 'Batch'} · {o.planned_qty.toLocaleString()} kg · {o.status}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        handleSelectOrder(o.id);
                        setTab('declarations');
                      }}
                      className="rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-teal-700"
                    >
                      Declare Output
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Sage PD → DEB</p>
                <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Finished Goods Transfers</h2>
              </div>
              <Link to="/production-orders" className="inline-flex items-center gap-1 text-xs font-bold text-teal-700 hover:underline">
                Manage <Truck className="h-3.5 w-3.5" />
              </Link>
            </div>
            <div className="divide-y divide-slate-100">
              {fgTransfers.length === 0 ? (
                <p className="p-8 text-center text-sm text-slate-500">No finished-goods transfers logged yet.</p>
              ) : (
                fgTransfers.slice(0, 12).map((t) => (
                  <div key={t.id} className="flex items-center justify-between gap-3 px-5 py-3 text-xs">
                    <div>
                      <p className="font-mono font-bold text-slate-900">{t.transfer_number}</p>
                      <p className="text-slate-500">{new Date(t.created_at).toLocaleString()}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-mono font-bold text-slate-900">{Number(t.quantity).toLocaleString()} {t.unit || 'kg'}</p>
                      <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${t.status === 'posted' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}`}>
                        {t.status}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: STOCK TAKE & RM */}
      {tab === 'stock_take' && (
        <section className="grid gap-4 md:grid-cols-3">
          <Link to="/stock-take" className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs hover:border-teal-300 hover:shadow-md transition-all">
            <ShieldCheck className="h-6 w-6 text-teal-600" />
            <h3 className="mt-3 text-base font-extrabold text-slate-900">Stock Take Control</h3>
            <p className="mt-1 text-xs text-slate-500">
              {latestStockTake ? `Latest: ${latestStockTake.take_number} (${latestStockTake.status})` : 'Start a live Sage RM stock take with PD cross-check and USD variance.'}
            </p>
          </Link>
          <Link to="/reports/stock-movement-drs" className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs hover:border-teal-300 hover:shadow-md transition-all">
            <Clock3 className="h-6 w-6 text-sky-600" />
            <h3 className="mt-3 text-base font-extrabold text-slate-900">Stock In/Out (DRS)</h3>
            <p className="mt-1 text-xs text-slate-500">Live DRS summary of stock received (GRV), going out (IST), daily matrices, and Sage variances.</p>
          </Link>
          <Link to="/reports/bulk-rm-position" className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs hover:border-teal-300 hover:shadow-md transition-all">
            <Factory className="h-6 w-6 text-amber-600" />
            <h3 className="mt-3 text-base font-extrabold text-slate-900">Bulk RM Position</h3>
            <p className="mt-1 text-xs text-slate-500">Weighbridge → GRN → Transfers → Manufacturing batch reconciliation with custom date range.</p>
          </Link>
        </section>
      )}
    </div>
  );
}
