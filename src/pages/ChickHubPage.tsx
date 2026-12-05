import { useEffect, useMemo, useState, FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  CalendarDays,
  CheckCircle2,
  Clock,
  DollarSign,
  FileText,
  Megaphone,
  MessageSquare,
  Moon,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Truck,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';

type ChickTab = 'bookings' | 'leftovers' | 'prices' | 'operations';

interface ChickBooking {
  id: string;
  weekending_date: string;
  branch_code: string;
  branch_name: string;
  supplier_name: string;
  sku_code: string;
  booked_qty: number;
  paid_confirmed: boolean;
  payment_ref: string | null;
  leftover_qty: number;
  status: string;
  notes: string | null;
  requested_by_name: string | null;
  created_at: string;
  sold_qty?: number;
  sage_sync_status?: string | null;
  sage_route?: string | null;
  sage_grv_number?: string | null;
  sage_ibt_reference?: string | null;
  sage_sync_error?: string | null;
}

interface ChickPrice {
  id: string;
  sku_code: string;
  sku_name: string;
  price_usd: number;
  effective_from: string;
  notes: string | null;
  created_by_name: string | null;
  is_active: boolean;
}

interface ChickBranch {
  branch_code: string;
  branch_name: string;
  delivery_type: 'LOCAL' | 'BRANCH';
}

const DIRECT_GRV_BRANCHES = new Set(['BIN', 'BUL', 'GWE', 'AMT', 'RM']);
const CHICK_SAGE_WRITE_ENABLED = false;

const CHICK_SKUS = [
  { code: 'DOC', name: 'Broiler Day Old Chicks' },
  { code: 'LDOC001', name: 'Layers Day Old Chicks' },
  { code: 'C4', name: 'Day Old Sasso Chicks' },
  { code: 'DOC0002', name: 'Week Old Chicks (Fed)' },
];

const chickModules = [
  {
    title: 'Purchase Orders',
    description: 'Create and manage chick purchase orders with branch demand and supplier bookings.',
    icon: FileText,
    to: '/chick-bookings',
    tone: 'bg-blue-50 text-blue-700 border-blue-200',
  },
  {
    title: 'Night Intake',
    description: 'Record hatch night allocations and delivery notes for tonight’s deliveries.',
    icon: Moon,
    to: '/chick/night-intake',
    tone: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  },
  {
    title: 'Delivery Declaration',
    description: 'Confirm chick deliveries and record received quantities with variance tracking.',
    icon: CheckCircle2,
    to: '/chick/delivery-declaration',
    tone: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  {
    title: 'Invoice Capture',
    description: 'Capture supplier invoices and generate Sage posting worksheet.',
    icon: DollarSign,
    to: '/chick/invoice-capture',
    tone: 'bg-teal-50 text-teal-700 border-teal-200',
  },
  {
    title: 'Reconciliation',
    description: 'Ordered vs Received vs Sage GRV vs Sold. Margin analysis.',
    icon: BarChart3,
    to: '/chick/reconciliation',
    tone: 'bg-rose-50 text-rose-700 border-rose-200',
  },
  {
    title: 'Chick Distribution',
    description: 'Weekly delivery schedules by route and customer.',
    icon: Truck,
    to: '/chick-distribution',
    tone: 'bg-amber-50 text-amber-800 border-amber-200',
  },
];

function upcomingSaturdayIso() {
  const now = new Date();
  const day = now.getDay();
  const diff = (6 - day + 7) % 7;
  const sat = new Date(now);
  sat.setDate(now.getDate() + diff);
  return `${sat.getFullYear()}-${String(sat.getMonth() + 1).padStart(2, '0')}-${String(sat.getDate()).padStart(2, '0')}`;
}

function fmtDate(iso: string) {
  if (!iso) return '—';
  return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export default function ChickHubPage() {
  const navigate = useNavigate();
  const { user, profile } = useAuth();
  const [tab, setTab] = useState<ChickTab>('bookings');
  const [loading, setLoading] = useState(true);
  const [bookings, setBookings] = useState<ChickBooking[]>([]);
  const [prices, setPrices] = useState<ChickPrice[]>([]);
  const [branches, setBranches] = useState<ChickBranch[]>([]);
  const [suppliers, setSuppliers] = useState<string[]>(['Irvines', 'Hukuru']);
  const [stats, setStats] = useState({
    pendingDeliveries: 0,
    pendingInvoices: 0,
    pendingApprovals: 0,
    inProgressHatches: 0,
  });

  // Filters
  const [weekFilter, setWeekFilter] = useState<string>('all');
  const [supplierFilter, setSupplierFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [paidOnly, setPaidOnly] = useState(false);

  // Modals
  const [showBookingModal, setShowBookingModal] = useState(false);
  const [showPriceModal, setShowPriceModal] = useState(false);
  const [saving, setSaving] = useState(false);

  const [bookingForm, setBookingForm] = useState({
    weekending_date: upcomingSaturdayIso(),
    branch_code: '',
    supplier_name: 'Irvines',
    sku_code: 'DOC',
    booked_qty: '',
    paid_confirmed: true,
    payment_ref: '',
    notes: '',
  });

  const [priceForm, setPriceForm] = useState({
    sku_code: 'DOC',
    price_usd: '',
    notes: '',
  });

  const isManager = ['admin', 'finance', 'accountant', 'production_manager', 'supervisor'].includes(
    (profile?.role || '').toLowerCase()
  );

  useEffect(() => {
    void fetchAll();
  }, []);

  async function fetchAll() {
    setLoading(true);
    try {
      const [
        deliveriesRes,
        consignmentsRes,
        posRes,
        hatchesRes,
        bookingsRes,
        pricesRes,
        branchesRes,
        suppliersRes,
      ] = await Promise.all([
        supabase.from('chick_delivery_notes').select('id', { count: 'exact', head: true }).eq('status', 'PENDING'),
        supabase.from('chick_supplier_consignments').select('id, invoice:chick_supplier_invoices(id)'),
        supabase.from('chick_purchase_orders').select('id', { count: 'exact', head: true }).eq('status', 'SUBMITTED'),
        supabase.from('chick_hatch_nights').select('id', { count: 'exact', head: true }).eq('hatch_completion_status', 'IN_PROGRESS'),
        supabase.from('chick_branch_bookings').select('*').order('weekending_date', { ascending: false }).order('created_at', { ascending: false }),
        supabase.from('chick_price_updates').select('*').order('effective_from', { ascending: false }).limit(30),
        supabase.from('chick_branches').select('branch_code, branch_name, delivery_type').eq('is_active', true).order('branch_name'),
        supabase.from('chick_suppliers').select('name').eq('is_active', true).order('name'),
      ]);

      const pendingInvoices = (consignmentsRes.data || []).filter(
        (c: any) => !c.invoice || c.invoice.length === 0
      ).length;

      setStats({
        pendingDeliveries: deliveriesRes.count || 0,
        pendingInvoices,
        pendingApprovals: posRes.count || 0,
        inProgressHatches: hatchesRes.count || 0,
      });

      if (!bookingsRes.error) setBookings((bookingsRes.data || []) as ChickBooking[]);
      if (!pricesRes.error) setPrices((pricesRes.data || []) as ChickPrice[]);
      if (!branchesRes.error && branchesRes.data) setBranches(branchesRes.data as ChickBranch[]);
      if (!suppliersRes.error && suppliersRes.data?.length) {
        setSuppliers(suppliersRes.data.map((s: any) => s.name));
      }
    } catch (error) {
      console.error('Error loading chick hub:', error);
    } finally {
      setLoading(false);
    }
  }

  const activeDocPrice = useMemo(() => {
    const active = prices.find((p) => p.sku_code === 'DOC' && p.is_active) || prices.find((p) => p.sku_code === 'DOC');
    return active || null;
  }, [prices]);

  const activePricesBySku = useMemo(() => {
    const map = new Map<string, ChickPrice>();
    for (const p of prices) {
      if (p.is_active && !map.has(p.sku_code)) map.set(p.sku_code, p);
    }
    return map;
  }, [prices]);

  const weekendingOptions = useMemo(
    () => Array.from(new Set(bookings.map((b) => b.weekending_date))).sort((a, b) => b.localeCompare(a)),
    [bookings]
  );

  const filteredBookings = useMemo(() => {
    const term = search.trim().toLowerCase();
    return bookings.filter((b) => {
      if (weekFilter !== 'all' && b.weekending_date !== weekFilter) return false;
      if (supplierFilter !== 'all' && b.supplier_name !== supplierFilter) return false;
      if (paidOnly && !b.paid_confirmed) return false;
      if (!term) return true;
      return [b.branch_name, b.branch_code, b.supplier_name, b.sku_code, b.payment_ref, b.requested_by_name]
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
  }, [bookings, weekFilter, supplierFilter, paidOnly, search]);

  const activeBookings = filteredBookings.filter((b) => b.status !== 'cancelled');
  const totalBookedQty = activeBookings.reduce((s, b) => s + Number(b.booked_qty || 0), 0);
  const paidBookedQty = activeBookings.filter((b) => b.paid_confirmed).reduce((s, b) => s + Number(b.booked_qty || 0), 0);
  const unpaidCount = activeBookings.filter((b) => !b.paid_confirmed).length;
  const leftoverAlerts = bookings.filter((b) => b.status !== 'cancelled' && Number(b.leftover_qty || 0) > 0);
  const totalLeftoverQty = leftoverAlerts.reduce((s, b) => s + Number(b.leftover_qty || 0), 0);

  const supplierTotals = useMemo(() => {
    const map = new Map<string, { booked: number; paid: number; directGrv: number; centralIbt: number }>();
    for (const b of activeBookings) {
      const cur = map.get(b.supplier_name) || { booked: 0, paid: 0, directGrv: 0, centralIbt: 0 };
      const qty = Number(b.booked_qty || 0);
      cur.booked += qty;
      if (b.paid_confirmed) cur.paid += qty;
      if (DIRECT_GRV_BRANCHES.has(b.branch_code.toUpperCase())) cur.directGrv += qty;
      else cur.centralIbt += qty;
      map.set(b.supplier_name, cur);
    }
    return [...map.entries()];
  }, [activeBookings]);

  async function submitBooking(e: FormEvent) {
    e.preventDefault();
    const branch = branches.find((b) => b.branch_code === bookingForm.branch_code);
    const qty = Number(bookingForm.booked_qty || 0);
    if (!branch) return toast.error('Select a branch');
    if (!Number.isInteger(qty) || qty <= 0) return toast.error('Enter a valid chick quantity (> 0)');
    if (bookingForm.paid_confirmed && !bookingForm.payment_ref.trim()) {
      return toast.error('Enter the payment receipt / POP reference for paid bookings');
    }

    setSaving(true);
    try {
      const { error } = await supabase.from('chick_branch_bookings').insert({
        weekending_date: bookingForm.weekending_date,
        branch_code: branch.branch_code,
        branch_name: branch.branch_name,
        supplier_name: bookingForm.supplier_name,
        sku_code: bookingForm.sku_code,
        booked_qty: qty,
        paid_confirmed: bookingForm.paid_confirmed,
        payment_ref: bookingForm.payment_ref.trim() || null,
        notes: bookingForm.notes.trim() || null,
        requested_by: user?.id || null,
        requested_by_name: profile?.full_name || user?.email?.split('@')[0] || 'Branch User',
      });
      if (error) throw error;
      toast.success(`Booked ${qty.toLocaleString()} chicks for ${branch.branch_name}`);
      setShowBookingModal(false);
      setBookingForm({
        weekending_date: upcomingSaturdayIso(),
        branch_code: '',
        supplier_name: suppliers[0] || 'Irvines',
        sku_code: 'DOC',
        booked_qty: '',
        paid_confirmed: true,
        payment_ref: '',
        notes: '',
      });
      await fetchAll();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save chick booking');
    } finally {
      setSaving(false);
    }
  }

  async function publishPrice(e: FormEvent) {
    e.preventDefault();
    const price = Number(priceForm.price_usd || 0);
    if (!(price > 0)) return toast.error('Enter a valid USD price');
    const sku = CHICK_SKUS.find((s) => s.code === priceForm.sku_code) || CHICK_SKUS[0];

    setSaving(true);
    try {
      await supabase.from('chick_price_updates').update({ is_active: false }).eq('sku_code', sku.code).eq('is_active', true);
      const { error } = await supabase.from('chick_price_updates').insert({
        sku_code: sku.code,
        sku_name: sku.name,
        price_usd: price,
        notes: priceForm.notes.trim() || 'Effective immediately across all branches',
        created_by: user?.id || null,
        created_by_name: profile?.full_name || user?.email?.split('@')[0] || 'Management',
        is_active: true,
      });
      if (error) throw error;
      toast.success(`Broadcasted ${sku.code} price: US$${price.toFixed(2)}`);
      setShowPriceModal(false);
      setPriceForm({ sku_code: 'DOC', price_usd: '', notes: '' });
      await fetchAll();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to publish chick price');
    } finally {
      setSaving(false);
    }
  }

  async function markPaid(b: ChickBooking) {
    const ref = window.prompt(`Enter payment receipt / POP reference for ${b.branch_name} (${b.booked_qty} chicks):`)?.trim();
    if (!ref) return;
    const { error } = await supabase
      .from('chick_branch_bookings')
      .update({ paid_confirmed: true, payment_ref: ref, updated_at: new Date().toISOString() })
      .eq('id', b.id);
    if (error) return toast.error(error.message);
    toast.success(`Payment confirmed for ${b.branch_name}`);
    await fetchAll();
  }

  async function reportLeftover(b: ChickBooking) {
    const val = window.prompt(`How many chicks are left unsold at ${b.branch_name}?`, String(b.leftover_qty || 0));
    if (val === null) return;
    const qty = Math.max(0, Math.round(Number(val) || 0));
    const { error } = await supabase
      .from('chick_branch_bookings')
      .update({ leftover_qty: qty, updated_at: new Date().toISOString() })
      .eq('id', b.id);
    if (error) return toast.error(error.message);
    toast.success(qty > 0 ? `Flagged ${qty} leftover chicks at ${b.branch_name}` : `Cleared leftover alert for ${b.branch_name}`);
    await fetchAll();
  }

  async function cancelBooking(b: ChickBooking) {
    if (!window.confirm(`Cancel ${b.branch_name} booking (${b.booked_qty} chicks)?`)) return;
    const { error } = await supabase
      .from('chick_branch_bookings')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', b.id);
    if (error) return toast.error(error.message);
    toast.success('Booking cancelled');
    await fetchAll();
  }

  async function queueSageSync(b: ChickBooking) {
    if (!CHICK_SAGE_WRITE_ENABLED) {
      return toast('Sage write posting for Chicks is currently paused (read-only POS sync active)');
    }
    if (!b.paid_confirmed) return toast.error('Confirm payment before posting to Sage');
    const refNo = `CHK-${b.branch_code}-${b.weekending_date}`;
    await supabase
      .from('chick_branch_bookings')
      .update({ sage_sync_status: 'pending', sage_sync_error: null, updated_at: new Date().toISOString() })
      .eq('id', b.id);
    const { error } = await supabase.from('sync_log').insert({
      event_type: 'chick_booking_sage_sync',
      reference_id: b.id,
      reference_number: refNo,
      status: 'pending',
      details: { branch_code: b.branch_code, sku_code: b.sku_code, booked_qty: b.booked_qty },
    });
    if (error) return toast.error(error.message);
    toast.success(`Queued ${refNo} for Sage ${DIRECT_GRV_BRANCHES.has(b.branch_code.toUpperCase()) ? 'Direct GRV' : 'RM → IBT'}`);
    await fetchAll();
  }

  async function syncSageSales() {
    const { error } = await supabase.from('sync_log').insert({
      event_type: 'chick_sales_refresh',
      reference_id: '00000000-0000-0000-0000-000000000000',
      reference_number: `CHICK-SALES-${new Date().toISOString().slice(0, 10)}`,
      status: 'pending',
    });
    if (error) return toast.error(error.message);
    toast.success('Queued live Sage POS chick sales sync');
    setTimeout(() => { fetchAll(); }, 3000);
  }

  function shareWhatsAppSummary() {
    const lines = [
      `🐥 *Hyperfeeds Chick Bookings Summary*`,
      `💰 *Active DOC Price:* US$${Number(activeDocPrice?.price_usd || 0.96).toFixed(2)}`,
      `📦 *Total Booked:* ${totalBookedQty.toLocaleString()} (Paid: ${paidBookedQty.toLocaleString()})`,
      ``,
      ...activeBookings.slice(0, 20).map(
        (b) => `• ${b.branch_name} (${b.branch_code}) · ${fmtDate(b.weekending_date)} · *${b.booked_qty}* ${b.supplier_name} ${b.paid_confirmed ? '✅ Paid' : '⏳ Unpaid'}${b.leftover_qty > 0 ? ` ⚠️ ${b.leftover_qty} left` : ''}`
      ),
    ];
    window.open(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener');
  }

  return (
    <div className="space-y-5 p-1 sm:p-4 lg:p-6 max-w-[1600px] mx-auto">
      {/* Navy & Teal Command Hero */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] text-white shadow-xl shadow-slate-950/15">
        <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-500/10 blur-3xl" />
        <div className="pointer-events-none absolute -left-16 bottom-0 h-48 w-48 rounded-full bg-[#f39200]/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4 px-5 py-5 lg:px-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="border border-[#f39200]/70 bg-[#f39200]/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-[#ffc36b]">
                Chick Operations
              </span>
              {activeDocPrice && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                  <DollarSign className="h-3 w-3" />
                  Live DOC Price: US${Number(activeDocPrice.price_usd).toFixed(2)}
                </span>
              )}
            </div>
            <h1 className="mt-2 text-2xl font-extrabold tracking-tight text-white">Chick Management & Bookings Hub</h1>
            <p className="mt-1 max-w-2xl text-xs sm:text-sm text-slate-300">
              Paid-only branch bookings, live price broadcasts, leftover alerts, and Sage GRV / IBT allocations — replacing manual WhatsApp tracking.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={fetchAll}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-white/10 transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={syncSageSales}
              className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-white/10 transition-colors"
            >
              <BarChart3 className="h-4 w-4 text-teal-300" />
              Sync Sage POS
            </button>
            {isManager && (
              <button
                type="button"
                onClick={() => setShowPriceModal(true)}
                className="inline-flex items-center gap-2 rounded-lg border border-teal-400/30 bg-teal-500/20 px-3.5 py-2 text-xs sm:text-sm font-bold text-teal-200 hover:bg-teal-500/30 transition-colors"
              >
                <Megaphone className="h-4 w-4" />
                Broadcast Price
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowBookingModal(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-[#f39200] px-4 py-2 text-xs sm:text-sm font-bold text-white hover:bg-[#e08500] transition-colors shadow-sm"
            >
              <Plus className="h-4 w-4" />
              New Branch Booking
            </button>
          </div>
        </div>

        <div className="relative grid border-t border-white/10 bg-black/15 sm:grid-cols-2 lg:grid-cols-4">
          <div className="border-b border-white/10 px-5 py-4 sm:border-r lg:border-b-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Booked</p>
            <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-white">{totalBookedQty.toLocaleString()}</p>
            <p className="mt-0.5 text-xs text-slate-400">{activeBookings.length} active branch request(s)</p>
          </div>
          <div className="border-b border-white/10 px-5 py-4 lg:border-r lg:border-b-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Paid Confirmed</p>
            <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-emerald-300">{paidBookedQty.toLocaleString()}</p>
            <p className="mt-0.5 text-xs text-slate-400">{unpaidCount > 0 ? `${unpaidCount} awaiting payment ref` : '100% paid-only compliant'}</p>
          </div>
          <div className="border-b border-white/10 px-5 py-4 sm:border-r sm:border-b-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Leftover Alerts</p>
            <p className={`mt-1.5 text-2xl font-extrabold tabular-nums ${totalLeftoverQty > 0 ? 'text-rose-400' : 'text-teal-300'}`}>
              {totalLeftoverQty.toLocaleString()}
            </p>
            <p className="mt-0.5 text-xs text-slate-400">{leftoverAlerts.length} branch(es) with unsold chicks</p>
          </div>
          <div className="px-5 py-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Hatch & Sage Queue</p>
            <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-[#ffc36b]">{stats.pendingDeliveries + stats.pendingInvoices}</p>
            <p className="mt-0.5 text-xs text-slate-400">{stats.pendingDeliveries} deliveries · {stats.pendingInvoices} invoices</p>
          </div>
        </div>
      </section>

      {/* Active Price Broadcast Banner */}
      {activeDocPrice && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-200 bg-gradient-to-r from-teal-50 to-emerald-50/70 px-4 py-3 text-xs sm:text-sm text-teal-950">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-600 text-white">
              <Megaphone className="h-4 w-4" />
            </span>
            <div>
              <span className="font-extrabold">Active Chick Selling Price ({activeDocPrice.sku_code}): US${Number(activeDocPrice.price_usd).toFixed(2)}</span>
              <span className="block text-xs text-teal-800">
                {activeDocPrice.notes || 'Effective immediately'} · Updated by {activeDocPrice.created_by_name || 'Management'} on{' '}
                {new Date(activeDocPrice.effective_from).toLocaleDateString()}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={shareWhatsAppSummary}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-50"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Share Summary on WhatsApp
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/90 bg-slate-100/80 p-1.5">
        {([
          ['bookings', 'Branch Bookings', CalendarDays, activeBookings.length],
          ['leftovers', 'Leftover Alerts', AlertTriangle, leftoverAlerts.length],
          ['prices', 'Price Broadcasts', Megaphone, prices.length],
          ['operations', 'POs, Hatch & Sage', Truck, stats.pendingDeliveries + stats.pendingApprovals],
        ] as [ChickTab, string, any, number][]).map(([key, label, Icon, badge]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs sm:text-sm font-semibold transition-colors ${
              tab === key ? 'bg-[#0c1b2a] text-white shadow-2xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'
            }`}
          >
            <Icon className="h-4 w-4" />
            <span>{label}</span>
            {badge > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                  tab === key
                    ? 'bg-white/15 text-teal-200'
                    : key === 'leftovers'
                      ? 'bg-rose-100 text-rose-800'
                      : 'bg-amber-100 text-amber-800'
                }`}
              >
                {badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* TAB 1: BRANCH BOOKINGS */}
      {tab === 'bookings' && (
        <div className="space-y-4">
          {/* Supplier & Sage Route Allocation Cards */}
          {supplierTotals.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {supplierTotals.map(([sup, t]) => (
                <div key={sup} className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-teal-700">{sup} Allocation</span>
                    <span className="font-mono text-sm font-extrabold text-slate-900 tabular-nums">{t.booked.toLocaleString()} chicks</span>
                  </div>
                  <div className="mt-2.5 grid grid-cols-3 gap-2 text-xs">
                    <div className="rounded-lg bg-emerald-50/70 border border-emerald-200/70 px-2.5 py-1.5">
                      <span className="block text-[10px] text-emerald-700 font-semibold">Paid</span>
                      <strong className="font-mono text-emerald-900 tabular-nums">{t.paid.toLocaleString()}</strong>
                    </div>
                    <div className="rounded-lg bg-slate-50 border border-slate-200/80 px-2.5 py-1.5">
                      <span className="block text-[10px] text-slate-500 font-semibold">Direct GRV</span>
                      <strong className="font-mono text-slate-900 tabular-nums">{t.directGrv.toLocaleString()}</strong>
                    </div>
                    <div className="rounded-lg bg-slate-50 border border-slate-200/80 px-2.5 py-1.5">
                      <span className="block text-[10px] text-slate-500 font-semibold">RM → IBT</span>
                      <strong className="font-mono text-slate-900 tabular-nums">{t.centralIbt.toLocaleString()}</strong>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Paid-only demand register</p>
                <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Branch Chick Bookings</h2>
              </div>
              <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
                <select
                  value={weekFilter}
                  onChange={(e) => setWeekFilter(e.target.value)}
                  className="h-9 rounded-lg border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700"
                >
                  <option value="all">All Weekending Dates</option>
                  {weekendingOptions.map((w) => (
                    <option key={w} value={w}>WE {fmtDate(w)}</option>
                  ))}
                </select>
                <select
                  value={supplierFilter}
                  onChange={(e) => setSupplierFilter(e.target.value)}
                  className="h-9 rounded-lg border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700"
                >
                  <option value="all">All Suppliers</option>
                  {suppliers.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50/70 px-3 h-9 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={paidOnly} onChange={(e) => setPaidOnly(e.target.checked)} className="rounded text-teal-600" />
                  Paid only
                </label>
                <div className="relative flex-1 sm:w-56">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search branch, receipt, rep..."
                    className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-9 pr-3 text-xs outline-none focus:border-teal-600 focus:bg-white"
                  />
                </div>
              </div>
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-slate-200/80 bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-semibold">Branch & Route</th>
                    <th className="px-4 py-2.5 text-left font-semibold">Weekending</th>
                    <th className="px-4 py-2.5 text-left font-semibold">Supplier / SKU</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Booked / Sold</th>
                    <th className="px-4 py-2.5 text-left font-semibold">Payment & Sage</th>
                    <th className="px-4 py-2.5 text-left font-semibold">Leftover</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBookings.map((b) => {
                    const isDirect = DIRECT_GRV_BRANCHES.has(b.branch_code.toUpperCase());
                    const isCancelled = b.status === 'cancelled';
                    return (
                      <tr key={b.id} className={`hover:bg-slate-50/80 ${isCancelled ? 'opacity-50' : ''}`}>
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{b.branch_name}</div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                            <span className="font-mono font-semibold">{b.branch_code}</span>
                            <span>·</span>
                            <span>{isDirect ? 'Direct Sage GRV' : 'RM → GIT → IBT'}</span>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-xs font-medium text-slate-700 tabular-nums">
                          {fmtDate(b.weekending_date)}
                          {b.requested_by_name && <span className="block text-[11px] text-slate-400">{b.requested_by_name}</span>}
                        </td>
                        <td className="px-4 py-2.5 text-xs">
                          <span className="font-semibold text-slate-800">{b.supplier_name}</span>
                          <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">{b.sku_code}</span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          <div className="text-sm font-extrabold text-slate-950">{b.booked_qty.toLocaleString()}</div>
                          <div className="text-[11px] font-semibold text-teal-700">Sold: {(b.sold_qty || 0).toLocaleString()}</div>
                        </td>
                        <td className="px-4 py-2.5 text-xs space-y-1">
                          {b.paid_confirmed ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">
                              <ShieldCheck className="h-3.5 w-3.5" />
                              Paid {b.payment_ref ? `· ${b.payment_ref}` : ''}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                              <Clock className="h-3.5 w-3.5" />
                              Unpaid Hold
                            </span>
                          )}
                          {b.sage_sync_status === 'posted' && (
                            <div className="font-mono text-[10px] font-bold text-teal-700">
                              Sage: {b.sage_grv_number || 'GRV'}{b.sage_ibt_reference ? ` + ${b.sage_ibt_reference}` : ''}
                            </div>
                          )}
                          {b.sage_sync_status === 'pending' && (
                            <div className="text-[10px] font-semibold text-amber-700">Sage sync queued...</div>
                          )}
                          {b.sage_sync_status === 'failed' && (
                            <div className="text-[10px] font-semibold text-rose-600" title={b.sage_sync_error || ''}>Sage sync failed</div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-xs">
                          {b.leftover_qty > 0 ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 font-bold text-rose-700">
                              <AlertTriangle className="h-3 w-3" /> {b.leftover_qty} left
                            </span>
                          ) : (
                            <span className="text-slate-400">0</span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {!isCancelled && (
                            <div className="inline-flex items-center gap-1.5">
                              {!b.paid_confirmed && (
                                <button
                                  type="button"
                                  onClick={() => markPaid(b)}
                                  className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-emerald-700"
                                >
                                  Confirm Paid
                                </button>
                              )}
                              {CHICK_SAGE_WRITE_ENABLED && b.paid_confirmed && b.sage_sync_status !== 'posted' && (
                                <button
                                  type="button"
                                  onClick={() => queueSageSync(b)}
                                  className="rounded-md bg-teal-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-teal-700"
                                >
                                  Post to Sage
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => reportLeftover(b)}
                                className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                Leftover
                              </button>
                              <button
                                type="button"
                                onClick={() => cancelBooking(b)}
                                className="rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {!filteredBookings.length && (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-sm text-slate-500">
                        No chick bookings yet — click <strong>New Branch Booking</strong> to log a paid branch request.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="block md:hidden divide-y divide-slate-100">
              {filteredBookings.map((b) => (
                <div key={b.id} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-bold text-sm text-slate-900">{b.branch_name} ({b.branch_code})</p>
                      <p className="text-xs text-slate-500">WE {fmtDate(b.weekending_date)} · {b.supplier_name} · {b.sku_code}</p>
                    </div>
                    <span className="font-mono text-base font-extrabold text-slate-950 tabular-nums">{b.booked_qty.toLocaleString()}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    {b.paid_confirmed ? (
                      <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">Paid · {b.payment_ref || 'OK'}</span>
                    ) : (
                      <button type="button" onClick={() => markPaid(b)} className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-bold text-white">Confirm Paid</button>
                    )}
                    <button type="button" onClick={() => reportLeftover(b)} className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700">
                      Leftover: {b.leftover_qty || 0}
                    </button>
                  </div>
                </div>
              ))}
              {!filteredBookings.length && (
                <div className="p-8 text-center text-xs text-slate-500">No chick bookings yet.</div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: LEFTOVER ALERTS */}
      {tab === 'leftovers' && (
        <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
          <div className="border-b border-slate-200 px-5 py-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-rose-700">Loss prevention</p>
              <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Remaining / Unsold Chicks Alerts</h2>
              <p className="text-xs text-slate-500">Branches with unsold chicks so management can reallocate immediately before losses occur.</p>
            </div>
            <span className="rounded-full bg-rose-50 border border-rose-200 px-3 py-1 text-xs font-extrabold text-rose-700 tabular-nums">
              {totalLeftoverQty.toLocaleString()} chicks remaining
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {leftoverAlerts.map((b) => (
              <div key={b.id} className="p-4 sm:px-5 flex flex-wrap items-center justify-between gap-3 hover:bg-rose-50/30">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-rose-100 text-rose-700">
                    <AlertTriangle className="h-4 w-4" />
                  </span>
                  <div>
                    <p className="text-sm font-bold text-slate-900">{b.branch_name} ({b.branch_code}) — <span className="text-rose-700">{b.leftover_qty} chicks left</span></p>
                    <p className="text-xs text-slate-500">WE {fmtDate(b.weekending_date)} · {b.supplier_name} · Booked {b.booked_qty}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => reportLeftover(b)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Update Count
                </button>
              </div>
            ))}
            {!leftoverAlerts.length && (
              <div className="py-12 text-center text-sm text-slate-500">
                No remaining chicks reported across any branch.
              </div>
            )}
          </div>
        </section>
      )}

      {/* TAB 3: PRICE BROADCASTS */}
      {tab === 'prices' && (
        <section className="overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-2xs">
          <div className="border-b border-slate-200 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Standardized pricing</p>
              <h2 className="mt-0.5 text-lg font-extrabold text-slate-900">Chick Price Broadcasts</h2>
              <p className="text-xs text-slate-500">Single source of truth for chick prices across all branches — replaces WhatsApp price announcements.</p>
            </div>
            {isManager && (
              <button
                type="button"
                onClick={() => setShowPriceModal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 px-3.5 py-2 text-xs font-bold text-white"
              >
                <Megaphone className="h-4 w-4" />
                Publish Price Update
              </button>
            )}
          </div>
          <div className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-4 border-b border-slate-100 bg-slate-50/50">
            {CHICK_SKUS.map((sku) => {
              const p = activePricesBySku.get(sku.code);
              return (
                <div key={sku.code} className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs">
                  <span className="font-mono text-[11px] font-bold text-teal-700 bg-teal-50 border border-teal-200 px-1.5 py-0.5 rounded">{sku.code}</span>
                  <p className="mt-2 text-xs font-semibold text-slate-700">{sku.name}</p>
                  <p className="mt-1 text-2xl font-extrabold font-mono text-slate-950 tabular-nums">
                    {p ? `US$${Number(p.price_usd).toFixed(2)}` : 'Not set'}
                  </p>
                </div>
              );
            })}
          </div>
          <div className="divide-y divide-slate-100">
            {prices.map((p) => (
              <div key={p.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-mono font-bold text-slate-900">{p.sku_code}</span>
                  <span className="mx-2 text-slate-300">·</span>
                  <span className="font-bold text-teal-700 font-mono">US${Number(p.price_usd).toFixed(2)}</span>
                  {p.notes && <span className="ml-2 text-slate-500">— {p.notes}</span>}
                </div>
                <div className="flex items-center gap-2 text-slate-500">
                  <span>{p.created_by_name || 'System'}</span>
                  <span>·</span>
                  <span>{new Date(p.effective_from).toLocaleString()}</span>
                  {p.is_active && <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700">Active</span>}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* TAB 4: HATCHERY & SAGE OPERATIONS */}
      {tab === 'operations' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {chickModules.map((mod) => {
            const Icon = mod.icon;
            return (
              <button
                key={mod.title}
                type="button"
                onClick={() => navigate(mod.to)}
                className="text-left rounded-xl border border-slate-200/90 bg-white p-5 shadow-2xs transition-all hover:border-teal-300 hover:shadow-md group"
              >
                <div className={`inline-flex h-11 w-11 items-center justify-center rounded-xl border ${mod.tone}`}>
                  <Icon className="h-5 w-5" />
                </div>
                <h3 className="mt-3.5 text-base font-extrabold text-slate-900 group-hover:text-teal-700 transition-colors">
                  {mod.title}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">{mod.description}</p>
              </button>
            );
          })}
        </div>
      )}

      {/* NEW BRANCH BOOKING MODAL */}
      {showBookingModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onClick={() => setShowBookingModal(false)}>
          <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-white shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white">
              <div>
                <h2 className="text-lg font-extrabold">New Branch Chick Booking</h2>
                <p className="text-xs text-slate-300">Replaces WhatsApp Weekending / Booked messages</p>
              </div>
              <button type="button" onClick={() => setShowBookingModal(false)} className="rounded-lg bg-white/10 p-1.5 hover:bg-rose-500/80">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={submitBooking} className="p-6 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-slate-600">
                  Branch *
                  <select
                    required
                    value={bookingForm.branch_code}
                    onChange={(e) => setBookingForm({ ...bookingForm, branch_code: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
                  >
                    <option value="">Select branch...</option>
                    {branches.map((b) => (
                      <option key={b.branch_code} value={b.branch_code}>
                        {b.branch_name} ({b.branch_code})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-600">
                  Weekending Date *
                  <input
                    required
                    type="date"
                    value={bookingForm.weekending_date}
                    onChange={(e) => setBookingForm({ ...bookingForm, weekending_date: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900"
                  />
                </label>
                <label className="block text-xs font-semibold text-slate-600">
                  Supplier *
                  <select
                    value={bookingForm.supplier_name}
                    onChange={(e) => setBookingForm({ ...bookingForm, supplier_name: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
                  >
                    {suppliers.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs font-semibold text-slate-600">
                  Chick SKU *
                  <select
                    value={bookingForm.sku_code}
                    onChange={(e) => setBookingForm({ ...bookingForm, sku_code: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
                  >
                    {CHICK_SKUS.map((s) => (
                      <option key={s.code} value={s.code}>{s.name} ({s.code})</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-slate-600">
                  Booked Quantity (chicks) *
                  <input
                    required
                    type="number"
                    min="1"
                    step="1"
                    value={bookingForm.booked_qty}
                    onChange={(e) => setBookingForm({ ...bookingForm, booked_qty: e.target.value })}
                    placeholder="e.g. 350"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono font-bold text-slate-900"
                  />
                </label>
                <label className="block text-xs font-semibold text-slate-600">
                  Payment Receipt / POP Ref {bookingForm.paid_confirmed ? '*' : ''}
                  <input
                    type="text"
                    value={bookingForm.payment_ref}
                    onChange={(e) => setBookingForm({ ...bookingForm, payment_ref: e.target.value })}
                    placeholder="e.g. POP / Receipt #"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900"
                  />
                </label>
              </div>
              <label className="flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs font-semibold text-emerald-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bookingForm.paid_confirmed}
                  onChange={(e) => setBookingForm({ ...bookingForm, paid_confirmed: e.target.checked })}
                  className="h-4 w-4 rounded text-teal-600"
                />
                <span>Payment received &amp; confirmed (Paid-Only Chick Booking Policy)</span>
              </label>
              <label className="block text-xs font-semibold text-slate-600">
                Notes
                <input
                  type="text"
                  value={bookingForm.notes}
                  onChange={(e) => setBookingForm({ ...bookingForm, notes: e.target.value })}
                  placeholder="Optional customer or delivery note..."
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900"
                />
              </label>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setShowBookingModal(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="rounded-lg bg-teal-600 hover:bg-teal-700 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">
                  {saving ? 'Saving...' : 'Save Booking'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* PUBLISH PRICE MODAL */}
      {showPriceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onClick={() => setShowPriceModal(false)}>
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-white shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white">
              <div>
                <h2 className="text-lg font-extrabold">Broadcast Chick Price</h2>
                <p className="text-xs text-slate-300">Immediately updates the live price across all branches</p>
              </div>
              <button type="button" onClick={() => setShowPriceModal(false)} className="rounded-lg bg-white/10 p-1.5 hover:bg-rose-500/80">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={publishPrice} className="p-6 space-y-4">
              <label className="block text-xs font-semibold text-slate-600">
                Chick SKU *
                <select
                  value={priceForm.sku_code}
                  onChange={(e) => setPriceForm({ ...priceForm, sku_code: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  {CHICK_SKUS.map((s) => (
                    <option key={s.code} value={s.code}>{s.name} ({s.code})</option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-semibold text-slate-600">
                New Selling Price (US$ incl. VAT) *
                <input
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={priceForm.price_usd}
                  onChange={(e) => setPriceForm({ ...priceForm, price_usd: e.target.value })}
                  placeholder="e.g. 0.96"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono font-bold text-slate-900"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-600">
                Effective Note
                <input
                  type="text"
                  value={priceForm.notes}
                  onChange={(e) => setPriceForm({ ...priceForm, notes: e.target.value })}
                  placeholder="e.g. Effective immediately across all branches"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900"
                />
              </label>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setShowPriceModal(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="rounded-lg bg-teal-600 hover:bg-teal-700 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">
                  {saving ? 'Publishing...' : 'Publish Live Price'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
