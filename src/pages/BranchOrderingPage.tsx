import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Eye,
  FileText,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { canAccessPath, isMatthewJongaInventoryUser } from '../lib/roleAccess';
import { bagSizeKg, bagsFromKg } from '../lib/bagUnits';
import NewBranchReorderModal, {
  inferBagKg,
  type BranchOption,
  type DebStockEntry,
  type FormulaOption,
  type NonFeedOrderItem,
  type ReorderDraftPayload,
} from '../components/branch/NewBranchReorderModal';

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
  extra_items?: NonFeedOrderItem[];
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

interface LinkedDispatchItem {
  id: string;
  dispatch_order_id: string;
  formulation_id: string | null;
  quantity: number;
  quantity_bags: number | null;
  bag_size_kg: number | null;
  received_qty: number | null;
  damaged_qty: number | null;
}

interface LinkedDispatch {
  id: string;
  branch_order_id: string | null;
  dispatch_number: string;
  physical_dnote_number: string | null;
  hfdn_reference: string | null;
  vehicle_number: string | null;
  driver_name: string | null;
  dispatch_date: string;
  status: string;
  total_weight: number;
  ibt_transit_status?: string | null;
  ibt_transit_reference?: string | null;
  branch_confirmation_status?: string | null;
  accounts_posting_status?: string | null;
  dispatch_items?: LinkedDispatchItem[];
}

interface LineFulfilment {
  formulation_id: string;
  code: string;
  name: string;
  bag_size_kg: number;
  requested_bags: number;
  dispatched_bags: number;
  received_bags: number;
  damaged_bags: number;
  outstanding_bags: number;
}

function computeOrderFulfilment(order: BranchOrder, linked: LinkedDispatch[]) {
  const activeDispatches = linked.filter((d) => d.status !== 'cancelled');
  const lines: LineFulfilment[] = (order.items || []).map((item) => {
    const packKg = bagSizeKg(item.bag_size_kg, 50);
    let dispatched = 0;
    let received = 0;
    let damaged = 0;
    let effectiveCommitted = 0;

    for (const d of activeDispatches) {
      const matching = (d.dispatch_items || []).filter((di) => di.formulation_id === item.formulation_id);
      for (const di of matching) {
        const linePack = bagSizeKg(di.bag_size_kg, packKg);
        const dispBags = Math.round(Number(di.quantity_bags ?? bagsFromKg(Number(di.quantity || 0), linePack)));
        dispatched += dispBags;

        if (d.branch_confirmation_status === 'confirmed') {
          const recBags = Math.round(
            di.received_qty != null ? bagsFromKg(Number(di.received_qty), linePack) : dispBags
          );
          const dmgBags = Math.round(
            di.damaged_qty != null ? bagsFromKg(Number(di.damaged_qty), linePack) : 0
          );
          received += recBags;
          damaged += dmgBags;
          // Confirmed good receipt counts as fulfilled; short/damaged bags reopen as outstanding
          effectiveCommitted += Math.max(0, recBags - dmgBags);
        } else {
          // Open / in-transit dispatch reserves dispatched bags until receipt is confirmed
          effectiveCommitted += dispBags;
        }
      }
    }

    const outstanding = Math.max(0, Math.round(item.qty_bags) - effectiveCommitted);
    return {
      formulation_id: item.formulation_id,
      code: item.code,
      name: item.name,
      bag_size_kg: packKg,
      requested_bags: Math.round(item.qty_bags),
      dispatched_bags: dispatched,
      received_bags: received,
      damaged_bags: damaged,
      outstanding_bags: outstanding,
    };
  });

  const requestedTotal = lines.reduce((s, l) => s + l.requested_bags, 0);
  const dispatchedTotal = lines.reduce((s, l) => s + l.dispatched_bags, 0);
  const receivedTotal = lines.reduce((s, l) => s + l.received_bags, 0);
  const damagedTotal = lines.reduce((s, l) => s + l.damaged_bags, 0);
  const outstandingTotal = lines.reduce((s, l) => s + l.outstanding_bags, 0);

  let label = 'Pending Approval';
  let tone = 'bg-slate-100 text-slate-700 border-slate-200';
  if (order.status === 'cancelled') {
    label = 'Cancelled';
    tone = 'bg-rose-50 text-rose-700 border-rose-200';
  } else if (order.status === 'requested') {
    label = 'Pending Approval';
    tone = 'bg-amber-50 text-amber-800 border-amber-200';
  } else if (activeDispatches.length === 0) {
    label = 'Approved · Ready for D-Note';
    tone = 'bg-sky-50 text-sky-800 border-sky-200';
  } else if (outstandingTotal === 0 && activeDispatches.every((d) => d.accounts_posting_status === 'approved')) {
    label = 'Fulfilled · Posted to Sage';
    tone = 'bg-emerald-50 text-emerald-700 border-emerald-200';
  } else if (outstandingTotal === 0 && activeDispatches.every((d) => d.branch_confirmation_status === 'confirmed')) {
    label = 'Received · Awaiting Finance IBT';
    tone = 'bg-teal-50 text-teal-800 border-teal-200';
  } else if (outstandingTotal > 0 && activeDispatches.some((d) => d.branch_confirmation_status === 'confirmed')) {
    label = `Short / Partial · ${outstandingTotal} bags open`;
    tone = 'bg-amber-100 text-amber-900 border-amber-300';
  } else if (outstandingTotal > 0) {
    label = `Partial Dispatch · ${outstandingTotal} bags open`;
    tone = 'bg-indigo-50 text-indigo-800 border-indigo-200';
  } else {
    label = 'In Transit / Dispatched';
    tone = 'bg-sky-50 text-sky-800 border-sky-200';
  }

  return {
    lines,
    activeDispatches,
    requestedTotal,
    dispatchedTotal,
    receivedTotal,
    damagedTotal,
    outstandingTotal,
    label,
    tone,
  };
}

function safeFormatDate(val: string | null | undefined, pattern: string): string {
  if (!val) return '—';
  const d = new Date(val);
  if (!Number.isFinite(d.getTime())) return '—';
  return format(d, pattern);
}

function renderDispatchSteps(d: LinkedDispatch) {
  const ibtPosted = d.ibt_transit_status === 'posted';
  const ibtQueued = d.ibt_transit_status === 'queued';
  const branchConfirmed = d.branch_confirmation_status === 'confirmed';
  const sagePosted = d.accounts_posting_status === 'approved';

  const steps = [
    { label: 'D-Note', done: true, active: false },
    { label: 'GIT IBT', done: ibtPosted || sagePosted, active: ibtQueued },
    { label: 'Transit', done: ['in_transit', 'delivered'].includes(d.status) || ibtPosted, active: false },
    { label: 'Branch', done: branchConfirmed, active: false },
    { label: 'Sage', done: sagePosted, active: false },
  ];

  return (
    <div className="flex flex-wrap items-center gap-1">
      {steps.map((s, idx) => (
        <div key={s.label} className="flex items-center">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold whitespace-nowrap ${
              s.done
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : s.active
                  ? 'bg-amber-50 text-amber-800 border border-amber-200'
                  : 'bg-slate-50 text-slate-400 border border-slate-200/80'
            }`}
          >
            {s.done ? <Check className="h-2.5 w-2.5" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
            {s.label}
          </span>
          {idx < steps.length - 1 && <div className={`mx-0.5 h-px w-2 ${s.done ? 'bg-emerald-300' : 'bg-slate-200'}`} />}
        </div>
      ))}
    </div>
  );
}

export default function BranchOrderingPage() {
  const { user, profile } = useAuth();
  const navigate = useNavigate();

  const role = (profile?.role || '').toLowerCase();
  const isMatthewJonga = isMatthewJongaInventoryUser(profile);
  const isAdmin = ['admin', 'administrator', 'md', 'managing_director'].includes(role) || isMatthewJonga;
  const canDeleteOrder = ['admin', 'administrator'].includes(role) || isMatthewJonga;
  const isHeadOfficeRole = ['admin', 'administrator', 'md', 'managing_director', 'finance', 'accountant', 'production_manager', 'logistics'].includes(role) || isMatthewJonga;
  const scopedBranchId: string | null = !isHeadOfficeRole && (profile as any)?.branch_id ? String((profile as any).branch_id) : null;
  const canApproveReorder = ['admin', 'md', 'finance', 'accountant', 'production_manager', 'logistics'].includes(role) || isMatthewJonga;
  const canCreateDNote = canAccessPath(profile?.role, '/dispatch', profile);

  const [loading, setLoading] = useState(true);
  const [orders, setOrders] = useState<BranchOrder[]>([]);
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [formulas, setFormulas] = useState<FormulaOption[]>([]);
  const [debStock, setDebStock] = useState<Record<string, DebStockEntry>>({});
  const [linkedDispatches, setLinkedDispatches] = useState<LinkedDispatch[]>([]);

  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'open_dispatch' | 'in_transit' | 'fulfilled'>('all');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [search, setSearch] = useState('');

  const [showCreate, setShowCreate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [detailOrderId, setDetailOrderId] = useState<string | null>(null);
  const [addingDetailLine, setAddingDetailLine] = useState(false);
  const [detailNewFormulaId, setDetailNewFormulaId] = useState('');
  const [detailNewBags, setDetailNewBags] = useState('');
  const [editingLineBags, setEditingLineBags] = useState<Record<string, string>>({});
  const [mutatingOrder, setMutatingOrder] = useState(false);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);

    // 1. Fast path: load branch_orders + only linked branch dispatches immediately so cards appear in ~150ms
    const ordersPromise = supabase
      .from('branch_orders')
      .select('*')
      .order('requested_at', { ascending: false })
      .limit(100)
      .then((res) => {
        if (!res.error && res.data) setOrders(res.data as BranchOrder[]);
        if (!silent) setLoading(false);
      });

    const linkedDispPromise = supabase
      .from('dispatch_orders')
      .select(
        'id, branch_order_id, dispatch_number, physical_dnote_number, hfdn_reference, vehicle_number, driver_name, dispatch_date, status, total_weight, ibt_transit_status, ibt_transit_reference, branch_confirmation_status, accounts_posting_status, dispatch_items(id, dispatch_order_id, formulation_id, quantity, quantity_bags, bag_size_kg, received_qty, damaged_qty)'
      )
      .not('branch_order_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(100)
      .then((res) => {
        if (!res.error && res.data) setLinkedDispatches(res.data as LinkedDispatch[]);
      });

    // 2. Background metadata for modal & filters (never blocks initial queue render)
    const metaPromise = Promise.all([
      supabase.from('branches').select('id, name, sage_warehouse_code').eq('is_active', true).order('name'),
      supabase.from('formulations').select('id, code, name, sage_code, version').neq('status', 'archived').order('name'),
      supabase
        .from('sage_stock_balances')
        .select('formulation_id, sage_code, quantity, last_synced_at')
        .eq('warehouse_id', 17),
    ]).then(([branchesRes, formulasRes, fgRes]) => {
      if (!branchesRes.error && branchesRes.data) setBranches(branchesRes.data as BranchOption[]);
      if (!formulasRes.error && formulasRes.data) {
        // Deduplicate by sage_code/code keeping the latest version so every SKU appears once cleanly
        const byCode = new Map<string, any>();
        for (const f of formulasRes.data as any[]) {
          const key = String(f.sage_code || f.code || f.id).trim().toUpperCase();
          const prev = byCode.get(key);
          if (!prev || Number(f.version || 0) >= Number(prev.version || 0)) {
            byCode.set(key, f);
          }
        }
        setFormulas(Array.from(byCode.values()).sort((a, b) => a.name.localeCompare(b.name)) as FormulaOption[]);
      }
      if (!fgRes.error && fgRes.data) {
        const map: Record<string, DebStockEntry> = {};
        for (const r of fgRes.data as any[]) {
          const entry: DebStockEntry = { kg: Number(r.quantity || 0), lastSyncedAt: r.last_synced_at || null };
          const codeKey = String(r.sage_code || '').trim().toUpperCase();
          if (codeKey) map[codeKey] = entry;
          if (r.formulation_id) map[r.formulation_id] = entry;
        }
        setDebStock(map);
      }
    });

    await Promise.all([ordersPromise, linkedDispPromise, metaPromise]);
    if (!silent) setLoading(false);
  }, []);

  useEffect(() => {
    void loadAll();
    const channel = supabase
      .channel('branch-ordering-live-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'branch_orders' }, () => void loadAll(true))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dispatch_orders' }, () => void loadAll(true))
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [loadAll]);

  const dispatchesByOrder = useMemo(() => {
    const map = new Map<string, LinkedDispatch[]>();
    for (const o of orders) {
      const matches = linkedDispatches.filter(
        (d) => d.branch_order_id === o.id || (o.dispatch_order_id && d.id === o.dispatch_order_id)
      );
      map.set(o.id, matches);
    }
    return map;
  }, [orders, linkedDispatches]);

  const enrichedOrders = useMemo(
    () =>
      orders.map((order) => {
        const linked = dispatchesByOrder.get(order.id) || [];
        const fulfilment = computeOrderFulfilment(order, linked);
        return { order, fulfilment };
      }),
    [orders, dispatchesByOrder]
  );

  const stats = useMemo(() => {
    let pending = 0;
    let readyForDNote = 0;
    let inTransit = 0;
    let fulfilled = 0;
    for (const { order, fulfilment } of enrichedOrders) {
      if (order.status === 'cancelled') continue;
      if (order.status === 'requested') pending += 1;
      else if (fulfilment.outstandingTotal > 0) readyForDNote += 1;
      else if (fulfilment.activeDispatches.every((d) => d.accounts_posting_status === 'approved')) fulfilled += 1;
      else inTransit += 1;
    }
    return { pending, readyForDNote, inTransit, fulfilled };
  }, [enrichedOrders]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enrichedOrders.filter(({ order, fulfilment }) => {
      if (scopedBranchId && order.branch_id !== scopedBranchId) return false;
      if (branchFilter !== 'all' && order.branch_id !== branchFilter) return false;
      if (priorityFilter !== 'all' && order.priority !== priorityFilter) return false;
      if (statusFilter === 'pending' && order.status !== 'requested') return false;
      if (statusFilter === 'open_dispatch' && (order.status === 'requested' || order.status === 'cancelled' || fulfilment.outstandingTotal <= 0)) return false;
      if (statusFilter === 'in_transit' && (fulfilment.activeDispatches.length === 0 || fulfilment.activeDispatches.every((d) => d.accounts_posting_status === 'approved'))) return false;
      if (statusFilter === 'fulfilled' && !(fulfilment.outstandingTotal === 0 && fulfilment.activeDispatches.length > 0 && fulfilment.activeDispatches.every((d) => d.accounts_posting_status === 'approved'))) return false;

      if (!q) return true;
      return (
        order.order_number.toLowerCase().includes(q) ||
        order.branch_name.toLowerCase().includes(q) ||
        order.branch_code.toLowerCase().includes(q) ||
        fulfilment.activeDispatches.some((d) => d.dispatch_number.toLowerCase().includes(q) || (d.ibt_transit_reference || '').toLowerCase().includes(q)) ||
        (order.items || []).some((i) => i.name.toLowerCase().includes(q) || i.code.toLowerCase().includes(q))
      );
    });
  }, [enrichedOrders, branchFilter, priorityFilter, statusFilter, search]);

  const detailEntry = useMemo(
    () => enrichedOrders.find((e) => e.order.id === detailOrderId) || null,
    [enrichedOrders, detailOrderId]
  );

  async function handleCreateReorder(payload: ReorderDraftPayload): Promise<boolean> {
    const branch = branches.find((b) => b.id === payload.branch_id);
    if (!branch) {
      toast.error('Select a valid destination branch.');
      return false;
    }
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
      const totalBags = payload.items.reduce((s, i) => s + i.qty_bags, 0);
      const totalKg = payload.items.reduce((s, i) => s + i.qty_kg, 0);

      const { error } = await supabase.from('branch_orders').insert({
        order_number: orderNumber,
        branch_id: branch.id,
        branch_code: branch.sage_warehouse_code || branch.name.slice(0, 4).toUpperCase(),
        branch_name: branch.name,
        requested_by: user?.id || null,
        requested_by_name: profile?.full_name || user?.email?.split('@')[0] || 'Branch User',
        priority: payload.priority,
        needed_by_date: payload.needed_by_date || null,
        status: 'requested',
        items: payload.items,
        extra_items: payload.extra_items || [],
        total_bags: totalBags,
        total_kg: totalKg,
        notes: payload.notes || null,
      });
      if (error) throw error;
      const extraNote = payload.extra_items?.length ? ` + ${payload.extra_items.length} non-feed item(s)` : '';
      toast.success(`Created Branch Reorder ${orderNumber} (${totalBags.toLocaleString()} bags · ${totalKg.toLocaleString()} kg${extraNote})`);
      await loadAll(true);
      return true;
    } catch (err: any) {
      toast.error(err?.message || 'Failed to create branch reorder');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function approveReorder(order: BranchOrder) {
    if (!canApproveReorder) {
      toast.error('You do not have permission to approve branch reorders.');
      return;
    }
    const { error } = await supabase
      .from('branch_orders')
      .update({
        status: 'approved',
        approved_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', order.id)
      .eq('status', 'requested');
    if (error) return toast.error(error.message);
    toast.success(`${order.order_number} approved — ready to Create D-Note`);
    await loadAll(true);
  }

  function openCreateDNoteForOrder(order: BranchOrder) {
    if (!canCreateDNote) {
      toast.error('You do not have dispatch permission to create a D-Note.');
      return;
    }
    navigate(`/dispatch?fromReorder=${encodeURIComponent(order.id)}`);
  }

  async function saveOrderItems(order: BranchOrder, nextItems: BranchOrderItem[], successMsg: string) {
    if (!isAdmin) return;
    if (nextItems.length === 0) {
      toast.error('A reorder must keep at least 1 product line (or use Delete Reorder).');
      return;
    }
    setMutatingOrder(true);
    try {
      const totalBags = nextItems.reduce((s, i) => s + i.qty_bags, 0);
      const totalKg = nextItems.reduce((s, i) => s + i.qty_kg, 0);
      const { error } = await supabase
        .from('branch_orders')
        .update({
          items: nextItems,
          total_bags: totalBags,
          total_kg: totalKg,
          updated_at: new Date().toISOString(),
        })
        .eq('id', order.id);
      if (error) throw error;
      toast.success(successMsg);
      await loadAll(true);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update reorder lines.');
    } finally {
      setMutatingOrder(false);
    }
  }

  async function handleAdminAddLine(order: BranchOrder) {
    const f = formulas.find((x) => x.id === detailNewFormulaId);
    const bags = Math.round(Number(detailNewBags || 0));
    if (!f) return toast.error('Select a product to add.');
    if (!Number.isInteger(bags) || bags <= 0) return toast.error('Enter a positive whole number of bags.');
    if ((order.items || []).some((i) => i.formulation_id === f.id)) {
      return toast.error(`${f.name} is already on ${order.order_number}. Edit its quantity instead.`);
    }
    const packKg = inferBagKg(f.name, f.sage_code || f.code);
    const nextItems: BranchOrderItem[] = [
      ...(order.items || []),
      {
        formulation_id: f.id,
        code: f.sage_code || f.code,
        name: f.name,
        bag_size_kg: packKg,
        qty_bags: bags,
        qty_kg: bags * packKg,
      },
    ];
    await saveOrderItems(order, nextItems, `Added ${bags} bags of ${f.name} to ${order.order_number}`);
    setAddingDetailLine(false);
    setDetailNewFormulaId('');
    setDetailNewBags('');
  }

  async function handleAdminEditLineBags(order: BranchOrder, formulationId: string, rawVal: string, minDispatched: number) {
    const bags = Math.round(Number(rawVal || 0));
    if (!Number.isInteger(bags) || bags <= 0) {
      toast.error('Enter a positive whole number of bags.');
      return;
    }
    if (bags < minDispatched) {
      toast.error(`Cannot set below already dispatched bags (${minDispatched}).`);
      return;
    }
    const cur = (order.items || []).find((i) => i.formulation_id === formulationId);
    if (!cur || cur.qty_bags === bags) return;
    const nextItems = (order.items || []).map((i) =>
      i.formulation_id === formulationId ? { ...i, qty_bags: bags, qty_kg: bags * i.bag_size_kg } : i
    );
    await saveOrderItems(order, nextItems, `Updated ${cur.name} to ${bags} bags`);
  }

  async function handleAdminRemoveLine(order: BranchOrder, formulationId: string, dispatchedBags: number) {
    if (dispatchedBags > 0) {
      toast.error('Cannot remove a product that already has dispatched bags.');
      return;
    }
    const cur = (order.items || []).find((i) => i.formulation_id === formulationId);
    const nextItems = (order.items || []).filter((i) => i.formulation_id !== formulationId);
    await saveOrderItems(order, nextItems, `Removed ${cur?.name || 'product'} from ${order.order_number}`);
  }

  async function handleAdminDeleteOrder(order: BranchOrder, linkedCount: number) {
    if (!canDeleteOrder) return;
    if (linkedCount > 0) {
      toast.error('Cannot delete a reorder that already has linked D-Notes.');
      return;
    }
    if (!window.confirm(`Delete branch reorder ${order.order_number} (${order.branch_name})? This cannot be undone.`)) return;
    setMutatingOrder(true);
    try {
      const { error } = await supabase.from('branch_orders').delete().eq('id', order.id);
      if (error) throw error;
      toast.success(`Deleted ${order.order_number}`);
      setDetailOrderId(null);
      await loadAll(true);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete reorder.');
    } finally {
      setMutatingOrder(false);
    }
  }

  return (
    <div className="space-y-4 p-1 sm:p-4 lg:p-6 max-w-[1600px] mx-auto">
      {/* Executive Navy Hero */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] text-white shadow-xl shadow-slate-950/15">
        <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-500/10 blur-3xl" />
        <div className="pointer-events-none absolute -left-16 bottom-0 h-44 w-44 rounded-full bg-[#f39200]/10 blur-3xl" />

        <div className="relative flex flex-wrap items-center justify-between gap-4 px-5 py-4 lg:px-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-200">
                Branch Replenishment
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-teal-400/30 bg-teal-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-teal-300">
                <ShieldCheck className="h-3 w-3" /> Linked to Live Dispatch &amp; Sage IBT
              </span>
            </div>
            <h1 className="mt-1.5 text-xl sm:text-2xl font-extrabold tracking-tight text-white">
              Branch Ordering &amp; Delivery Tracking
            </h1>
            <p className="mt-0.5 max-w-2xl text-xs text-slate-300">
              Submit branch feed reorders, hand approved orders directly into D-Notes, and track live D-Note → GIT IBT → Transit → Branch → Sage progress.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#f39200] px-4 py-2 text-xs font-extrabold text-white shadow-md shadow-amber-950/30 hover:bg-[#d98100]"
            >
              <Plus className="h-4 w-4" /> New Branch Reorder
            </button>
          </div>
        </div>

        <div className="relative grid grid-cols-2 lg:grid-cols-4 border-t border-white/10 bg-white/[0.03]">
          <div className="px-5 py-3 border-r border-b lg:border-b-0 border-white/10">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Pending Approval</p>
            <p className="mt-0.5 text-xl font-extrabold tabular-nums text-amber-300">{stats.pending}</p>
          </div>
          <div className="px-5 py-3 lg:border-r border-b lg:border-b-0 border-white/10">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Open for D-Note</p>
            <p className="mt-0.5 text-xl font-extrabold tabular-nums text-sky-300">{stats.readyForDNote}</p>
          </div>
          <div className="px-5 py-3 border-r border-white/10">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">In Transit / Confirming</p>
            <p className="mt-0.5 text-xl font-extrabold tabular-nums text-teal-300">{stats.inTransit}</p>
          </div>
          <div className="px-5 py-3">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Fulfilled in Sage</p>
            <p className="mt-0.5 text-xl font-extrabold tabular-nums text-emerald-300">{stats.fulfilled}</p>
          </div>
        </div>
      </section>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-slate-200 bg-white p-2.5 shadow-2xs">
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 p-1">
          {[
            { k: 'all', l: `All (${orders.length})` },
            { k: 'pending', l: `Pending (${stats.pending})` },
            { k: 'open_dispatch', l: `Open for D-Note (${stats.readyForDNote})` },
            { k: 'in_transit', l: `In Transit (${stats.inTransit})` },
            { k: 'fulfilled', l: `Fulfilled (${stats.fulfilled})` },
          ].map((t) => (
            <button
              key={t.k}
              type="button"
              onClick={() => setStatusFilter(t.k as any)}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                statusFilter === t.k ? 'bg-[#0a1829] text-white shadow-2xs' : 'text-slate-600 hover:bg-white'
              }`}
            >
              {t.l}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 flex-1 justify-end">
          {!scopedBranchId && (
            <select
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="rounded-xl border border-slate-300 bg-slate-50/70 px-3 py-1.5 text-xs font-semibold text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none"
            >
              <option value="all">All Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}
          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="rounded-xl border border-slate-300 bg-slate-50/70 px-3 py-1.5 text-xs font-semibold text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none"
          >
            <option value="all">All Priorities</option>
            <option value="critical">Critical</option>
            <option value="urgent">Urgent</option>
            <option value="normal">Normal</option>
          </select>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search BO#, branch, SKU, DSP#..."
              className="w-full rounded-xl border border-slate-300 bg-slate-50/70 pl-8 pr-3 py-1.5 text-xs font-medium outline-none focus:border-teal-600 focus:bg-white"
            />
          </div>
        </div>
      </div>

      {/* Reorder Queue */}
      <div className="space-y-3">
        {loading && orders.length === 0 ? (
          <div className="space-y-2">
            {[0, 1].map((n) => (
              <div key={n} className="h-16 animate-pulse rounded-2xl border border-slate-200 bg-white p-4" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center">
            <ClipboardList className="mx-auto h-10 w-10 text-slate-300" />
            <p className="mt-3 text-sm font-extrabold text-slate-700">No branch reorders match your filter</p>
            <p className="mt-1 text-xs text-slate-500">Click <strong>New Branch Reorder</strong> to request finished feed for a branch.</p>
          </div>
        ) : (
          <>
            {/* Desktop Clean Executive Table */}
            <div className="hidden lg:block overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#0a1829] text-[10px] font-bold uppercase tracking-wider text-slate-300">
                    <th className="px-4 py-3">Order Ref</th>
                    <th className="px-4 py-3">Destination Branch</th>
                    <th className="px-4 py-3">Order Summary</th>
                    <th className="px-4 py-3">Needed By</th>
                    <th className="px-4 py-3">Status &amp; Tracking</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filtered.map(({ order, fulfilment }) => {
                    const latestDispatch = fulfilment.activeDispatches[0] || null;
                    const mt = (order.total_kg / 1000).toFixed(2);
                    const lineCount = fulfilment.lines.length;
                    return (
                      <tr
                        key={order.id}
                        className="group transition-colors hover:bg-slate-50/90"
                      >
                        <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setDetailOrderId(order.id)}
                              className="font-mono text-sm font-extrabold text-[#0a1829] hover:text-teal-700 hover:underline"
                            >
                              {order.order_number}
                            </button>
                            {order.priority !== 'normal' && (
                              <span
                                className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                                  order.priority === 'critical'
                                    ? 'bg-rose-100 text-rose-700'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                <AlertTriangle className="h-2.5 w-2.5" /> {order.priority}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-400">
                            {safeFormatDate(order.requested_at, 'dd MMM yyyy · HH:mm')}
                          </p>
                        </td>

                        <td className="px-4 py-3.5 align-middle">
                          <div className="flex items-center gap-2">
                            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-teal-50 text-teal-700 border border-teal-200/70">
                              <Building2 className="h-3.5 w-3.5" />
                            </span>
                            <div>
                              <p className="font-bold text-slate-900 leading-tight">{order.branch_name}</p>
                              <p className="font-mono text-[10px] font-semibold text-slate-400">{order.branch_code}</p>
                            </div>
                          </div>
                        </td>

                        <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                          <div className="flex items-baseline gap-1.5">
                            <span className="font-mono text-sm font-extrabold text-teal-700">
                              {fulfilment.requestedTotal.toLocaleString()} bags
                            </span>
                            <span className="text-[11px] text-slate-400">({mt} MT)</span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-500">
                            <button
                              type="button"
                              onClick={() => setDetailOrderId(order.id)}
                              className="inline-flex items-center gap-1 font-semibold text-slate-600 hover:text-teal-700 hover:underline"
                            >
                              <Package className="h-3 w-3 text-slate-400" />
                              {lineCount} {lineCount === 1 ? 'product' : 'products'}
                            </button>
                            {(order.extra_items?.length || 0) > 0 && (
                              <span className="rounded bg-teal-50 border border-teal-200 px-1.5 py-0.5 text-[10px] font-bold text-teal-800">
                                +{order.extra_items!.length} non-feed
                              </span>
                            )}
                            {fulfilment.dispatchedTotal > 0 && (
                              <span className="font-mono text-[10px] text-slate-500">
                                · Sent {fulfilment.dispatchedTotal} · Open{' '}
                                <strong className={fulfilment.outstandingTotal > 0 ? 'text-amber-700' : 'text-emerald-700'}>
                                  {fulfilment.outstandingTotal}
                                </strong>
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-4 py-3.5 align-middle whitespace-nowrap">
                          {order.needed_by_date ? (
                            <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-slate-700">
                              <Calendar className="h-3.5 w-3.5 text-slate-400" />
                              {order.needed_by_date}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>

                        <td className="px-4 py-3.5 align-middle">
                          <div className="flex flex-col gap-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-extrabold ${fulfilment.tone}`}>
                                {fulfilment.label}
                              </span>
                              {latestDispatch && (
                                <Link
                                  to={`/dispatch?dispatchId=${encodeURIComponent(latestDispatch.id)}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] font-bold text-slate-700 hover:border-teal-300 hover:text-teal-700"
                                >
                                  <FileText className="h-2.5 w-2.5 text-teal-600" />
                                  {latestDispatch.dispatch_number}
                                  {fulfilment.activeDispatches.length > 1 && ` +${fulfilment.activeDispatches.length - 1}`}
                                </Link>
                              )}
                            </div>
                            {latestDispatch && renderDispatchSteps(latestDispatch)}
                          </div>
                        </td>

                        <td className="px-4 py-3.5 align-middle whitespace-nowrap text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {order.status === 'requested' && canApproveReorder && (
                              <button
                                type="button"
                                onClick={() => void approveReorder(order)}
                                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-[11px] font-extrabold text-white shadow-2xs hover:bg-sky-700"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                              </button>
                            )}

                            {order.status !== 'requested' &&
                              order.status !== 'cancelled' &&
                              fulfilment.outstandingTotal > 0 &&
                              canCreateDNote && (
                                <button
                                  type="button"
                                  onClick={() => openCreateDNoteForOrder(order)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#f39200] px-3 py-1.5 text-[11px] font-extrabold text-white shadow-2xs hover:bg-[#d98100]"
                                >
                                  <Truck className="h-3.5 w-3.5" />
                                  {fulfilment.activeDispatches.length > 0
                                    ? `D-Note (${fulfilment.outstandingTotal})`
                                    : 'Create D-Note'}
                                </button>
                              )}

                            <button
                              type="button"
                              onClick={() => setDetailOrderId(order.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                            >
                              <Eye className="h-3.5 w-3.5" /> View
                            </button>

                            {canDeleteOrder && (
                              <button
                                type="button"
                                disabled={mutatingOrder || fulfilment.activeDispatches.length > 0}
                                onClick={() => void handleAdminDeleteOrder(order, fulfilment.activeDispatches.length)}
                                title={
                                  fulfilment.activeDispatches.length > 0
                                    ? 'Cannot delete: order already has a linked D-Note'
                                    : `Delete ${order.order_number}`
                                }
                                className="inline-flex items-center justify-center rounded-lg border border-rose-200 bg-rose-50/70 p-1.5 text-rose-600 hover:bg-rose-100 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-35"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile / Tablet Compact Cards */}
            <div className="lg:hidden space-y-2.5">
              {filtered.map(({ order, fulfilment }) => {
                const latestDispatch = fulfilment.activeDispatches[0] || null;
                const mt = (order.total_kg / 1000).toFixed(2);
                const lineCount = fulfilment.lines.length;
                return (
                  <div
                    key={order.id}
                    className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailOrderId(order.id)}
                            className="font-mono text-sm font-extrabold text-[#0a1829] hover:text-teal-700"
                          >
                            {order.order_number}
                          </button>
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-extrabold ${fulfilment.tone}`}>
                            {fulfilment.label}
                          </span>
                        </div>
                        <p className="mt-1 text-xs font-bold text-slate-800">
                          {order.branch_name} <span className="font-mono text-slate-400">({order.branch_code})</span>
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono text-sm font-extrabold text-teal-700">
                          {fulfilment.requestedTotal.toLocaleString()} bags
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {lineCount} {lineCount === 1 ? 'item' : 'items'} · {mt} MT
                        </p>
                      </div>
                    </div>

                    {latestDispatch && (
                      <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-2 space-y-1.5">
                        <Link
                          to={`/dispatch?dispatchId=${encodeURIComponent(latestDispatch.id)}`}
                          className="inline-flex items-center gap-1 font-mono text-[11px] font-extrabold text-slate-900"
                        >
                          <FileText className="h-3 w-3 text-teal-600" /> {latestDispatch.dispatch_number}
                        </Link>
                        {renderDispatchSteps(latestDispatch)}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
                      <span className="text-[11px] text-slate-400">
                        {order.needed_by_date ? `Needed ${order.needed_by_date}` : safeFormatDate(order.requested_at, 'dd MMM yyyy')}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {order.status === 'requested' && canApproveReorder && (
                          <button
                            type="button"
                            onClick={() => void approveReorder(order)}
                            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-[11px] font-extrabold text-white"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                          </button>
                        )}
                        {order.status !== 'requested' &&
                          order.status !== 'cancelled' &&
                          fulfilment.outstandingTotal > 0 &&
                          canCreateDNote && (
                            <button
                              type="button"
                              onClick={() => openCreateDNoteForOrder(order)}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#f39200] px-2.5 py-1.5 text-[11px] font-extrabold text-white"
                            >
                              <Truck className="h-3.5 w-3.5" /> Create D-Note
                            </button>
                          )}
                        <button
                          type="button"
                          onClick={() => setDetailOrderId(order.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700"
                        >
                          <Eye className="h-3.5 w-3.5" /> View
                        </button>
                        {canDeleteOrder && (
                          <button
                            type="button"
                            disabled={mutatingOrder || fulfilment.activeDispatches.length > 0}
                            onClick={() => void handleAdminDeleteOrder(order, fulfilment.activeDispatches.length)}
                            className="inline-flex items-center justify-center rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-600 disabled:opacity-35"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Reorder Detail Modal (Product Lines, Partial Shipments & Linked D-Notes) */}
      {detailEntry && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/65 sm:p-4 backdrop-blur-xs"
          onClick={() => setDetailOrderId(null)}
        >
          <div
            className="flex h-[95dvh] w-full flex-col overflow-hidden bg-white sm:h-auto sm:max-h-[90vh] sm:max-w-4xl sm:rounded-2xl sm:border sm:border-slate-700 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b-2 border-[#f39200] bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-5 py-4 text-white">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-lg font-extrabold">{detailEntry.order.order_number}</span>
                  <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-extrabold ${detailEntry.fulfilment.tone}`}>
                    {detailEntry.fulfilment.label}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-300">
                  {detailEntry.order.branch_name} ({detailEntry.order.branch_code}) · Requested by{' '}
                  {detailEntry.order.requested_by_name || 'Branch'} on{' '}
                  {new Date(detailEntry.order.requested_at).toLocaleDateString()}
                  {detailEntry.order.needed_by_date ? ` · Needed by ${detailEntry.order.needed_by_date}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailOrderId(null)}
                className="rounded-lg bg-white/10 p-2 text-slate-200 hover:bg-rose-500/80 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5 bg-slate-50/70">
              {detailEntry.order.notes && (
                <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-700">
                  <strong className="text-slate-900">Notes / Sundries:</strong> {detailEntry.order.notes}
                </div>
              )}

              {/* Product Lines Fulfilment Table */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-2xs">
                <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                    Product Lines &amp; Outstanding Quantities
                  </h3>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-teal-700">
                      {detailEntry.fulfilment.outstandingTotal.toLocaleString()} bags outstanding
                    </span>
                    {isAdmin && detailEntry.order.status !== 'cancelled' && (
                      <button
                        type="button"
                        onClick={() => setAddingDetailLine((v) => !v)}
                        className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-teal-800"
                      >
                        <Plus className="h-3 w-3" /> Add Product
                      </button>
                    )}
                  </div>
                </div>

                {isAdmin && addingDetailLine && (
                  <div className="flex flex-wrap items-center gap-2 border-b border-teal-200 bg-teal-50/60 px-4 py-2.5 text-xs">
                    <select
                      value={detailNewFormulaId}
                      onChange={(e) => setDetailNewFormulaId(e.target.value)}
                      className="min-w-[240px] flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-teal-600 focus:outline-none"
                    >
                      <option value="">Select finished product to add...</option>
                      {formulas
                        .filter((f) => !(detailEntry.order.items || []).some((i) => i.formulation_id === f.id))
                        .map((f) => {
                          const pack = inferBagKg(f.name, f.sage_code || f.code);
                          const codeKey = String(f.sage_code || f.code || '').trim().toUpperCase();
                          const entry = debStock[codeKey] || debStock[f.id];
                          const debB = entry ? bagsFromKg(entry.kg, pack) : null;
                          return (
                            <option key={f.id} value={f.id}>
                              {f.sage_code || f.code} — {f.name}{debB !== null ? ` (DEB: ${debB.toLocaleString()} bags)` : ''}
                            </option>
                          );
                        })}
                    </select>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={detailNewBags}
                      onChange={(e) => setDetailNewBags(e.target.value)}
                      placeholder="Bags"
                      className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-xs font-bold text-slate-900 focus:border-teal-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={mutatingOrder}
                      onClick={() => void handleAdminAddLine(detailEntry.order)}
                      className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-teal-800 disabled:opacity-50"
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddingDetailLine(false)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                    >
                      Cancel
                    </button>
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-900 text-slate-200 uppercase text-[10px]">
                      <tr>
                        <th className="px-3 py-2.5 text-left">Product</th>
                        <th className="px-3 py-2.5 text-right">Pack</th>
                        <th className="px-3 py-2.5 text-right">DEB Stock</th>
                        <th className="px-3 py-2.5 text-right">Requested</th>
                        <th className="px-3 py-2.5 text-right">Dispatched</th>
                        <th className="px-3 py-2.5 text-right">Received</th>
                        <th className="px-3 py-2.5 text-right">Damaged</th>
                        <th className="px-3 py-2.5 text-right">Outstanding</th>
                        {isAdmin && <th className="px-2 py-2.5 text-center w-10"></th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detailEntry.fulfilment.lines.map((l) => {
                        const codeKey = String(l.code || '').trim().toUpperCase();
                        const stockEntry = debStock[codeKey] || debStock[l.formulation_id];
                        const debBags = stockEntry ? bagsFromKg(stockEntry.kg, l.bag_size_kg) : null;
                        const remAfterOrder = debBags !== null ? debBags - l.outstanding_bags : null;
                        const editKey = `${detailEntry.order.id}:${l.formulation_id}`;
                        const editVal = editingLineBags[editKey] ?? String(l.requested_bags);

                        return (
                          <tr key={l.formulation_id} className="hover:bg-slate-50">
                            <td className="px-3 py-2.5">
                              <p className="font-bold text-slate-900">{l.name}</p>
                              <p className="font-mono text-[10px] text-slate-400">{l.code}</p>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-slate-600">{l.bag_size_kg} kg</td>
                            <td className="px-3 py-2.5 text-right font-mono">
                              {debBags !== null ? (
                                <div>
                                  <span className={`font-extrabold ${remAfterOrder !== null && remAfterOrder < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                                    {debBags.toLocaleString()}
                                  </span>
                                  <span className="block text-[10px] text-slate-500">
                                    Rem: <strong className={remAfterOrder !== null && remAfterOrder < 0 ? 'text-rose-600' : 'text-slate-700'}>{remAfterOrder?.toLocaleString()}</strong>
                                  </span>
                                </div>
                              ) : (
                                <span className="text-slate-400">N/A</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900">
                              {isAdmin && detailEntry.order.status !== 'cancelled' ? (
                                <input
                                  type="number"
                                  min={Math.max(1, l.dispatched_bags)}
                                  step={1}
                                  disabled={mutatingOrder}
                                  value={editVal}
                                  onChange={(e) => setEditingLineBags((prev) => ({ ...prev, [editKey]: e.target.value }))}
                                  onBlur={() => void handleAdminEditLineBags(detailEntry.order, l.formulation_id, editVal, l.dispatched_bags)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.currentTarget.blur();
                                    }
                                  }}
                                  className="w-16 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-right font-mono text-xs font-extrabold text-slate-900 focus:border-teal-600 focus:outline-none"
                                  title="Edit requested bags (press Enter or click away to save)"
                                />
                              ) : (
                                l.requested_bags
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-sky-700 font-bold">{l.dispatched_bags}</td>
                            <td className="px-3 py-2.5 text-right font-mono text-emerald-700 font-bold">{l.received_bags}</td>
                            <td className="px-3 py-2.5 text-right font-mono text-rose-700 font-bold">{l.damaged_bags}</td>
                            <td className="px-3 py-2.5 text-right font-mono font-extrabold">
                              <span className={l.outstanding_bags > 0 ? 'text-amber-700' : 'text-emerald-700'}>
                                {l.outstanding_bags} bags
                              </span>
                            </td>
                            {isAdmin && (
                              <td className="px-2 py-2.5 text-center">
                                {l.dispatched_bags === 0 && (
                                  <button
                                    type="button"
                                    disabled={mutatingOrder}
                                    onClick={() => void handleAdminRemoveLine(detailEntry.order, l.formulation_id, l.dispatched_bags)}
                                    title={`Remove ${l.name}`}
                                    className="rounded p-1 text-rose-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Non-Feed Equipment, Vet Meds & Branch Supplies */}
              {(detailEntry.order.extra_items?.length || 0) > 0 && (
                <div className="rounded-xl border border-teal-200 bg-white overflow-hidden shadow-2xs">
                  <div className="border-b border-teal-200 bg-teal-50/70 px-4 py-2 flex items-center justify-between">
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-teal-900">
                      Non-Feed Items (Equipment, Vet Meds &amp; Branch Supplies)
                    </h3>
                    <span className="text-xs font-bold text-teal-700">
                      {detailEntry.order.extra_items!.length} item(s)
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {detailEntry.order.extra_items!.map((ex) => (
                      <div key={ex.id} className="flex items-center justify-between gap-3 px-4 py-2 text-xs">
                        <div className="min-w-0">
                          {ex.sage_code && (
                            <span className="mr-2 font-mono text-[11px] font-extrabold text-teal-700">{ex.sage_code}</span>
                          )}
                          <span className="font-bold text-slate-900">{ex.name}</span>
                          <span
                            className={`ml-2 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              ex.post_to_sage && ex.sage_code
                                ? 'bg-teal-50 text-teal-800 border border-teal-200'
                                : 'bg-slate-100 text-slate-600 border border-slate-200'
                            }`}
                          >
                            {ex.post_to_sage && ex.sage_code ? 'Sage IBT (Units)' : 'D-Note Only'}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono font-extrabold text-slate-900">
                          {ex.quantity.toLocaleString()} {ex.unit}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Linked Dispatch Documents */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-2xs">
                <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 flex items-center justify-between">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                    Linked Dispatch Documents (D-Notes &amp; Live Sage IBT Progress)
                  </h3>
                  <span className="text-xs font-bold text-slate-500">
                    {detailEntry.fulfilment.activeDispatches.length} document(s)
                  </span>
                </div>
                {detailEntry.fulfilment.activeDispatches.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-400">
                    <Clock className="mx-auto mb-1.5 h-6 w-6 text-slate-300" />
                    No D-Notes created yet for this reorder.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {detailEntry.fulfilment.activeDispatches.map((d) => (
                      <div key={d.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-extrabold text-slate-900">{d.dispatch_number}</span>
                            {d.ibt_transit_reference && (
                              <span className="rounded bg-sky-50 border border-sky-200 px-2 py-0.5 font-mono text-[10px] font-bold text-sky-800">
                                {d.ibt_transit_reference}
                              </span>
                            )}
                            <span className="text-xs text-slate-500">
                              {d.dispatch_date} · {Number(d.total_weight || 0).toLocaleString()} kg
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500">
                            Truck: <strong>{d.vehicle_number || 'Unassigned'}</strong> · Driver:{' '}
                            <strong>{d.driver_name || '—'}</strong>
                          </p>
                          <div className="pt-1">{renderDispatchSteps(d)}</div>
                        </div>
                        <Link
                          to={`/dispatch?dispatchId=${encodeURIComponent(d.id)}`}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#0a1829] px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800"
                        >
                          Open in Dispatch Orders <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 bg-white px-5 py-3.5">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDetailOrderId(null)}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Close
                </button>
                {canDeleteOrder && detailEntry.fulfilment.activeDispatches.length === 0 && (
                  <button
                    type="button"
                    disabled={mutatingOrder}
                    onClick={() => void handleAdminDeleteOrder(detailEntry.order, detailEntry.fulfilment.activeDispatches.length)}
                    className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete Reorder
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                {detailEntry.order.status === 'requested' && canApproveReorder && (
                  <button
                    type="button"
                    onClick={() => void approveReorder(detailEntry.order)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-sky-700"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Approve Reorder
                  </button>
                )}
                {detailEntry.order.status !== 'requested' &&
                  detailEntry.order.status !== 'cancelled' &&
                  detailEntry.fulfilment.outstandingTotal > 0 &&
                  canCreateDNote && (
                    <button
                      type="button"
                      onClick={() => openCreateDNoteForOrder(detailEntry.order)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#f39200] px-4 py-2 text-xs font-extrabold text-white hover:bg-[#d98100]"
                    >
                      <Truck className="h-3.5 w-3.5" /> Create D-Note ({detailEntry.fulfilment.outstandingTotal} open bags)
                    </button>
                  )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Rebuilt New Branch Reorder Modal */}
      <NewBranchReorderModal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        branches={scopedBranchId ? branches.filter((b) => b.id === scopedBranchId) : branches}
        lockedBranchId={scopedBranchId}
        formulas={formulas}
        debStock={debStock}
        saving={saving}
        onSubmit={handleCreateReorder}
      />
    </div>
  );
}
