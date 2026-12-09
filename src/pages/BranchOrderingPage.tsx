import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardList,
  Factory,
  Loader2,
  MapPin,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { bagSizeKg } from '../lib/bagUnits';

type OrderStatus =
  | 'requested'
  | 'approved'
  | 'allocated_fg'
  | 'in_production'
  | 'dispatched'
  | 'in_transit'
  | 'arrived_branch'
  | 'cancelled';

interface BranchOrderItem {
  formulation_id: string;
  code: string;
  name: string;
  bag_size_kg: number;
  qty_bags: number;
  qty_kg: number;
}

interface BranchOrder {
  id: string;
  order_number: string;
  branch_id: string | null;
  branch_code: string;
  branch_name: string;
  requested_by_name: string | null;
  priority: 'normal' | 'urgent' | 'critical';
  needed_by_date: string | null;
  status: OrderStatus;
  items: BranchOrderItem[];
  total_bags: number;
  total_kg: number;
  dispatch_order_id: string | null;
  dispatch_number: string | null;
  vehicle_reg: string | null;
  driver_name: string | null;
  received_by_name: string | null;
  notes: string | null;
  requested_at: string;
  approved_at: string | null;
  dispatched_at: string | null;
  arrived_at: string | null;
}

interface BranchOption {
  id: string;
  name: string;
  sage_warehouse_code: string | null;
}

interface FormulaOption {
  id: string;
  code: string;
  name: string;
  sage_code: string | null;
}

interface DispatchOption {
  id: string;
  dispatch_number: string;
  vehicle_registration: string | null;
  driver_name: string | null;
  status: string;
}

const STAGES: { key: OrderStatus; label: string }[] = [
  { key: 'requested', label: 'Requested' },
  { key: 'approved', label: 'Approved' },
  { key: 'allocated_fg', label: 'FG / Production' },
  { key: 'dispatched', label: 'Dispatched' },
  { key: 'in_transit', label: 'In Transit' },
  { key: 'arrived_branch', label: 'At Branch' },
];

const STATUS_STYLE: Record<OrderStatus, string> = {
  requested: 'bg-slate-100 text-slate-700 border-slate-200',
  approved: 'bg-sky-50 text-sky-700 border-sky-200',
  allocated_fg: 'bg-teal-50 text-teal-700 border-teal-200',
  in_production: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  dispatched: 'bg-amber-50 text-amber-800 border-amber-200',
  in_transit: 'bg-violet-50 text-violet-700 border-violet-200',
  arrived_branch: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cancelled: 'bg-rose-50 text-rose-700 border-rose-200',
};

function stageIndex(status: OrderStatus) {
  if (status === 'in_production') return 2;
  const idx = STAGES.findIndex((s) => s.key === status);
  return idx >= 0 ? idx : 0;
}

export default function BranchOrderingPage() {
  const { user, profile } = useAuth();
  const [loading, setLoading] = useState(true);
  const [orders, setOrders] = useState<BranchOrder[]>([]);
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [formulas, setFormulas] = useState<FormulaOption[]>([]);
  const [debStockBags, setDebStockBags] = useState<Record<string, number>>({});
  const [dispatches, setDispatches] = useState<DispatchOption[]>([]);
  const [tab, setTab] = useState<'all' | 'pending' | 'production' | 'transit' | 'arrived'>('all');
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [saving, setSaving] = useState(false);

  // Dispatch / Arrival modal state
  const [dispatchModalOrder, setDispatchModalOrder] = useState<BranchOrder | null>(null);
  const [dispatchForm, setDispatchForm] = useState({ dispatch_order_id: '', dispatch_number: '', vehicle_reg: '', driver_name: '' });
  const [arrivalModalOrder, setArrivalModalOrder] = useState<BranchOrder | null>(null);
  const [receivedByName, setReceivedByName] = useState('');

  // Create form state
  const [newOrder, setNewOrder] = useState({
    branch_id: '',
    priority: 'normal' as 'normal' | 'urgent' | 'critical',
    needed_by_date: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10),
    notes: '',
    items: [{ formulation_id: '', qty_bags: 100 }],
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    const [ordersRes, branchesRes, formulasRes, fgRes, dispRes] = await Promise.all([
      supabase.from('branch_orders').select('*').order('requested_at', { ascending: false }).limit(200),
      supabase.from('branches').select('id, name, sage_warehouse_code').eq('is_active', true).order('name'),
      supabase.from('formulations').select('id, code, name, sage_code').eq('status', 'active').order('name'),
      supabase.from('sage_stock_balances').select('formulation_id, quantity').eq('warehouse_id', 17).not('formulation_id', 'is', null),
      supabase.from('dispatch_orders').select('id, dispatch_number, vehicle_registration, driver_name, status').order('created_at', { ascending: false }).limit(50),
    ]);

    if (!ordersRes.error && ordersRes.data) setOrders(ordersRes.data as BranchOrder[]);
    if (!branchesRes.error && branchesRes.data) setBranches(branchesRes.data as BranchOption[]);
    if (!formulasRes.error && formulasRes.data) setFormulas(formulasRes.data as FormulaOption[]);
    if (!dispRes.error && dispRes.data) setDispatches(dispRes.data as DispatchOption[]);
    if (!fgRes.error && fgRes.data) {
      const map: Record<string, number> = {};
      for (const r of fgRes.data as any[]) {
        if (r.formulation_id) map[r.formulation_id] = (map[r.formulation_id] || 0) + Number(r.quantity || 0);
      }
      setDebStockBags(map);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const stats = useMemo(() => {
    const active = orders.filter((o) => o.status !== 'cancelled');
    return {
      pending: active.filter((o) => o.status === 'requested' || o.status === 'approved').length,
      production: active.filter((o) => o.status === 'allocated_fg' || o.status === 'in_production').length,
      transit: active.filter((o) => o.status === 'dispatched' || o.status === 'in_transit').length,
      arrived: active.filter((o) => o.status === 'arrived_branch').length,
    };
  }, [orders]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (tab === 'pending' && !['requested', 'approved'].includes(o.status)) return false;
      if (tab === 'production' && !['allocated_fg', 'in_production'].includes(o.status)) return false;
      if (tab === 'transit' && !['dispatched', 'in_transit'].includes(o.status)) return false;
      if (tab === 'arrived' && o.status !== 'arrived_branch') return false;
      if (!q) return true;
      return (
        o.order_number.toLowerCase().includes(q) ||
        o.branch_name.toLowerCase().includes(q) ||
        o.branch_code.toLowerCase().includes(q) ||
        (o.dispatch_number || '').toLowerCase().includes(q) ||
        (o.items || []).some((i) => i.name.toLowerCase().includes(q) || i.code.toLowerCase().includes(q))
      );
    });
  }, [orders, tab, search]);

  async function submitNewOrder(e: FormEvent) {
    e.preventDefault();
    const branch = branches.find((b) => b.id === newOrder.branch_id);
    if (!branch) return toast.error('Select a branch');

    const resolvedItems: BranchOrderItem[] = [];
    for (const row of newOrder.items) {
      const f = formulas.find((x) => x.id === row.formulation_id);
      const bags = Math.round(Number(row.qty_bags || 0));
      if (!f || bags <= 0) continue;
      const match = String(f.name || '').match(/(\d+)\s*kg/i) || String(f.sage_code || f.code || '').match(/(\d+)$/);
      const bagKg = match ? bagSizeKg(match[1], 50) : 50;
      resolvedItems.push({
        formulation_id: f.id,
        code: f.sage_code || f.code,
        name: f.name,
        bag_size_kg: bagKg,
        qty_bags: bags,
        qty_kg: bags * bagKg,
      });
    }
    if (!resolvedItems.length) return toast.error('Add at least one finished product with bag quantity > 0');

    setSaving(true);
    try {
      const year = new Date().getFullYear();
      const { data: latest } = await supabase
        .from('branch_orders')
        .select('order_number')
        .like('order_number', `BO-${year}-%`)
        .order('order_number', { ascending: false })
        .limit(1)
        .maybeSingle();

      let nextNum = 1;
      if (latest?.order_number) {
        const parsed = parseInt(latest.order_number.split('-')[2] || '0', 10);
        if (Number.isFinite(parsed)) nextNum = parsed + 1;
      }
      const orderNumber = `BO-${year}-${String(nextNum).padStart(4, '0')}`;
      const totalBags = resolvedItems.reduce((s, i) => s + i.qty_bags, 0);
      const totalKg = resolvedItems.reduce((s, i) => s + i.qty_kg, 0);

      const { error } = await supabase.from('branch_orders').insert({
        order_number: orderNumber,
        branch_id: branch.id,
        branch_code: branch.sage_warehouse_code || branch.name.slice(0, 4).toUpperCase(),
        branch_name: branch.name,
        requested_by: user?.id || null,
        requested_by_name: profile?.full_name || user?.email?.split('@')[0] || 'Branch User',
        priority: newOrder.priority,
        needed_by_date: newOrder.needed_by_date || null,
        status: 'requested',
        items: resolvedItems,
        total_bags: totalBags,
        total_kg: totalKg,
        notes: newOrder.notes.trim() || null,
      });

      if (error) throw error;
      toast.success(`Created Branch Order ${orderNumber} (${totalBags} bags · ${totalKg.toLocaleString()} kg)`);
      setShowCreate(false);
      setNewOrder({
        branch_id: '',
        priority: 'normal',
        needed_by_date: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10),
        notes: '',
        items: [{ formulation_id: '', qty_bags: 100 }],
      });
      await loadAll();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to create branch order');
    } finally {
      setSaving(false);
    }
  }

  async function updateStatus(order: BranchOrder, nextStatus: OrderStatus) {
    const patch: Record<string, any> = { status: nextStatus, updated_at: new Date().toISOString() };
    if (nextStatus === 'approved') patch.approved_at = new Date().toISOString();
    const { error } = await supabase.from('branch_orders').update(patch).eq('id', order.id);
    if (error) return toast.error(error.message);
    toast.success(`${order.order_number} → ${nextStatus.replace('_', ' ')}`);
    await loadAll();
  }

  async function submitDispatchLink(e: FormEvent) {
    e.preventDefault();
    if (!dispatchModalOrder) return;
    setSaving(true);
    const linked = dispatches.find((d) => d.id === dispatchForm.dispatch_order_id);
    const { error } = await supabase
      .from('branch_orders')
      .update({
        status: 'dispatched',
        dispatch_order_id: linked?.id || null,
        dispatch_number: linked?.dispatch_number || dispatchForm.dispatch_number.trim() || null,
        vehicle_reg: linked?.vehicle_registration || dispatchForm.vehicle_reg.trim() || null,
        driver_name: linked?.driver_name || dispatchForm.driver_name.trim() || null,
        dispatched_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', dispatchModalOrder.id);
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success(`${dispatchModalOrder.order_number} marked Dispatched`);
    setDispatchModalOrder(null);
    await loadAll();
  }

  async function confirmArrival(e: FormEvent) {
    e.preventDefault();
    if (!arrivalModalOrder) return;
    setSaving(true);
    const { error } = await supabase
      .from('branch_orders')
      .update({
        status: 'arrived_branch',
        arrived_at: new Date().toISOString(),
        received_by_name: receivedByName.trim() || profile?.full_name || 'Branch Receiver',
        updated_at: new Date().toISOString(),
      })
      .eq('id', arrivalModalOrder.id);
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success(`${arrivalModalOrder.order_number} confirmed arrived at ${arrivalModalOrder.branch_name}!`);
    setArrivalModalOrder(null);
    setReceivedByName('');
    await loadAll();
  }

  return (
    <div className="space-y-5 p-1 sm:p-4 lg:p-6 max-w-[1600px] mx-auto">
      {/* Navy & Teal Command Hero */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] text-white shadow-xl shadow-slate-950/15">
        <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-500/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4 px-5 py-5 lg:px-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="border border-amber-400/50 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-amber-200">
                Branch Replenishment
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                <ShieldCheck className="h-3 w-3" /> End-to-End Branch Tracking
              </span>
            </div>
            <h1 className="mt-2 text-2xl font-extrabold tracking-tight text-white">Branch Ordering &amp; Delivery Tracking</h1>
            <p className="mt-1 max-w-2xl text-xs sm:text-sm text-slate-300">
              Reorder finished feeds by branch, check live DEB stock, track production &amp; dispatch, and confirm arrival at branch.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-white/10 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-[#f39200] px-4 py-2 text-xs sm:text-sm font-bold text-white hover:bg-[#d98100] shadow-sm"
            >
              <Plus className="h-4 w-4" /> New Branch Reorder
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 border-t border-white/10 bg-white/[0.03]">
          <div className="px-5 py-3.5 border-r border-b lg:border-b-0 border-white/10">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Pending / Approved</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-amber-300">{stats.pending}</p>
          </div>
          <div className="px-5 py-3.5 lg:border-r border-b lg:border-b-0 border-white/10">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">FG / In Production</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-sky-300">{stats.production}</p>
          </div>
          <div className="px-5 py-3.5 border-r border-white/10">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Dispatched / In Transit</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-teal-300">{stats.transit}</p>
          </div>
          <div className="px-5 py-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Arrived at Branch</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-emerald-300">{stats.arrived}</p>
          </div>
        </div>
      </section>

      {/* Filter Tabs & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200/80 bg-slate-100/80 p-1.5">
          {[
            { k: 'all', l: `All (${orders.length})` },
            { k: 'pending', l: `Pending (${stats.pending})` },
            { k: 'production', l: `FG / Production (${stats.production})` },
            { k: 'transit', l: `In Transit (${stats.transit})` },
            { k: 'arrived', l: `At Branch (${stats.arrived})` },
          ].map((t) => (
            <button
              key={t.k}
              type="button"
              onClick={() => setTab(t.k as any)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${tab === t.k ? 'bg-[#0c1b2a] text-white shadow-2xs' : 'text-slate-600 hover:bg-white'}`}
            >
              {t.l}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search BO#, branch, product, D-note..."
            className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-teal-600"
          />
        </div>
      </div>

      {/* Orders List with 6-Stage Visual Tracker */}
      <div className="space-y-3">
        {filtered.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center">
            <ClipboardList className="mx-auto h-10 w-10 text-slate-300" />
            <p className="mt-3 text-sm font-bold text-slate-700">No branch orders in this view</p>
            <p className="mt-1 text-xs text-slate-500">Click <strong>New Branch Reorder</strong> to request finished feed for a branch.</p>
          </div>
        ) : (
          filtered.map((order) => {
            const curStage = stageIndex(order.status);
            return (
              <div key={order.id} className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-base font-extrabold text-slate-900">{order.order_number}</span>
                      <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase ${STATUS_STYLE[order.status]}`}>
                        {order.status.replace('_', ' ')}
                      </span>
                      {order.priority !== 'normal' && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold uppercase text-rose-700">
                          <AlertTriangle className="h-3 w-3" /> {order.priority}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                      <Building2 className="h-4 w-4 text-teal-600" />
                      {order.branch_name} ({order.branch_code})
                      <span className="text-slate-300">·</span>
                      <span className="font-mono font-bold text-teal-700">{order.total_bags.toLocaleString()} bags ({order.total_kg.toLocaleString()} kg)</span>
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Requested by {order.requested_by_name || 'Branch'} on {new Date(order.requested_at).toLocaleDateString()}
                      {order.needed_by_date && ` · Needed by ${order.needed_by_date}`}
                      {order.dispatch_number && ` · Dispatch: ${order.dispatch_number}`}
                      {order.vehicle_reg && ` · Truck: ${order.vehicle_reg}`}
                      {order.received_by_name && ` · Received by: ${order.received_by_name}`}
                    </p>
                  </div>

                  {/* Stage Action Buttons */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {order.status === 'requested' && (
                      <button type="button" onClick={() => void updateStatus(order, 'approved')} className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-700">
                        Approve
                      </button>
                    )}
                    {(order.status === 'approved' || order.status === 'requested') && (
                      <>
                        <button type="button" onClick={() => void updateStatus(order, 'allocated_fg')} className="rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-teal-700">
                          Allocate FG
                        </button>
                        <button type="button" onClick={() => void updateStatus(order, 'in_production')} className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-700 hover:bg-indigo-100">
                          <Factory className="inline h-3.5 w-3.5 mr-1" /> Queue Production
                        </button>
                      </>
                    )}
                    {['approved', 'allocated_fg', 'in_production'].includes(order.status) && (
                      <button
                        type="button"
                        onClick={() => {
                          setDispatchModalOrder(order);
                          setDispatchForm({ dispatch_order_id: '', dispatch_number: '', vehicle_reg: '', driver_name: '' });
                        }}
                        className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-600"
                      >
                        <Truck className="inline h-3.5 w-3.5 mr-1" /> Dispatch
                      </button>
                    )}
                    {order.status === 'dispatched' && (
                      <button type="button" onClick={() => void updateStatus(order, 'in_transit')} className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-violet-700">
                        Mark In Transit
                      </button>
                    )}
                    {['dispatched', 'in_transit'].includes(order.status) && (
                      <button
                        type="button"
                        onClick={() => {
                          setArrivalModalOrder(order);
                          setReceivedByName('');
                        }}
                        className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                      >
                        <MapPin className="inline h-3.5 w-3.5 mr-1" /> Confirm At Branch
                      </button>
                    )}
                  </div>
                </div>

                {/* 6-Stage Progress Pipeline */}
                {order.status !== 'cancelled' && (
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 pt-1">
                    {STAGES.map((st, idx) => {
                      const done = idx <= curStage;
                      return (
                        <div
                          key={st.key}
                          className={`rounded-lg border px-2.5 py-1.5 text-center text-[11px] font-bold ${
                            done ? 'border-teal-500 bg-teal-50 text-teal-800' : 'border-slate-200 bg-slate-50 text-slate-400'
                          }`}
                        >
                          {done && <CheckCircle2 className="inline h-3 w-3 mr-1 text-teal-600" />}
                          {st.key === 'allocated_fg' && order.status === 'in_production' ? 'In Production' : st.label}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Order Items */}
                <div className="flex flex-wrap gap-2 pt-1">
                  {(order.items || []).map((item, idx) => (
                    <span key={idx} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs">
                      <Package className="h-3.5 w-3.5 text-slate-400" />
                      <strong className="text-slate-800">{item.name}</strong>
                      <span className="font-mono text-teal-700 font-bold">{item.qty_bags} bags</span>
                      <span className="text-slate-400">({item.qty_kg.toLocaleString()} kg)</span>
                    </span>
                  ))}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Create Branch Reorder Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs" onClick={() => setShowCreate(false)}>
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white">
              <div>
                <h2 className="text-lg font-extrabold">New Branch Reorder</h2>
                <p className="text-xs text-slate-300">Request finished feed from Production / DEB Dispatch</p>
              </div>
              <button type="button" onClick={() => setShowCreate(false)} className="rounded-lg bg-white/10 p-1.5 hover:bg-rose-500/80">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={submitNewOrder} className="flex-1 overflow-y-auto p-6 space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <label className="block text-xs font-semibold text-slate-600 sm:col-span-1">
                  Branch *
                  <select
                    required
                    value={newOrder.branch_id}
                    onChange={(e) => setNewOrder({ ...newOrder, branch_id: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
                  >
                    <option value="">Select branch...</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.sage_warehouse_code || 'BR'})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-600">
                  Priority
                  <select
                    value={newOrder.priority}
                    onChange={(e) => setNewOrder({ ...newOrder, priority: e.target.value as any })}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
                  >
                    <option value="normal">Normal</option>
                    <option value="urgent">Urgent</option>
                    <option value="critical">Critical (Out of Stock)</option>
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-600">
                  Needed By
                  <input
                    type="date"
                    value={newOrder.needed_by_date}
                    onChange={(e) => setNewOrder({ ...newOrder, needed_by_date: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
                  />
                </label>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-600">Finished Goods Requested</span>
                  <button
                    type="button"
                    onClick={() => setNewOrder({ ...newOrder, items: [...newOrder.items, { formulation_id: '', qty_bags: 50 }] })}
                    className="text-xs font-bold text-teal-700 hover:underline"
                  >
                    + Add Product
                  </button>
                </div>
                {newOrder.items.map((item, idx) => {
                  const availBags = item.formulation_id ? debStockBags[item.formulation_id] || 0 : null;
                  return (
                    <div key={idx} className="grid grid-cols-[1fr_110px_36px] items-center gap-2">
                      <select
                        required
                        value={item.formulation_id}
                        onChange={(e) => {
                          const next = [...newOrder.items];
                          next[idx] = { ...next[idx], formulation_id: e.target.value };
                          setNewOrder({ ...newOrder, items: next });
                        }}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                      >
                        <option value="">Select finished feed...</option>
                        {formulas.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name} ({f.sage_code || f.code}) {debStockBags[f.id] ? `· DEB: ${debStockBags[f.id]} bags` : ''}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min={1}
                        required
                        value={item.qty_bags}
                        onChange={(e) => {
                          const next = [...newOrder.items];
                          next[idx] = { ...next[idx], qty_bags: Number(e.target.value) || 0 };
                          setNewOrder({ ...newOrder, items: next });
                        }}
                        placeholder="Bags"
                        className="rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm font-bold text-right"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (newOrder.items.length === 1) return;
                          setNewOrder({ ...newOrder, items: newOrder.items.filter((_, i) => i !== idx) });
                        }}
                        className="p-2 text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                      {availBags !== null && (
                        <p className="col-span-3 text-[11px] text-slate-500">
                          DEB Dispatch stock available: <strong className={availBags >= item.qty_bags ? 'text-emerald-700' : 'text-amber-700'}>{availBags} bags</strong>
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              <label className="block text-xs font-semibold text-slate-600">
                Notes
                <input
                  value={newOrder.notes}
                  onChange={(e) => setNewOrder({ ...newOrder, notes: e.target.value })}
                  placeholder="Truck route, customer urgency, or branch remarks..."
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowCreate(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-lg bg-[#f39200] px-4 py-2 text-xs font-bold text-white hover:bg-[#d98100] disabled:opacity-60">
                  {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                  Submit Branch Reorder
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Dispatch Modal */}
      {dispatchModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs" onClick={() => setDispatchModalOrder(null)}>
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-800 bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="bg-gradient-to-r from-[#0a1829] to-[#0b2336] px-6 py-4 text-white">
              <h3 className="text-base font-extrabold">Dispatch {dispatchModalOrder.order_number}</h3>
              <p className="text-xs text-slate-300">{dispatchModalOrder.branch_name}</p>
            </div>
            <form onSubmit={submitDispatchLink} className="p-6 space-y-3">
              <label className="block text-xs font-semibold text-slate-600">
                Link Existing Dispatch Order (optional)
                <select
                  value={dispatchForm.dispatch_order_id}
                  onChange={(e) => setDispatchForm({ ...dispatchForm, dispatch_order_id: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                >
                  <option value="">Manual truck / D-Note entry...</option>
                  {dispatches.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.dispatch_number} {d.vehicle_registration ? `· ${d.vehicle_registration}` : ''} ({d.status})
                    </option>
                  ))}
                </select>
              </label>
              {!dispatchForm.dispatch_order_id && (
                <>
                  <label className="block text-xs font-semibold text-slate-600">
                    Dispatch / D-Note #
                    <input
                      value={dispatchForm.dispatch_number}
                      onChange={(e) => setDispatchForm({ ...dispatchForm, dispatch_number: e.target.value })}
                      placeholder="e.g. DN36995"
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block text-xs font-semibold text-slate-600">
                      Vehicle Reg
                      <input
                        value={dispatchForm.vehicle_reg}
                        onChange={(e) => setDispatchForm({ ...dispatchForm, vehicle_reg: e.target.value })}
                        placeholder="ABG 1234"
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                      />
                    </label>
                    <label className="block text-xs font-semibold text-slate-600">
                      Driver
                      <input
                        value={dispatchForm.driver_name}
                        onChange={(e) => setDispatchForm({ ...dispatchForm, driver_name: e.target.value })}
                        placeholder="Driver name"
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                      />
                    </label>
                  </div>
                </>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setDispatchModalOrder(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-white hover:bg-amber-600">
                  Confirm Dispatched
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Arrival Confirmation Modal */}
      {arrivalModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs" onClick={() => setArrivalModalOrder(null)}>
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-800 bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="bg-gradient-to-r from-[#0a1829] to-[#0b2336] px-6 py-4 text-white">
              <h3 className="text-base font-extrabold">Confirm Arrival at {arrivalModalOrder.branch_name}</h3>
              <p className="text-xs text-slate-300">{arrivalModalOrder.order_number} · {arrivalModalOrder.total_bags} bags</p>
            </div>
            <form onSubmit={confirmArrival} className="p-6 space-y-4">
              <label className="block text-xs font-semibold text-slate-600">
                Received By (Branch Manager / Clerk) *
                <input
                  required
                  value={receivedByName}
                  onChange={(e) => setReceivedByName(e.target.value)}
                  placeholder="Full name of receiver at branch"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setArrivalModalOrder(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700">
                  Confirm At Branch
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
