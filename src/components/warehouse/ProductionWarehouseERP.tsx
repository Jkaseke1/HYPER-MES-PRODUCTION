import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  ArrowUpRight,
  Boxes,
  Calendar,
  CheckCircle2,
  ChevronRight,
  DollarSign,
  Download,
  Eye,
  EyeOff,
  History,
  Layers,
  Package,
  Radio,
  RefreshCw,
  Scale,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Truck,
  X,
} from 'lucide-react';
import { transferQuantitySummary } from '../../lib/transferQuantitySummary';

export interface ErpTransferRow {
  id: string;
  raw_material_id: string;
  quantity: number;
  unit: string;
  movement_date: string;
  batch_number: string;
  notes: string;
  created_at: string;
  reference_type?: string | null;
  raw_materials?: { name: string; code: string; unit: string };
}

export interface ErpAggregatedMaterial {
  raw_material_id: string;
  name: string;
  code: string;
  sage_code?: string | null;
  category?: string | null;
  cost_per_unit?: number;
  unit: string;
  mes_ledger_quantity: number;
  sage_pd_quantity: number | null;
  sage_pd_synced_at: string | null;
  last_transfer: string | null;
  transfer_count: number;
  transfers: ErpTransferRow[];
  production_reorder_level: number;
}

export interface ErpPdFinishedGood {
  code: string;
  name: string;
  bags: number;
  bagKg: number;
  totalKg: number;
  syncedAt: string | null;
}

interface ProductionWarehouseERPProps {
  aggregated: ErpAggregatedMaterial[];
  transfers: ErpTransferRow[];
  pdFinishedGoods: ErpPdFinishedGood[];
  varianceMaterials: ErpAggregatedMaterial[];
  pendingAcceptanceCount: number;
  pendingReceiptQuantity: string;
  totalSagePdQty: string;
  lastSagePdSync: string | null;
  lastRefresh: Date;
  loading: boolean;
  isProductionReceiver: boolean;
  canAlignPdBalance: boolean;
  hideZeroStock: boolean;
  onToggleHideZeroStock: () => void;
  thresholdDraft: Record<string, string>;
  onChangeThresholdDraft: (materialId: string, value: string) => void;
  onSaveThreshold: (materialId: string, value: string) => void;
  onOpenAlignModal: (material: ErpAggregatedMaterial) => void;
  onOpenBulkAlignModal: () => void;
  onRefresh: () => void;
}

type ErpTab = 'register' | 'kardex' | 'finished_goods' | 'replenishment';
type StatusFilter = 'all' | 'in_stock' | 'low' | 'variance';
type SortOption = 'name' | 'qty_desc' | 'val_desc' | 'recent' | 'txns_desc';
type KardexFilter = 'all' | 'receipt' | 'deduction' | 'alignment';

const formatQty = (value: number) =>
  value.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 4 });

const formatUsd = (value: number) =>
  value.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

function normalizeCategory(category?: string | null, unit?: string | null): string {
  const raw = String(category || '').trim().toLowerCase();
  if (['grain', 'protein', 'mineral', 'vitamin', 'additive'].includes(raw)) return raw;
  if (String(unit || '').trim().toLowerCase() === 'units' || String(unit || '').trim().toLowerCase() === 'bags') {
    return 'packaging';
  }
  return 'other';
}

const CATEGORY_LABELS: Record<string, string> = {
  all: 'All Groups',
  grain: 'Grains',
  protein: 'Proteins',
  mineral: 'Minerals',
  vitamin: 'Premixes & Vitamins',
  additive: 'Additives',
  packaging: 'Packaging',
  other: 'Other',
};

const CATEGORY_STYLES: Record<string, string> = {
  grain: 'bg-amber-50 text-amber-800 border-amber-200',
  protein: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  mineral: 'bg-slate-100 text-slate-700 border-slate-200',
  vitamin: 'bg-violet-50 text-violet-800 border-violet-200',
  additive: 'bg-sky-50 text-sky-800 border-sky-200',
  packaging: 'bg-teal-50 text-teal-800 border-teal-200',
  other: 'bg-slate-100 text-slate-600 border-slate-200',
};

export default function ProductionWarehouseERP({
  aggregated,
  transfers,
  pdFinishedGoods,
  varianceMaterials,
  pendingAcceptanceCount,
  pendingReceiptQuantity,
  totalSagePdQty,
  lastSagePdSync,
  lastRefresh,
  loading,
  isProductionReceiver,
  canAlignPdBalance,
  hideZeroStock,
  onToggleHideZeroStock,
  thresholdDraft,
  onChangeThresholdDraft,
  onSaveThreshold,
  onOpenAlignModal,
  onOpenBulkAlignModal,
  onRefresh,
}: ProductionWarehouseERPProps) {
  const [activeTab, setActiveTab] = useState<ErpTab>('register');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('qty_desc');
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [kardexSearch, setKardexSearch] = useState('');
  const [kardexFilter, setKardexFilter] = useState<KardexFilter>('all');

  const inspectedMaterial = useMemo(
    () => (inspectedId ? aggregated.find((m) => m.raw_material_id === inspectedId) || null : null),
    [aggregated, inspectedId],
  );

  // Executive KPIs (Sage Intacct style)
  const kpis = useMemo(() => {
    let totalValuation = 0;
    let inStockCount = 0;
    let zeroStockCount = 0;
    let criticalCount = 0;
    let lowCount = 0;

    for (const m of aggregated) {
      const pdQty = Math.max(0, m.sage_pd_quantity ?? 0);
      const mesQty = Math.max(0, m.mes_ledger_quantity);
      const refQty = m.sage_pd_quantity !== null ? pdQty : mesQty;
      const unitCost = Number(m.cost_per_unit || 0);

      if (pdQty > 0) {
        inStockCount += 1;
        totalValuation += pdQty * unitCost;
      }
      if (pdQty <= 0 && mesQty <= 0) {
        zeroStockCount += 1;
      }
      if (m.production_reorder_level > 0) {
        if (refQty <= 0) criticalCount += 1;
        else if (refQty < m.production_reorder_level) lowCount += 1;
      }
    }

    const healthyCount = Math.max(0, aggregated.length - criticalCount - lowCount);
    const readinessPct = aggregated.length > 0 ? Math.round((healthyCount / aggregated.length) * 100) : 100;
    const fgTotalBags = pdFinishedGoods.reduce((sum, fg) => sum + Number(fg.bags || 0), 0);
    const fgTotalKg = pdFinishedGoods.reduce((sum, fg) => sum + Number(fg.totalKg || 0), 0);

    return {
      totalValuation,
      inStockCount,
      zeroStockCount,
      criticalCount,
      lowCount,
      belowMinTotal: criticalCount + lowCount,
      healthyCount,
      readinessPct,
      fgTotalBags,
      fgTotalKg,
    };
  }, [aggregated, pdFinishedGoods]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: aggregated.length };
    for (const m of aggregated) {
      const cat = normalizeCategory(m.category, m.unit);
      counts[cat] = (counts[cat] || 0) + 1;
    }
    return counts;
  }, [aggregated]);

  const filteredRegister = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = aggregated.filter((m) => {
      if (
        q &&
        !m.name.toLowerCase().includes(q) &&
        !m.code.toLowerCase().includes(q) &&
        !(m.sage_code || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      const cat = normalizeCategory(m.category, m.unit);
      if (categoryFilter !== 'all' && cat !== categoryFilter) return false;

      const pdQty = m.sage_pd_quantity ?? 0;
      const mesQty = Math.max(0, m.mes_ledger_quantity);
      if (hideZeroStock && pdQty <= 0 && mesQty <= 0) return false;

      if (statusFilter === 'in_stock') return pdQty > 0;
      if (statusFilter === 'low') {
        const refQty = m.sage_pd_quantity !== null ? pdQty : mesQty;
        return m.production_reorder_level > 0 && refQty < m.production_reorder_level;
      }
      if (statusFilter === 'variance') {
        return m.sage_pd_quantity !== null && Math.abs(pdQty - mesQty) > 0.01;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      const aQty = Math.max(0, a.sage_pd_quantity ?? 0);
      const bQty = Math.max(0, b.sage_pd_quantity ?? 0);
      if (sortBy === 'qty_desc') {
        if (bQty !== aQty) return bQty - aQty;
        return a.name.localeCompare(b.name);
      }
      if (sortBy === 'val_desc') {
        const aVal = aQty * Number(a.cost_per_unit || 0);
        const bVal = bQty * Number(b.cost_per_unit || 0);
        if (bVal !== aVal) return bVal - aVal;
        return a.name.localeCompare(b.name);
      }
      if (sortBy === 'recent') {
        return String(b.last_transfer || '').localeCompare(String(a.last_transfer || ''));
      }
      if (sortBy === 'txns_desc') {
        if (b.transfer_count !== a.transfer_count) return b.transfer_count - a.transfer_count;
        return a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });
  }, [aggregated, search, categoryFilter, statusFilter, hideZeroStock, sortBy]);

  // Global PD Kardex (SAP B1 Inventory Audit Report)
  const filteredKardex = useMemo(() => {
    const materialIds = new Set(aggregated.map((m) => m.raw_material_id));
    const q = kardexSearch.trim().toLowerCase();
    return transfers
      .filter((t) => materialIds.has(t.raw_material_id))
      .filter((t) => {
        const qty = Number(t.quantity || 0);
        const isAlign = t.reference_type === 'pd_balance_alignment';
        if (kardexFilter === 'alignment' && !isAlign) return false;
        if (kardexFilter === 'receipt' && (isAlign || qty <= 0)) return false;
        if (kardexFilter === 'deduction' && (isAlign || qty >= 0)) return false;
        if (!q) return true;
        return (
          String(t.raw_materials?.name || '').toLowerCase().includes(q) ||
          String(t.raw_materials?.code || '').toLowerCase().includes(q) ||
          String(t.batch_number || '').toLowerCase().includes(q) ||
          String(t.notes || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 300);
  }, [transfers, aggregated, kardexSearch, kardexFilter]);

  const replenishmentRows = useMemo(() => {
    return aggregated
      .filter((m) => m.production_reorder_level > 0 || (m.sage_pd_quantity ?? 0) > 0)
      .sort((a, b) => {
        const aMin = a.production_reorder_level;
        const bMin = b.production_reorder_level;
        const aRatio = aMin > 0 ? Math.max(0, a.sage_pd_quantity ?? 0) / aMin : 999;
        const bRatio = bMin > 0 ? Math.max(0, b.sage_pd_quantity ?? 0) / bMin : 999;
        if (aRatio !== bRatio) return aRatio - bRatio;
        return a.name.localeCompare(b.name);
      });
  }, [aggregated]);

  const movedThisWeek = useMemo(
    () =>
      transferQuantitySummary(
        transfers
          .filter((t) => Date.now() - new Date(t.movement_date || t.created_at).getTime() <= 7 * 24 * 60 * 60 * 1000)
          .map((t) => ({ ...t, quantity: Math.abs(Number(t.quantity || 0)) })),
      ),
    [transfers],
  );

  function exportRegisterCsv() {
    const headers = [
      'Item Code',
      'Sage Code',
      'Material Name',
      'Group',
      'Unit',
      'Sage PD (WH 19)',
      'MES Floor Ledger',
      'Variance',
      'Unit Cost (USD)',
      'Valuation (USD)',
      'Floor Min',
      'Last Movement',
      'Txns',
    ];
    const csvRows = [
      headers.join(','),
      ...filteredRegister.map((m) => {
        const pdQty = m.sage_pd_quantity ?? 0;
        const mesQty = Math.max(0, m.mes_ledger_quantity);
        const variance = m.sage_pd_quantity !== null ? pdQty - mesQty : 0;
        const unitCost = Number(m.cost_per_unit || 0);
        const valuation = Math.max(0, pdQty) * unitCost;
        const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        return [
          esc(m.code),
          esc(m.sage_code || m.code),
          esc(m.name),
          esc(CATEGORY_LABELS[normalizeCategory(m.category, m.unit)] || 'Other'),
          esc(m.unit),
          pdQty.toFixed(4),
          mesQty.toFixed(4),
          variance.toFixed(4),
          unitCost.toFixed(4),
          valuation.toFixed(2),
          m.production_reorder_level.toFixed(2),
          esc(m.last_transfer ? format(new Date(m.last_transfer), 'yyyy-MM-dd') : ''),
          m.transfer_count,
        ].join(',');
      }),
    ];
    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `PD_Warehouse_WH19_Register_${format(new Date(), 'yyyyMMdd_HHmm')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="mx-auto max-w-[1540px] space-y-4 p-4 lg:p-6">
      {/* Executive ERP Warehouse Header (Sage Intacct + Sage X3 inspired) */}
      <section className="relative overflow-hidden rounded-2xl border border-[#142544] bg-gradient-to-r from-[#0a182b] via-[#0f223d] to-[#0c2d3e] px-5 py-5 text-white shadow-lg">
        <div className="pointer-events-none absolute -right-14 -top-14 h-48 w-48 rounded-full bg-teal-400/10 blur-2xl" />
        <div className="relative flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
              <span className="rounded-md border border-amber-400/50 bg-amber-400/10 px-2.5 py-0.5 uppercase tracking-wider text-amber-300">
                WH 19 · PD
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/40 bg-emerald-400/10 px-2.5 py-0.5 text-emerald-300">
                <Radio className="h-3 w-3" /> Live Sage Auto-Sync
              </span>
              {varianceMaterials.length === 0 ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-teal-400/40 bg-teal-400/15 px-2.5 py-0.5 text-teal-200">
                  <ShieldCheck className="h-3 w-3" /> MES = Sage Aligned
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/50 bg-amber-400/20 px-2.5 py-0.5 text-amber-200">
                  <AlertTriangle className="h-3 w-3" /> {varianceMaterials.length} Variance{varianceMaterials.length === 1 ? '' : 's'}
                </span>
              )}
            </div>
            <h1 className="mt-2.5 text-2xl font-extrabold tracking-tight text-white">
              Production Warehouse (PD)
            </h1>
            <p className="mt-0.5 text-xs text-slate-300">
              Standalone Warehouse 19 Stock Ledger · {kpis.inStockCount} stocked SKUs of {aggregated.length} tracked · Last Sage sync{' '}
              {lastSagePdSync ? format(new Date(lastSagePdSync), 'dd MMM HH:mm') : 'pending'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/incoming-materials"
              className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                pendingAcceptanceCount > 0
                  ? 'border-amber-400/60 bg-amber-400/15 text-amber-200 hover:bg-amber-400/25'
                  : 'border-white/15 bg-white/10 text-slate-200 hover:bg-white/15'
              }`}
            >
              <ArrowRightLeft className="h-3.5 w-3.5" />
              Incoming Materials
              {pendingAcceptanceCount > 0 && (
                <span className="rounded-md bg-amber-400 px-1.5 py-0.5 text-[10px] font-extrabold text-slate-950">
                  {pendingAcceptanceCount}
                </span>
              )}
            </Link>

            <button
              type="button"
              onClick={exportRegisterCsv}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-white/20"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>

            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex items-center gap-1.5 rounded-xl bg-teal-500 px-3.5 py-2 text-xs font-extrabold text-slate-950 shadow-sm transition hover:bg-teal-400"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>
      </section>

      {/* 5 Executive ERP KPI Tiles (Sage Intacct financial + operational strip) */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">PD Stock Valuation</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-100">
              <DollarSign className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className="mt-2 font-mono text-xl font-extrabold tracking-tight text-slate-900 tabular-nums">
            {formatUsd(kpis.totalValuation)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {kpis.inStockCount} stocked items in WH 19
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">On-Hand Stock (WH 19)</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-teal-50 text-teal-700 border border-teal-100">
              <Package className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className="mt-2 font-mono text-lg font-extrabold tracking-tight text-slate-900 tabular-nums truncate" title={totalSagePdQty}>
            {totalSagePdQty}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            7-day movement: {movedThisWeek}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setActiveTab('replenishment')}
          className="rounded-xl border border-slate-200 bg-white p-4 text-left shadow-2xs transition hover:border-teal-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">Floor Min Health</span>
            <span className={`flex h-7 w-7 items-center justify-center rounded-lg border ${
              kpis.criticalCount > 0
                ? 'bg-rose-50 text-rose-600 border-rose-100'
                : kpis.lowCount > 0
                  ? 'bg-amber-50 text-amber-600 border-amber-100'
                  : 'bg-emerald-50 text-emerald-600 border-emerald-100'
            }`}>
              <Activity className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className="mt-2 font-mono text-xl font-extrabold tracking-tight text-slate-900 tabular-nums">
            {kpis.readinessPct}%
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {kpis.belowMinTotal > 0 ? `${kpis.belowMinTotal} below floor min` : 'All mins covered'}
          </p>
        </button>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">Sage vs MES Ledger</span>
            <span className={`flex h-7 w-7 items-center justify-center rounded-lg border ${
              varianceMaterials.length === 0
                ? 'bg-emerald-50 text-emerald-600 border-emerald-100'
                : 'bg-amber-50 text-amber-600 border-amber-100'
            }`}>
              <Scale className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className={`mt-2 text-lg font-extrabold tracking-tight ${
            varianceMaterials.length === 0 ? 'text-emerald-700' : 'text-amber-700'
          }`}>
            {varianceMaterials.length === 0 ? '100% Aligned' : `${varianceMaterials.length} Variance${varianceMaterials.length === 1 ? '' : 's'}`}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {pendingAcceptanceCount > 0 ? `${pendingReceiptQuantity} in Buffer` : 'Refreshed ' + format(lastRefresh, 'HH:mm:ss')}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setActiveTab('finished_goods')}
          className="rounded-xl border border-slate-200 bg-white p-4 text-left shadow-2xs transition hover:border-teal-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">Staged FG in PD</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-50 text-sky-700 border border-sky-100">
              <Boxes className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className="mt-2 font-mono text-xl font-extrabold tracking-tight text-slate-900 tabular-nums">
            {kpis.fgTotalBags.toLocaleString()} <span className="text-xs font-semibold text-slate-500">bags</span>
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {(kpis.fgTotalKg / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} t · {pdFinishedGoods.length} SKU{pdFinishedGoods.length === 1 ? '' : 's'}
          </p>
        </button>
      </section>

      {/* Sage X3 Multi-Inquiry Workspace Tabs */}
      <nav className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xs" aria-label="Production warehouse ERP views">
        {(
          [
            { id: 'register', label: 'Inventory Register', icon: Layers, count: aggregated.length },
            { id: 'kardex', label: 'Stock Kardex (Movements)', icon: History, count: transfers.length },
            { id: 'finished_goods', label: 'Finished Goods in PD', icon: Boxes, count: pdFinishedGoods.length },
            { id: 'replenishment', label: 'Replenishment & Min Levels', icon: SlidersHorizontal, count: kpis.belowMinTotal },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                active
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
              <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-extrabold ${
                active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
              }`}>
                {tab.count}
              </span>
            </button>
          );
        })}
      </nav>

      {/* TAB 1: MASTER INVENTORY REGISTER (SAP B1 + Sage 200 Evolution Grid) */}
      {activeTab === 'register' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
          {/* Faceted Filter & Item-Group Toolbar */}
          <div className="space-y-3 border-b border-slate-200 bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative min-w-[240px] flex-1 max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search material name, MES code, or Sage code..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs font-medium text-slate-800 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: 'all', label: 'All', count: aggregated.length },
                    { id: 'in_stock', label: 'In Stock', count: kpis.inStockCount },
                    { id: 'low', label: 'Below Min', count: kpis.belowMinTotal },
                    { id: 'variance', label: 'Variance', count: varianceMaterials.length },
                  ] as const
                ).map((pill) => (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setStatusFilter(pill.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                      statusFilter === pill.id
                        ? 'bg-slate-900 text-white shadow-2xs'
                        : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <span>{pill.label}</span>
                    <span className={`rounded px-1.5 py-0.25 text-[10px] font-extrabold ${
                      statusFilter === pill.id ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
                    }`}>
                      {pill.count}
                    </span>
                  </button>
                ))}
              </div>

              <button
                type="button"
                aria-pressed={hideZeroStock}
                onClick={onToggleHideZeroStock}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                  hideZeroStock
                    ? 'border-teal-600 bg-teal-600 text-white shadow-2xs'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
                title={hideZeroStock ? 'Click to show zero-stock items too' : 'Hide items with 0.0000 balance'}
              >
                {hideZeroStock ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                <span>{hideZeroStock ? `0 Stock Hidden (${kpis.zeroStockCount})` : 'Hide 0 Stock'}</span>
              </button>

              <select
                aria-label="Sort inventory register"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 focus:border-teal-500 focus:outline-none"
              >
                <option value="qty_desc">Sort: Highest Stock</option>
                <option value="val_desc">Sort: Highest Valuation</option>
                <option value="name">Sort: Name (A–Z)</option>
                <option value="recent">Sort: Latest Movement</option>
                <option value="txns_desc">Sort: Most Active</option>
              </select>

              {canAlignPdBalance && varianceMaterials.length > 0 && (
                <button
                  type="button"
                  onClick={onOpenBulkAlignModal}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-1.5 text-xs font-bold text-teal-800 hover:bg-teal-600 hover:text-white transition"
                >
                  <Scale className="h-3.5 w-3.5" />
                  Align All ({varianceMaterials.length})
                </button>
              )}
            </div>

            {/* Sage 200 Evolution Item Group Strip */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Item Group:</span>
              {(['all', 'grain', 'protein', 'mineral', 'vitamin', 'additive', 'packaging', 'other'] as const)
                .filter((cat) => cat === 'all' || (categoryCounts[cat] || 0) > 0)
                .map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition ${
                      categoryFilter === cat
                        ? 'border-teal-600 bg-teal-600 text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {CATEGORY_LABELS[cat]} <span className="opacity-75">({categoryCounts[cat] || 0})</span>
                  </button>
                ))}
            </div>
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-20">
              <div className="h-8 w-8 animate-spin rounded-full border-4 border-teal-200 border-t-teal-600" />
            </div>
          ) : filteredRegister.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-slate-400">
              <Boxes className="mb-2 h-10 w-10" />
              <p className="text-sm font-semibold text-slate-600">No items match your active filters</p>
              <p className="mt-1 text-xs">Clear search, change item group, or toggle Hide 0 Stock.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-4 py-3">Item Code / Description</th>
                    <th className="px-3 py-3 hidden xl:table-cell">Group</th>
                    <th className="px-4 py-3 text-right">Sage PD (WH 19)</th>
                    <th className="px-4 py-3 text-right hidden md:table-cell">MES Floor Ledger</th>
                    <th className="px-4 py-3 text-right hidden lg:table-cell">Valuation (USD)</th>
                    <th className="px-4 py-3 text-right hidden lg:table-cell">Sync / Status</th>
                    <th className="px-4 py-3 text-right hidden sm:table-cell">Last Activity</th>
                    <th className="px-3 py-3 text-right w-12">Card</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredRegister.map((m) => {
                    const cat = normalizeCategory(m.category, m.unit);
                    const hasSage = m.sage_pd_quantity !== null;
                    const pdQty = Math.max(0, m.sage_pd_quantity ?? 0);
                    const mesQty = Math.max(0, m.mes_ledger_quantity);
                    const variance = hasSage ? (m.sage_pd_quantity as number) - mesQty : null;
                    const unitCost = Number(m.cost_per_unit || 0);
                    const valuation = pdQty * unitCost;
                    const isLow = m.production_reorder_level > 0 && (hasSage ? pdQty : mesQty) < m.production_reorder_level;
                    const isSelected = inspectedId === m.raw_material_id;

                    return (
                      <tr
                        key={m.raw_material_id}
                        onClick={() => setInspectedId(m.raw_material_id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-teal-50/70' : 'hover:bg-slate-50/90'
                        }`}
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                              isLow
                                ? 'border-amber-200 bg-amber-50 text-amber-600'
                                : pdQty > 0
                                  ? 'border-teal-100 bg-teal-50 text-teal-700'
                                  : 'border-slate-200 bg-slate-50 text-slate-400'
                            }`}>
                              <Package className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <p className="truncate text-[13px] font-bold text-slate-900">{m.name}</p>
                                {isLow && (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase text-amber-800">
                                    Low
                                  </span>
                                )}
                              </div>
                              <p className="font-mono text-[11px] text-slate-500">
                                {m.code}
                                {m.sage_code && m.sage_code !== m.code ? ` · Sage ${m.sage_code}` : ''}
                              </p>
                            </div>
                          </div>
                        </td>

                        <td className="px-3 py-3 hidden xl:table-cell">
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${CATEGORY_STYLES[cat] || CATEGORY_STYLES.other}`}>
                            {CATEGORY_LABELS[cat] || 'Other'}
                          </span>
                        </td>

                        <td className="px-4 py-3 text-right">
                          <p className={`font-mono text-[13px] font-extrabold tabular-nums ${
                            hasSage && pdQty > 0 ? 'text-emerald-700' : 'text-slate-400'
                          }`}>
                            {hasSage ? `${formatQty(m.sage_pd_quantity as number)} ${m.unit}` : 'Not synced'}
                          </p>
                          <p className="text-[10.5px] text-slate-400">
                            {m.sage_pd_synced_at ? format(new Date(m.sage_pd_synced_at), 'dd MMM HH:mm') : 'Pending sync'}
                          </p>
                        </td>

                        <td className="px-4 py-3 text-right hidden md:table-cell">
                          <p className="font-mono font-semibold text-slate-800 tabular-nums">
                            {formatQty(mesQty)} <span className="text-[10.5px] font-normal text-slate-400">{m.unit}</span>
                          </p>
                          <p className="text-[10.5px] text-slate-400">PRODUCTION</p>
                        </td>

                        <td className="px-4 py-3 text-right hidden lg:table-cell">
                          <p className={`font-mono font-bold tabular-nums ${valuation > 0 ? 'text-slate-900' : 'text-slate-400'}`}>
                            {valuation > 0 ? formatUsd(valuation) : '—'}
                          </p>
                          <p className="font-mono text-[10.5px] text-slate-400">
                            {unitCost > 0 ? `@ $${unitCost.toFixed(2)}/${m.unit}` : 'No cost'}
                          </p>
                        </td>

                        <td className="px-4 py-3 text-right hidden lg:table-cell">
                          {variance === null ? (
                            <span className="text-slate-400">—</span>
                          ) : Math.abs(variance) <= 0.01 ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-bold text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" /> Aligned
                            </span>
                          ) : (
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 font-mono text-[10.5px] font-bold text-amber-800 tabular-nums">
                                {variance > 0 ? '+' : ''}{formatQty(variance)}
                              </span>
                              {canAlignPdBalance && (
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onOpenAlignModal(m);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-teal-300 bg-teal-50 px-2 py-0.5 text-[10.5px] font-bold text-teal-800 hover:bg-teal-600 hover:text-white transition"
                                >
                                  <Scale className="h-3 w-3" /> Align
                                </button>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="px-4 py-3 text-right hidden sm:table-cell">
                          <p className="text-[11.5px] font-medium text-slate-700">
                            {m.last_transfer ? format(new Date(m.last_transfer), 'dd MMM yyyy') : '—'}
                          </p>
                          <p className="text-[10.5px] text-slate-400">{m.transfer_count} txn{m.transfer_count === 1 ? '' : 's'}</p>
                        </td>

                        <td className="px-3 py-3 text-right">
                          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500">
                            <ChevronRight className="h-4 w-4" />
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-500">
            <span>
              Showing <strong>{filteredRegister.length}</strong> of <strong>{aggregated.length}</strong> WH 19 items
              {hideZeroStock ? ` (${kpis.zeroStockCount} zero-stock hidden)` : ''}
            </span>
            <span>Click any row to open the SAP/Sage Item Master &amp; Stock Kardex drawer</span>
          </div>
        </section>
      )}

      {/* TAB 2: GLOBAL STOCK KARDEX (SAP B1 Inventory Audit Report) */}
      {activeTab === 'kardex' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/70 p-4">
            <div className="relative min-w-[240px] flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={kardexSearch}
                onChange={(e) => setKardexSearch(e.target.value)}
                placeholder="Search material, batch / MFP #, or notes..."
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs font-medium text-slate-800 focus:border-teal-500 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'All Movements' },
                  { id: 'receipt', label: 'Floor Receipts' },
                  { id: 'deduction', label: 'PD Deductions' },
                  { id: 'alignment', label: 'PD Alignments' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setKardexFilter(f.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    kardexFilter === f.id
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Material</th>
                  <th className="px-4 py-3">Batch / Ref</th>
                  <th className="px-4 py-3">Movement Type</th>
                  <th className="px-4 py-3 text-right">Quantity</th>
                  <th className="px-4 py-3">Audit Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredKardex.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-slate-400">
                      No PD floor movements match this filter.
                    </td>
                  </tr>
                ) : (
                  filteredKardex.map((t) => {
                    const qty = Number(t.quantity || 0);
                    const isAlign = t.reference_type === 'pd_balance_alignment';
                    const isDeduction = qty < 0;
                    return (
                      <tr key={t.id} className="hover:bg-slate-50/80">
                        <td className="whitespace-nowrap px-4 py-2.5 font-mono text-slate-600">
                          {t.movement_date ? format(new Date(t.movement_date), 'dd MMM yyyy HH:mm') : '—'}
                        </td>
                        <td className="px-4 py-2.5">
                          <p className="font-bold text-slate-900">{t.raw_materials?.name || 'Material'}</p>
                          <p className="font-mono text-[10.5px] text-slate-400">{t.raw_materials?.code || ''}</p>
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 font-mono font-semibold text-slate-700">
                          {t.batch_number || '—'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5">
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                            isAlign
                              ? 'border-sky-200 bg-sky-50 text-sky-700'
                              : isDeduction
                                ? 'border-rose-200 bg-rose-50 text-rose-700'
                                : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          }`}>
                            {isAlign ? 'PD Alignment' : isDeduction ? 'PD Deduction' : 'Floor Receipt'}
                          </span>
                        </td>
                        <td className={`whitespace-nowrap px-4 py-2.5 text-right font-mono font-bold tabular-nums ${
                          isDeduction ? 'text-rose-700' : 'text-emerald-700'
                        }`}>
                          {qty > 0 ? '+' : ''}{qty.toLocaleString()} {t.unit}
                        </td>
                        <td className="max-w-md truncate px-4 py-2.5 text-slate-600" title={t.notes || ''}>
                          {t.notes || '—'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <div className="border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-500">
            Showing latest {filteredKardex.length} PD floor ledger entries
          </div>
        </section>
      )}

      {/* TAB 3: MANUFACTURED FINISHED GOODS STAGED IN PD (WH 19) */}
      {activeTab === 'finished_goods' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/70 px-5 py-4">
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">
                Manufactured Finished Goods in PD (Warehouse 19)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Completed production output staged in WH 19 ready for transfer PD → DEB ({kpis.fgTotalBags.toLocaleString()} bags · {(kpis.fgTotalKg / 1000).toFixed(1)} t)
              </p>
            </div>
            <Link
              to="/finished-goods"
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-bold text-white shadow-2xs hover:bg-teal-700 transition"
            >
              Transfer PD → DEB <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          {pdFinishedGoods.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-400">
              No finished goods currently staged in Production Warehouse (WH 19).
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-4 py-3">Finished Product</th>
                    <th className="px-4 py-3">Sage Code</th>
                    <th className="px-4 py-3 text-right">Pack Size</th>
                    <th className="px-4 py-3 text-right">Bags (Units)</th>
                    <th className="px-4 py-3 text-right">Total Weight (kg)</th>
                    <th className="px-4 py-3 text-right">Last Sync</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {pdFinishedGoods.map((fg) => (
                    <tr key={fg.code} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-bold text-slate-900">{fg.name}</td>
                      <td className="px-4 py-3 font-mono text-slate-600">{fg.code}</td>
                      <td className="px-4 py-3 text-right font-mono text-slate-500">{fg.bagKg} kg</td>
                      <td className="px-4 py-3 text-right font-mono font-extrabold text-teal-700">
                        {fg.bags.toLocaleString()} bags
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-slate-800">
                        {fg.totalKg.toLocaleString()} kg
                      </td>
                      <td className="px-4 py-3 text-right text-slate-500">
                        {fg.syncedAt ? format(new Date(fg.syncedAt), 'dd MMM HH:mm') : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 4: REPLENISHMENT & MIN LEVELS (Sage 200 Evolution Reorder Control) */}
      {activeTab === 'replenishment' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/70 px-5 py-4">
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">PD Floor Replenishment &amp; Minimum Levels</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Set Warehouse 19 minimum stock levels to trigger low-stock replenishment alerts before production runs short.
              </p>
            </div>
            <Link
              to="/material-transfer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-1.5 text-xs font-bold text-teal-800 hover:bg-teal-600 hover:text-white transition"
            >
              <Truck className="h-3.5 w-3.5" /> Request RM → PD Transfer
            </Link>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-3">Material</th>
                  <th className="px-4 py-3 text-right">On-Hand (WH 19)</th>
                  <th className="px-4 py-3 text-right">Floor Minimum</th>
                  <th className="px-4 py-3 w-48">Coverage</th>
                  <th className="px-4 py-3 text-right">Shortfall</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {replenishmentRows.map((m) => {
                  const onHand = Math.max(0, m.sage_pd_quantity ?? 0);
                  const minLevel = m.production_reorder_level;
                  const pct = minLevel > 0 ? Math.min(100, Math.round((onHand / minLevel) * 100)) : 100;
                  const shortfall = minLevel > 0 ? Math.max(0, minLevel - onHand) : 0;
                  return (
                    <tr key={m.raw_material_id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3">
                        <p className="font-bold text-slate-900">{m.name}</p>
                        <p className="font-mono text-[10.5px] text-slate-400">{m.code}</p>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-slate-900">
                        {formatQty(onHand)} {m.unit}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {!isProductionReceiver ? (
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={thresholdDraft[m.raw_material_id] ?? String(m.production_reorder_level || '')}
                              onChange={(e) => onChangeThresholdDraft(m.raw_material_id, e.target.value)}
                              onBlur={(e) => onSaveThreshold(m.raw_material_id, e.target.value)}
                              className="w-24 rounded-md border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs text-slate-800 focus:border-teal-500 focus:outline-none"
                            />
                            <span className="text-[10.5px] text-slate-400">{m.unit}</span>
                          </div>
                        ) : (
                          <span className="font-mono text-slate-600">{minLevel > 0 ? `${minLevel} ${m.unit}` : 'Not set'}</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {minLevel > 0 ? (
                          <div className="space-y-1">
                            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                              <div
                                className={`h-full rounded-full ${
                                  onHand <= 0 ? 'bg-rose-500' : onHand < minLevel ? 'bg-amber-500' : 'bg-emerald-500'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <p className="text-[10px] font-semibold text-slate-500">{pct}% of floor min</p>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">No minimum set</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold">
                        {shortfall > 0 ? (
                          <span className="text-rose-700">-{formatQty(shortfall)} {m.unit}</span>
                        ) : (
                          <span className="text-emerald-700">OK</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* SAP B1 / Sage X3 SLIDE-OVER ITEM MASTER & KARDEX DRAWER */}
      {inspectedMaterial && (() => {
        const m = inspectedMaterial;
        const cat = normalizeCategory(m.category, m.unit);
        const hasSage = m.sage_pd_quantity !== null;
        const pdQty = Math.max(0, m.sage_pd_quantity ?? 0);
        const mesQty = Math.max(0, m.mes_ledger_quantity);
        const variance = hasSage ? (m.sage_pd_quantity as number) - mesQty : null;
        const unitCost = Number(m.cost_per_unit || 0);
        const valuation = pdQty * unitCost;
        const minLevel = m.production_reorder_level;
        const coverPct = minLevel > 0 ? Math.min(100, Math.round((pdQty / minLevel) * 100)) : 100;

        return (
          <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/45" role="dialog" aria-modal="true" aria-labelledby="pd-item-card-title">
            <div className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl">
              <header className="flex items-start justify-between gap-4 border-b border-slate-800 bg-slate-950 px-6 py-4 text-white">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-teal-500/20 px-2 py-0.5 font-mono text-[10.5px] font-bold text-teal-300">
                      WH 19 · PD
                    </span>
                    <span className="rounded bg-white/10 px-2 py-0.5 text-[10.5px] font-bold text-slate-200">
                      {CATEGORY_LABELS[cat] || 'Other'}
                    </span>
                  </div>
                  <h2 id="pd-item-card-title" className="mt-1.5 truncate text-lg font-extrabold">
                    {m.name}
                  </h2>
                  <p className="font-mono text-xs text-slate-400">
                    Code: {m.code}{m.sage_code && m.sage_code !== m.code ? ` · Sage: ${m.sage_code}` : ''} · Unit: {m.unit}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectedId(null)}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-white/5 text-slate-300 hover:bg-white/15 hover:text-white"
                  aria-label="Close item card"
                >
                  <X className="h-4 w-4" />
                </button>
              </header>

              <div className="flex-1 space-y-5 overflow-y-auto p-6 text-xs">
                {/* 4 Item KPI Tiles */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Sage PD (19)</p>
                    <p className="mt-1 font-mono text-sm font-extrabold text-emerald-900">
                      {hasSage ? formatQty(m.sage_pd_quantity as number) : '—'}
                    </p>
                    <p className="text-[10px] text-emerald-700/80">{m.unit}</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">MES Floor</p>
                    <p className="mt-1 font-mono text-sm font-extrabold text-slate-900">{formatQty(mesQty)}</p>
                    <p className="text-[10px] text-slate-500">PRODUCTION</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Unit Cost</p>
                    <p className="mt-1 font-mono text-sm font-extrabold text-slate-900">
                      {unitCost > 0 ? `$${unitCost.toFixed(4)}` : '—'}
                    </p>
                    <p className="text-[10px] text-slate-500">per {m.unit}</p>
                  </div>
                  <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-3">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-teal-700">Valuation</p>
                    <p className="mt-1 font-mono text-sm font-extrabold text-teal-900">
                      {valuation > 0 ? formatUsd(valuation) : '—'}
                    </p>
                    <p className="text-[10px] text-teal-700/80">WH 19 value</p>
                  </div>
                </div>

                {/* Reconciliation & Replenishment Control Bar */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-700">Reconciliation Status:</span>
                      {variance === null ? (
                        <span className="text-slate-500">Awaiting Sage sync</span>
                      ) : Math.abs(variance) <= 0.01 ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-bold text-emerald-700">
                          <CheckCircle2 className="h-3 w-3" /> Aligned
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-mono font-bold text-amber-800">
                          {variance > 0 ? '+' : ''}{formatQty(variance)} {m.unit}
                        </span>
                      )}
                    </div>

                    {canAlignPdBalance && (
                      <button
                        type="button"
                        onClick={() => onOpenAlignModal(m)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-1.5 font-bold text-teal-800 hover:bg-teal-600 hover:text-white transition"
                      >
                        <Scale className="h-3.5 w-3.5" /> Adjust / Align Balance
                      </button>
                    )}
                  </div>

                  {!isProductionReceiver && (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
                      <div className="flex-1 min-w-[180px]">
                        <p className="font-bold text-slate-700">Floor Minimum Threshold</p>
                        {minLevel > 0 ? (
                          <div className="mt-1.5 flex items-center gap-2">
                            <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200">
                              <div
                                className={`h-full rounded-full ${pdQty < minLevel ? 'bg-amber-500' : 'bg-emerald-500'}`}
                                style={{ width: `${coverPct}%` }}
                              />
                            </div>
                            <span className="font-mono text-[11px] font-semibold text-slate-600">{coverPct}%</span>
                          </div>
                        ) : (
                          <p className="text-[11px] text-slate-400">Set a minimum level to enable low-stock alerts.</p>
                        )}
                      </div>
                      <div className="inline-flex items-center gap-1.5">
                        <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" />
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={thresholdDraft[m.raw_material_id] ?? String(m.production_reorder_level || '')}
                          onChange={(e) => onChangeThresholdDraft(m.raw_material_id, e.target.value)}
                          onBlur={(e) => onSaveThreshold(m.raw_material_id, e.target.value)}
                          className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-xs font-bold text-slate-800 focus:border-teal-500 focus:outline-none"
                        />
                        <span className="text-[11px] text-slate-500">{m.unit}</span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Item Movement Kardex */}
                <div className="overflow-hidden rounded-xl border border-slate-200">
                  <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5">
                    <span className="font-bold uppercase tracking-wider text-slate-600">
                      Item Stock Kardex ({m.transfers.length} entries)
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                      <Calendar className="h-3 w-3" />
                      {m.last_transfer ? `Last: ${format(new Date(m.last_transfer), 'dd MMM yyyy')}` : 'No movements'}
                    </span>
                  </div>

                  {m.transfers.length === 0 ? (
                    <p className="p-6 text-center text-slate-400">No floor movements recorded for this item yet.</p>
                  ) : (
                    <div className="max-h-96 overflow-y-auto">
                      <table className="w-full text-xs">
                        <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-left text-[10px] font-bold uppercase text-slate-500">
                          <tr>
                            <th className="px-3 py-2">Date</th>
                            <th className="px-3 py-2">Batch / Ref</th>
                            <th className="px-3 py-2">Type</th>
                            <th className="px-3 py-2 text-right">Qty</th>
                            <th className="px-3 py-2">Notes</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {m.transfers.map((t) => {
                            const qty = Number(t.quantity || 0);
                            const isAlign = t.reference_type === 'pd_balance_alignment';
                            const isDeduction = qty < 0;
                            return (
                              <tr key={t.id} className="hover:bg-slate-50">
                                <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-600">
                                  {t.movement_date ? format(new Date(t.movement_date), 'dd MMM yyyy') : '—'}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-700">
                                  {t.batch_number || '—'}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2">
                                  <span className={`inline-flex rounded-full border px-2 py-0.5 text-[9.5px] font-bold uppercase ${
                                    isAlign
                                      ? 'border-sky-200 bg-sky-50 text-sky-700'
                                      : isDeduction
                                        ? 'border-rose-200 bg-rose-50 text-rose-700'
                                        : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                  }`}>
                                    {isAlign ? 'PD Alignment' : isDeduction ? 'PD Deduction' : 'Floor Receipt'}
                                  </span>
                                </td>
                                <td className={`whitespace-nowrap px-3 py-2 text-right font-mono font-bold tabular-nums ${
                                  isDeduction ? 'text-rose-700' : 'text-emerald-700'
                                }`}>
                                  {qty > 0 ? '+' : ''}{qty.toLocaleString()} {t.unit}
                                </td>
                                <td className="max-w-[200px] truncate px-3 py-2 text-slate-600" title={t.notes || ''}>
                                  {t.notes || '—'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
