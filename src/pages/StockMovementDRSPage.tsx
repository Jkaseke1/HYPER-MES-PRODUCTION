import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  eachDayOfInterval,
  endOfMonth,
  format,
  getDate,
  getISOWeek,
  parseISO,
  startOfMonth,
  subDays,
} from 'date-fns';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  BarChart3,
  CalendarDays,
  Download,
  Eye,
  EyeOff,
  FileSearch,
  FileSpreadsheet,
  Filter,
  Layers,
  Package,
  RefreshCw,
  Scale,
  Search,
  Truck,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import * as XLSX from 'xlsx';
import { supabase } from '../lib/supabase';
import StatusBadge from '../components/ui/StatusBadge';
import { useRealtimeRefresh } from '../hooks/useRealtimeRefresh';
import MaterialReconciliationDrawer from '../components/reports/MaterialReconciliationDrawer';

const BULK_MATERIAL_ORDER = [
  'Beef Carcass Meal',
  'Poultry Render',
  'Solvent Soya',
  'Full Fat Soya Meal',
  'Low Fat Soya Meal',
  'Soya Beans',
  'Cotton Seed',
  'Cottonseed Meal',
  'Sunflower Cake',
  'Sunflower Meal',
  'Sunflower Seeds',
  'Sesame Seeds',
  'Congluten',
  'Maize Yellow',
  'Maize White',
  'Mealie Meal',
  'Millet',
  'Maize Bran',
  'Wheat Bran',
  'RICE BRAN',
  'Sorghum',
  'Mollases',
  'Hay Bales',
  'Cotton Hulls',
  'Cotton cake fuzzy',
  'Lucerne pellets',
  'Maltculms',
  'Thin Corn',
  'Wheat Straw',
  'Sorghum Straw/Pellets',
  'Limestone flour',
  'Limestone grits',
  'Magnesium Oxide',
  'Mono calcium Phosphate',
  'Calcium Oxide',
  'Salt Fine',
  'Salt Course',
];

type TabKey = 'summary' | 'received' | 'outgoing' | 'matrix';
type MatrixMode = 'received' | 'outgoing';

interface RawMaterialRecord {
  id: string;
  name: string;
  code: string;
  sage_code?: string | null;
  unit?: string | null;
  category?: string | null;
  current_stock: number | null;
  cost_per_unit?: number | null;
}

interface ReceivedLine {
  id: string;
  date: string;
  week: number;
  materialId: string | null;
  materialName: string;
  materialCode: string;
  supplier: string;
  truck: string;
  wbQtyKg: number | null;
  grvQtyKg: number;
  varianceKg: number | null;
  grvNumber: string;
  wbtNumber: string;
  status: string;
  comments: string;
}

interface OutgoingLine {
  id: string;
  date: string;
  week: number;
  materialId: string | null;
  materialName: string;
  materialCode: string;
  qtyKg: number;
  istNumber: string;
  fromWarehouse: string;
  toLocation: string;
  purpose: string;
  status: string;
  comments: string;
}

interface DrsSummaryRow {
  key: string;
  materialId: string | null;
  name: string;
  code: string;
  isBulk: boolean;
  snapshotId: string | null;
  openingKg: number;
  openingSource: 'stock_take' | 'derived';
  openingLabel?: string;
  receivedKg: number;
  receivedCount: number;
  totalAvailableKg: number;
  outgoingKg: number;
  outgoingCount: number;
  theoClosingKg: number;
  physicalStockKg: number | null;
  physicalSource: 'snapshot' | 'stock_take' | 'manual' | null;
  mesStockKg: number;
  systemStockKg: number;
  pdStockKg: number;
  varianceKg: number;
  varianceBasis: 'physical_vs_sage' | 'theo_vs_sage' | 'mes_vs_sage';
  comment: string;
}

function normKey(value: string | null | undefined): string {
  const cleaned = String(value || '')
    .toLowerCase()
    .replace(/poutry/g, 'poultry')
    .replace(/carcase/g, 'carcass')
    .replace(/mollases/g, 'molasses')
    .replace(/course/g, 'coarse')
    .replace(/corn\s*gluten/g, 'congluten')
    .replace(/maize\s*meal/g, 'mealiemeal')
    .replace(/[^a-z0-9]/g, '');
  if (cleaned === 'mcp') return 'monocalciumphosphate';
  if (cleaned === 'yellowmaize') return 'maizeyellow';
  if (cleaned === 'whitemaize') return 'maizewhite';
  if (cleaned === 'coarsesalt') return 'saltcoarse';
  if (cleaned === 'finesalt') return 'saltfine';
  if (cleaned === 'fullfat' || cleaned === 'fullfatsoya') return 'fullfatsoyameal';
  if (cleaned === 'lowfat' || cleaned === 'lowfatsoya') return 'lowfatsoyameal';
  if (cleaned === 'solventsoyameal') return 'solventsoya';
  return cleaned;
}

function safeDateStr(value: string | null | undefined): string {
  if (!value) return '';
  return String(value).slice(0, 10);
}

function fmtKg(n: number | null | undefined, decimals = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (Math.abs(n) < 0.0005) return '0';
  return n.toLocaleString('en-GB', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtMt(kg: number): string {
  return (kg / 1000).toLocaleString('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function relObj<T>(v: T | T[] | null | undefined): T | null {
  if (!v) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

export default function StockMovementDRSPage() {
  const [tab, setTab] = useState<TabKey>('summary');
  const [matrixMode, setMatrixMode] = useState<MatrixMode>('received');
  const [startDate, setStartDate] = useState(() => format(startOfMonth(new Date()), 'yyyy-MM-dd'));
  const [endDate, setEndDate] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  const [selectedMaterial, setSelectedMaterial] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [hideZeros, setHideZeros] = useState(true);
  const [bulksOnly, setBulksOnly] = useState(false);

  const [materials, setMaterials] = useState<RawMaterialRecord[]>([]);
  const [receivedLines, setReceivedLines] = useState<ReceivedLine[]>([]);
  const [outgoingLines, setOutgoingLines] = useState<OutgoingLine[]>([]);
  const [endSnapshots, setEndSnapshots] = useState<Map<string, { id: string; physical_stock: number | null; comment: string | null }>>(new Map());
  const [openingTakeInfo, setOpeningTakeInfo] = useState<{ takeNumber: string; dateLabel: string } | null>(null);
  const [openingTakeCounts, setOpeningTakeCounts] = useState<Map<string, number>>(new Map());
  const [stockTakeCounts, setStockTakeCounts] = useState<Map<string, { qty: number; dateLabel: string }>>(new Map());
  const [sageRmMap, setSageRmMap] = useState<Map<string, number>>(new Map());
  const [sagePdMap, setSagePdMap] = useState<Map<string, number>>(new Map());
  const [sageLastSyncedAt, setSageLastSyncedAt] = useState<string | null>(null);
  const [localPhysicalEdits, setLocalPhysicalEdits] = useState<Record<string, string>>({});
  const [localCommentEdits, setLocalCommentEdits] = useState<Record<string, string>>({});
  const [auditMaterialKey, setAuditMaterialKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const openingWindowStart = format(subDays(parseISO(startDate), 4), 'yyyy-MM-dd');
      const [matRes, grnRes, transferRes, snapRes, sageBalRes, openingTakeRes, latestTakeRes] = await Promise.all([
        supabase
          .from('raw_materials')
          .select('id, name, code, sage_code, unit, category, current_stock, cost_per_unit')
          .eq('is_active', true)
          .order('name'),
        supabase
          .from('goods_received_notes')
          .select(
            '*, suppliers(name), grn_items(id, raw_material_id, received_qty, ordered_qty, raw_materials(id, name, code, sage_code, unit))'
          )
          .gte('received_date', startDate)
          .lte('received_date', `${endDate}T23:59:59`)
          .neq('status', 'cancelled')
          .order('received_date', { ascending: false }),
        supabase
          .from('material_transfers')
          .select(
            '*, raw_materials(id, name, code, sage_code, unit), warehouses:from_warehouse_id(name)'
          )
          .gte('transfer_date', startDate)
          .lte('transfer_date', `${endDate}T23:59:59`)
          .neq('status', 'cancelled')
          .order('transfer_date', { ascending: false }),
        // Only read physical_stock/comment for the EXACT endDate — never inherit stale prior-day snapshots
        supabase
          .from('rm_daily_snapshots')
          .select('id, raw_material_name, physical_stock, comment, snapshot_date')
          .eq('snapshot_date', endDate),
        supabase
          .from('sage_stock_balances')
          .select('raw_material_id, warehouse_id, quantity, last_synced_at')
          .in('warehouse_id', [18, 19]),
        // Look for a Closing Stock Take on or within 4 days before startDate to anchor Opening Stock
        supabase
          .from('stock_takes')
          .select('id, take_number, started_at, closed_at, status')
          .in('status', ['CLOSED', 'FROZEN'])
          .gte('started_at', openingWindowStart)
          .lte('started_at', `${startDate}T23:59:59`)
          .order('started_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        // Only pull end-of-period Stock Take physical counts taken after startDate up to endDate
        supabase
          .from('stock_takes')
          .select('id, started_at, status')
          .gte('started_at', startDate)
          .lte('started_at', `${endDate}T23:59:59`)
          .order('started_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

      const firstErr = matRes.error || grnRes.error || transferRes.error || sageBalRes.error;
      if (firstErr) {
        throw firstErr;
      }

      setMaterials((matRes.data as RawMaterialRecord[]) || []);

      // Exact endDate physical/comment snapshot only
      const endSnapMap = new Map<string, { id: string; physical_stock: number | null; comment: string | null }>();
      if (!snapRes.error && Array.isArray(snapRes.data)) {
        for (const row of snapRes.data as any[]) {
          const k = normKey(row.raw_material_name);
          if (!k) continue;
          endSnapMap.set(k, {
            id: row.id,
            physical_stock: row.physical_stock !== null && row.physical_stock !== undefined ? Number(row.physical_stock) : null,
            comment: row.comment ?? null,
          });
        }
      }
      setEndSnapshots(endSnapMap);

      // Live Sage RM (warehouse_id = 18) & PD (warehouse_id = 19) balances per raw_material_id
      const rmMap = new Map<string, number>();
      const pdMap = new Map<string, number>();
      let latestSageSync: string | null = null;
      if (Array.isArray(sageBalRes.data)) {
        for (const b of sageBalRes.data as any[]) {
          if (!b.raw_material_id) continue;
          const whId = Number(b.warehouse_id);
          const qty = Number(b.quantity || 0);
          if (whId === 18) rmMap.set(b.raw_material_id, (rmMap.get(b.raw_material_id) || 0) + qty);
          if (whId === 19) pdMap.set(b.raw_material_id, (pdMap.get(b.raw_material_id) || 0) + qty);
          if (b.last_synced_at && (!latestSageSync || String(b.last_synced_at) > latestSageSync)) {
            latestSageSync = String(b.last_synced_at);
          }
        }
      }
      setSageRmMap(rmMap);
      setSagePdMap(pdMap);
      setSageLastSyncedAt(latestSageSync);

      // Closing Stock Take anchor for Opening Stock (if a closed/frozen take exists at period start)
      const openStMap = new Map<string, number>();
      if (!openingTakeRes.error && openingTakeRes.data?.id) {
        const takeDateStr = openingTakeRes.data.closed_at || openingTakeRes.data.started_at;
        setOpeningTakeInfo({
          takeNumber: openingTakeRes.data.take_number || 'Stock Take',
          dateLabel: takeDateStr ? format(new Date(takeDateStr), 'dd MMM') : startDate,
        });
        const { data: openLines } = await supabase
          .from('stock_take_lines')
          .select('raw_material_id, counted_qty, recount_qty, system_qty')
          .eq('stock_take_id', openingTakeRes.data.id);
        for (const l of (openLines as any[]) || []) {
          const closingVal = l.recount_qty ?? l.counted_qty ?? l.system_qty;
          if (l.raw_material_id && closingVal !== null && closingVal !== undefined) {
            openStMap.set(l.raw_material_id, Number(closingVal));
          }
        }
      } else {
        setOpeningTakeInfo(null);
      }
      setOpeningTakeCounts(openStMap);

      // Stock Take physical counts from the selected period only (excluding the opening take itself)
      const stMap = new Map<string, { qty: number; dateLabel: string }>();
      if (
        !latestTakeRes.error &&
        latestTakeRes.data?.id &&
        latestTakeRes.data.id !== openingTakeRes.data?.id
      ) {
        const takeDate = latestTakeRes.data.started_at
          ? format(new Date(latestTakeRes.data.started_at), 'dd MMM')
          : 'Stock Take';
        const { data: stLines } = await supabase
          .from('stock_take_lines')
          .select('raw_material_id, counted_qty, recount_qty')
          .eq('stock_take_id', latestTakeRes.data.id);
        for (const l of (stLines as any[]) || []) {
          const count = l.recount_qty ?? l.counted_qty;
          if (l.raw_material_id && count !== null && count !== undefined) {
            stMap.set(l.raw_material_id, { qty: Number(count), dateLabel: takeDate });
          }
        }
      }
      setStockTakeCounts(stMap);

      // Build Stock Received (GRV) register lines
      const rec: ReceivedLine[] = [];
      for (const grn of (grnRes.data as any[]) || []) {
        const dStr = safeDateStr(grn.received_date);
        const weekNum = dStr ? getISOWeek(parseISO(dStr)) : 0;
        const supplierObj = relObj<{ name?: string }>(grn.suppliers);
        const supplierName = supplierObj?.name || grn.unregistered_supplier_name || '—';
        const items = Array.isArray(grn.grn_items) ? grn.grn_items : [];
        const wbMass =
          grn.wb_nett_mass !== null && grn.wb_nett_mass !== undefined && grn.wb_nett_mass !== ''
            ? Number(grn.wb_nett_mass)
            : grn.weigh_bridge_ticket_net_weight != null
            ? Number(grn.weigh_bridge_ticket_net_weight)
            : null;

        if (items.length === 0) continue;
        for (const item of items) {
          const rm = relObj<any>(item.raw_materials);
          const qtyKg = Number(item.received_qty || 0);
          const itemWb = items.length === 1 ? wbMass : item.ordered_qty != null ? Number(item.ordered_qty) : null;
          const varianceKg = itemWb !== null && Number.isFinite(itemWb) ? qtyKg - itemWb : null;
          rec.push({
            id: `${grn.id}-${item.id || rm?.id || rec.length}`,
            date: dStr,
            week: weekNum,
            materialId: item.raw_material_id || rm?.id || null,
            materialName: rm?.name || 'Unknown Material',
            materialCode: rm?.sage_code || rm?.code || '—',
            supplier: supplierName,
            truck: grn.wb_vehicle_reg || grn.weigh_bridge_ticket_vehicle_number || '—',
            wbQtyKg: itemWb,
            grvQtyKg: qtyKg,
            varianceKg,
            grvNumber: grn.grn_number || '—',
            wbtNumber: grn.weigh_bridge_ticket_no || '—',
            status: grn.status || 'received',
            comments: grn.notes || '',
          });
        }
      }
      setReceivedLines(rec);

      // Build Stock Going Out (IST / Transfers) register lines
      const out: OutgoingLine[] = [];
      for (const tr of (transferRes.data as any[]) || []) {
        const dStr = safeDateStr(tr.transfer_date || tr.created_at);
        const weekNum = dStr ? getISOWeek(parseISO(dStr)) : 0;
        const rm = relObj<any>(tr.raw_materials);
        const wh = relObj<any>(tr.warehouses);
        out.push({
          id: tr.id,
          date: dStr,
          week: weekNum,
          materialId: tr.raw_material_id || rm?.id || null,
          materialName: rm?.name || 'Unknown Material',
          materialCode: rm?.sage_code || rm?.code || '—',
          qtyKg: Number(tr.quantity || 0),
          istNumber: tr.transfer_number || '—',
          fromWarehouse: wh?.name || 'RM Warehouse',
          toLocation: tr.to_location || 'Production (PD)',
          purpose: tr.purpose || 'Issue to Production',
          status: tr.status || 'completed',
          comments: tr.notes || '',
        });
      }
      setOutgoingLines(out);
      setLastRefreshed(new Date());
    } catch (err: any) {
      setError(err?.message || 'Failed to load stock movement report');
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate]);

  useEffect(() => {
    void loadData(false);
    // Auto-refresh every 60s silently so live Sage balances & GRVs/ISTs never go stale
    const timer = window.setInterval(() => {
      void loadData(true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [loadData]);

  useRealtimeRefresh(
    'stock-movement-drs-live',
    ['goods_received_notes', 'grn_items', 'material_transfers', 'raw_materials', 'sage_stock_balances', 'stock_take_lines'],
    () => loadData(true)
  );

  // Quick date presets
  const applyPreset = (preset: 'this_month' | 'last_30' | 'last_7' | 'today') => {
    const today = new Date();
    if (preset === 'today') {
      const d = format(today, 'yyyy-MM-dd');
      setStartDate(d);
      setEndDate(d);
    } else if (preset === 'last_7') {
      setStartDate(format(subDays(today, 6), 'yyyy-MM-dd'));
      setEndDate(format(today, 'yyyy-MM-dd'));
    } else if (preset === 'last_30') {
      setStartDate(format(subDays(today, 29), 'yyyy-MM-dd'));
      setEndDate(format(today, 'yyyy-MM-dd'));
    } else {
      setStartDate(format(startOfMonth(today), 'yyyy-MM-dd'));
      setEndDate(format(today, 'yyyy-MM-dd'));
    }
  };

  // Build DRS Summary rows matching File 1 (TODAY) — 37 Bulk Raw Materials first, then Other Stocks
  const summaryRows = useMemo<DrsSummaryRow[]>(() => {
    const bulkIndex = new Map<string, number>();
    BULK_MATERIAL_ORDER.forEach((name, idx) => bulkIndex.set(normKey(name), idx));
    const byKey = new Map<string, DrsSummaryRow>();

    // Seed with active raw materials
    for (const m of materials) {
      const k = normKey(m.name);
      if (!k) continue;
      const mesStock = Number(m.current_stock || 0);
      const liveRm = sageRmMap.has(m.id) ? sageRmMap.get(m.id)! : mesStock;
      const livePd = sagePdMap.get(m.id) || 0;
      byKey.set(k, {
        key: k,
        materialId: m.id,
        name: m.name,
        code: m.sage_code || m.code || '—',
        isBulk: bulkIndex.has(k),
        snapshotId: null,
        openingKg: 0,
        openingSource: 'derived',
        receivedKg: 0,
        receivedCount: 0,
        totalAvailableKg: 0,
        outgoingKg: 0,
        outgoingCount: 0,
        theoClosingKg: 0,
        physicalStockKg: null,
        physicalSource: null,
        mesStockKg: mesStock,
        systemStockKg: liveRm,
        pdStockKg: livePd,
        varianceKg: 0,
        varianceBasis: 'mes_vs_sage',
        comment: '',
      });
    }

    // Aggregate receipts
    for (const r of receivedLines) {
      const k = normKey(r.materialName);
      let row = byKey.get(k);
      if (!row) {
        row = {
          key: k,
          materialId: r.materialId,
          name: r.materialName,
          code: r.materialCode,
          isBulk: bulkIndex.has(k),
          snapshotId: null,
          openingKg: 0,
          openingSource: 'derived',
          receivedKg: 0,
          receivedCount: 0,
          totalAvailableKg: 0,
          outgoingKg: 0,
          outgoingCount: 0,
          theoClosingKg: 0,
          physicalStockKg: null,
          physicalSource: null,
          mesStockKg: 0,
          systemStockKg: 0,
          pdStockKg: 0,
          varianceKg: 0,
          varianceBasis: 'mes_vs_sage',
          comment: '',
        };
        byKey.set(k, row);
      }
      row.receivedKg += r.grvQtyKg;
      row.receivedCount += 1;
    }

    // Aggregate outgoing transfers
    for (const o of outgoingLines) {
      const k = normKey(o.materialName);
      let row = byKey.get(k);
      if (!row) {
        row = {
          key: k,
          materialId: o.materialId,
          name: o.materialName,
          code: o.materialCode,
          isBulk: bulkIndex.has(k),
          snapshotId: null,
          openingKg: 0,
          openingSource: 'derived',
          receivedKg: 0,
          receivedCount: 0,
          totalAvailableKg: 0,
          outgoingKg: 0,
          outgoingCount: 0,
          theoClosingKg: 0,
          physicalStockKg: null,
          physicalSource: null,
          mesStockKg: 0,
          systemStockKg: 0,
          pdStockKg: 0,
          varianceKg: 0,
          varianceBasis: 'mes_vs_sage',
          comment: '',
        };
        byKey.set(k, row);
      }
      row.outgoingKg += o.qtyKg;
      row.outgoingCount += 1;
    }

    const result = Array.from(byKey.values()).map((row) => {
      const endSnap = endSnapshots.get(row.key);
      // Opening Stock: anchor to Closing Stock Take at period start if available; otherwise derive from live Sage RM
      let openingKg: number;
      let openingSource: 'stock_take' | 'derived';
      let openingLabel: string | undefined;
      if (row.materialId && openingTakeCounts.has(row.materialId)) {
        openingKg = openingTakeCounts.get(row.materialId)!;
        openingSource = 'stock_take';
        openingLabel = openingTakeInfo ? openingTakeInfo.takeNumber : 'Stock Take';
      } else {
        openingKg = Math.max(0, row.systemStockKg - row.receivedKg + row.outgoingKg);
        openingSource = 'derived';
      }
      const totalAvailableKg = openingKg + row.receivedKg;
      const theoClosingKg = totalAvailableKg - row.outgoingKg;

      // Physical stock precedence: inline edit -> exact endDate snapshot -> Stock Take within selected period
      let physicalStockKg: number | null = null;
      let physicalSource: 'snapshot' | 'stock_take' | 'manual' | null = null;
      const manualRaw = localPhysicalEdits[row.key];
      if (manualRaw !== undefined) {
        const parsed = parseFloat(manualRaw);
        physicalStockKg = Number.isFinite(parsed) ? parsed : null;
        physicalSource = 'manual';
      } else if (endSnap && endSnap.physical_stock !== null) {
        physicalStockKg = endSnap.physical_stock;
        physicalSource = 'snapshot';
      } else if (row.materialId && stockTakeCounts.has(row.materialId)) {
        physicalStockKg = stockTakeCounts.get(row.materialId)!.qty;
        physicalSource = 'stock_take';
      }

      const varianceBasis: 'physical_vs_sage' | 'theo_vs_sage' | 'mes_vs_sage' =
        physicalStockKg !== null
          ? 'physical_vs_sage'
          : openingSource === 'stock_take'
          ? 'theo_vs_sage'
          : 'mes_vs_sage';
      const varianceKg =
        physicalStockKg !== null
          ? physicalStockKg - row.systemStockKg
          : openingSource === 'stock_take'
          ? theoClosingKg - row.systemStockKg
          : row.mesStockKg - row.systemStockKg;

      const comment =
        localCommentEdits[row.key] !== undefined
          ? localCommentEdits[row.key]
          : endSnap?.comment || '';

      return {
        ...row,
        snapshotId: endSnap?.id || null,
        openingKg,
        openingSource,
        openingLabel,
        totalAvailableKg,
        theoClosingKg,
        physicalStockKg,
        physicalSource,
        varianceKg,
        varianceBasis,
        comment,
      };
    });

    result.sort((a, b) => {
      const ia = bulkIndex.has(a.key) ? bulkIndex.get(a.key)! : 9999;
      const ib = bulkIndex.has(b.key) ? bulkIndex.get(b.key)! : 9999;
      if (ia !== ib) return ia - ib;
      return a.name.localeCompare(b.name);
    });

    return result;
  }, [
    materials,
    receivedLines,
    outgoingLines,
    endSnapshots,
    openingTakeCounts,
    openingTakeInfo,
    stockTakeCounts,
    sageRmMap,
    sagePdMap,
    localPhysicalEdits,
    localCommentEdits,
  ]);

  const savePhysicalStock = async (row: DrsSummaryRow, rawVal: string) => {
    const trimmed = rawVal.trim();
    const numeric = trimmed === '' ? null : Number(trimmed);
    if (trimmed !== '' && !Number.isFinite(numeric)) return;
    if (row.snapshotId) {
      await supabase
        .from('rm_daily_snapshots')
        .update({ physical_stock: numeric })
        .eq('id', row.snapshotId);
    } else {
      await supabase.from('rm_daily_snapshots').upsert(
        {
          snapshot_date: endDate,
          raw_material_name: row.name,
          opening_stock: row.openingKg,
          mtd_receipts: row.receivedKg,
          total_available: row.totalAvailableKg,
          issues_to_production: row.outgoingKg,
          theo_closing_stock: row.theoClosingKg,
          physical_stock: numeric,
          system_stock: row.systemStockKg,
          stock_variance: numeric !== null ? numeric - row.systemStockKg : row.mesStockKg - row.systemStockKg,
          comment: row.comment || null,
        },
        { onConflict: 'snapshot_date,raw_material_name' }
      );
    }
  };

  const saveRowComment = async (row: DrsSummaryRow, value: string) => {
    if (row.snapshotId) {
      await supabase.from('rm_daily_snapshots').update({ comment: value }).eq('id', row.snapshotId);
    } else if (value.trim() !== '') {
      await supabase.from('rm_daily_snapshots').upsert(
        {
          snapshot_date: endDate,
          raw_material_name: row.name,
          opening_stock: row.openingKg,
          mtd_receipts: row.receivedKg,
          total_available: row.totalAvailableKg,
          issues_to_production: row.outgoingKg,
          theo_closing_stock: row.theoClosingKg,
          physical_stock: row.physicalStockKg,
          system_stock: row.systemStockKg,
          stock_variance: row.varianceKg,
          comment: value,
        },
        { onConflict: 'snapshot_date,raw_material_name' }
      );
    }
  };

  // Distinct material filter list
  const materialFilterOptions = useMemo(() => {
    const list = summaryRows
      .filter((r) => r.receivedKg > 0 || r.outgoingKg > 0 || r.systemStockKg > 0)
      .map((r) => ({ key: r.key, name: r.name, code: r.code }));
    return list;
  }, [summaryRows]);

  const query = search.trim().toLowerCase();

  const visibleSummaryRows = useMemo(() => {
    return summaryRows.filter((r) => {
      if (bulksOnly && !r.isBulk) return false;
      if (selectedMaterial !== 'ALL' && r.key !== selectedMaterial) return false;
      if (
        hideZeros &&
        !r.isBulk &&
        r.receivedKg === 0 &&
        r.outgoingKg === 0 &&
        r.systemStockKg === 0 &&
        r.openingKg === 0
      ) {
        return false;
      }
      if (query && !`${r.name} ${r.code}`.toLowerCase().includes(query)) return false;
      return true;
    });
  }, [summaryRows, bulksOnly, selectedMaterial, hideZeros, query]);

  const visibleReceivedLines = useMemo(() => {
    return receivedLines.filter((r) => {
      if (selectedMaterial !== 'ALL' && normKey(r.materialName) !== selectedMaterial) return false;
      if (
        query &&
        !`${r.materialName} ${r.materialCode} ${r.supplier} ${r.truck} ${r.grvNumber} ${r.wbtNumber} ${r.comments}`
          .toLowerCase()
          .includes(query)
      ) {
        return false;
      }
      return true;
    });
  }, [receivedLines, selectedMaterial, query]);

  const visibleOutgoingLines = useMemo(() => {
    return outgoingLines.filter((o) => {
      if (selectedMaterial !== 'ALL' && normKey(o.materialName) !== selectedMaterial) return false;
      if (
        query &&
        !`${o.materialName} ${o.materialCode} ${o.istNumber} ${o.toLocation} ${o.purpose} ${o.comments}`
          .toLowerCase()
          .includes(query)
      ) {
        return false;
      }
      return true;
    });
  }, [outgoingLines, selectedMaterial, query]);

  // KPI totals
  const kpis = useMemo(() => {
    const totalReceivedKg = visibleReceivedLines.reduce((s, r) => s + r.grvQtyKg, 0);
    const totalOutgoingKg = visibleOutgoingLines.reduce((s, o) => s + o.qtyKg, 0);
    const netKg = totalReceivedKg - totalOutgoingKg;
    const activeMaterials = visibleSummaryRows.filter((r) => r.receivedKg > 0 || r.outgoingKg > 0).length;
    const varianceAlerts = visibleSummaryRows.filter((r) => Math.abs(r.varianceKg) > 10).length;
    return {
      totalReceivedKg,
      totalOutgoingKg,
      netKg,
      receivedCount: visibleReceivedLines.length,
      outgoingCount: visibleOutgoingLines.length,
      activeMaterials,
      varianceAlerts,
    };
  }, [visibleReceivedLines, visibleOutgoingLines, visibleSummaryRows]);

  // Daily trend chart data (MT received vs MT going out per day)
  const dailyTrendData = useMemo(() => {
    const byDay = new Map<string, { day: string; label: string; receivedMt: number; outgoingMt: number }>();
    try {
      const interval = eachDayOfInterval({
        start: parseISO(startDate),
        end: parseISO(endDate),
      });
      for (const d of interval) {
        const key = format(d, 'yyyy-MM-dd');
        byDay.set(key, {
          day: key,
          label: format(d, 'dd MMM'),
          receivedMt: 0,
          outgoingMt: 0,
        });
      }
    } catch {
      // ignore invalid date range
    }

    for (const r of visibleReceivedLines) {
      if (!r.date) continue;
      const entry = byDay.get(r.date) || {
        day: r.date,
        label: r.date.slice(5),
        receivedMt: 0,
        outgoingMt: 0,
      };
      entry.receivedMt = Math.round((entry.receivedMt + r.grvQtyKg / 1000) * 100) / 100;
      byDay.set(r.date, entry);
    }

    for (const o of visibleOutgoingLines) {
      if (!o.date) continue;
      const entry = byDay.get(o.date) || {
        day: o.date,
        label: o.date.slice(5),
        receivedMt: 0,
        outgoingMt: 0,
      };
      entry.outgoingMt = Math.round((entry.outgoingMt + o.qtyKg / 1000) * 100) / 100;
      byDay.set(o.date, entry);
    }

    return Array.from(byDay.values()).sort((a, b) => a.day.localeCompare(b.day));
  }, [startDate, endDate, visibleReceivedLines, visibleOutgoingLines]);

  // Matrix days (based on startDate's month or selected range up to 31 days)
  const matrixDays = useMemo(() => {
    try {
      const s = parseISO(startDate);
      const e = parseISO(endDate);
      const diff = Math.round((e.getTime() - s.getTime()) / 86400000);
      if (diff >= 0 && diff <= 31) {
        return eachDayOfInterval({ start: s, end: e });
      }
      return eachDayOfInterval({ start: startOfMonth(e), end: endOfMonth(e) });
    } catch {
      const now = new Date();
      return eachDayOfInterval({ start: startOfMonth(now), end: endOfMonth(now) });
    }
  }, [startDate, endDate]);

  const matrixLookup = useMemo(() => {
    const recMap = new Map<string, Map<string, number>>();
    for (const r of receivedLines) {
      const k = normKey(r.materialName);
      if (!recMap.has(k)) recMap.set(k, new Map());
      const m = recMap.get(k)!;
      m.set(r.date, (m.get(r.date) || 0) + r.grvQtyKg);
    }
    const outMap = new Map<string, Map<string, number>>();
    for (const o of outgoingLines) {
      const k = normKey(o.materialName);
      if (!outMap.has(k)) outMap.set(k, new Map());
      const m = outMap.get(k)!;
      m.set(o.date, (m.get(o.date) || 0) + o.qtyKg);
    }
    return { received: recMap, outgoing: outMap };
  }, [receivedLines, outgoingLines]);

  // Multi-sheet Excel export matching all 3 workbooks
  const exportWorkbook = () => {
    const wb = XLSX.utils.book_new();

    // Sheet 1: DRS Summary
    const summarySheetRows = visibleSummaryRows.map((r) => ({
      'Raw Material': r.name,
      Code: r.code,
      'Opening Stock (kg)': Math.round(r.openingKg * 100) / 100,
      'Stock Receipts (kg)': Math.round(r.receivedKg * 100) / 100,
      'Total (kg)': Math.round(r.totalAvailableKg * 100) / 100,
      'Issues to Production (kg)': Math.round(r.outgoingKg * 100) / 100,
      'Theo. Closing Stock (kg)': Math.round(r.theoClosingKg * 100) / 100,
      'Physical Stock (kg)': r.physicalStockKg !== null ? Math.round(r.physicalStockKg * 100) / 100 : '',
      'System Stock RM (kg)': Math.round(r.systemStockKg * 100) / 100,
      'PD Floor WIP (kg)': Math.round(r.pdStockKg * 100) / 100,
      'Stock Variance (kg)': Math.round(r.varianceKg * 100) / 100,
      Comment: r.comment,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summarySheetRows), 'DRS Summary');

    // Sheet 2: Stock Received (GRV Register)
    const recSheetRows = visibleReceivedLines.map((r) => ({
      Week: r.week,
      Date: r.date,
      Supplier: r.supplier,
      Truck: r.truck,
      'Supplier / WBT Qty (kg)': r.wbQtyKg ?? '',
      'GRV Qty HYP (kg)': r.grvQtyKg,
      'WBT Variance (kg)': r.varianceKg ?? '',
      Product: r.materialName,
      Code: r.materialCode,
      'GRV Number': r.grvNumber,
      WBT: r.wbtNumber,
      Status: r.status,
      Comments: r.comments,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(recSheetRows), 'Stock Received (GRV)');

    // Sheet 3: Stock Going Out (IST Register)
    const outSheetRows = visibleOutgoingLines.map((o) => ({
      Week: o.week,
      Date: o.date,
      'Qty Out HYP (kg)': o.qtyKg,
      Product: o.materialName,
      Code: o.materialCode,
      'IST Number': o.istNumber,
      From: o.fromWarehouse,
      Destination: o.toLocation,
      Purpose: o.purpose,
      Status: o.status,
      Comments: o.comments,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(outSheetRows), 'Stock Going Out (IST)');

    // Sheet 4 & 5: Daily Matrices
    const buildMatrixSheet = (mode: MatrixMode) => {
      const source = matrixLookup[mode];
      return visibleSummaryRows.map((row) => {
        const dayMap = source.get(row.key);
        const obj: Record<string, string | number> = { 'Raw Material': row.name };
        let total = 0;
        for (const d of matrixDays) {
          const dKey = format(d, 'yyyy-MM-dd');
          const val = dayMap?.get(dKey) || 0;
          obj[format(d, 'dd/MM')] = val > 0 ? Math.round(val * 100) / 100 : '';
          total += val;
        }
        obj['Total (kg)'] = Math.round(total * 100) / 100;
        return obj;
      });
    };
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(buildMatrixSheet('received')), 'Daily Receipts Matrix');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(buildMatrixSheet('outgoing')), 'Daily Issues Matrix');

    XLSX.writeFile(wb, `Hyperfeeds-Stock-Received-Outgoing-DRS_${startDate}_to_${endDate}.xlsx`);
  };

  const drillIntoMaterial = (materialKey: string, targetTab: TabKey) => {
    setSelectedMaterial(materialKey);
    setTab(targetTab);
  };

  return (
    <div className="space-y-5 p-1 sm:p-4 lg:p-6 max-w-[1600px] mx-auto">
      {/* Dark Navy Executive DRS Header */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] p-5 sm:p-6 text-white shadow-xl">
        <div className="pointer-events-none absolute -right-20 -top-20 h-60 w-60 rounded-full bg-teal-500/10 blur-3xl" />
        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-teal-400/30 bg-teal-500/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-teal-200">
              <FileSpreadsheet className="h-3.5 w-3.5" />
              DRS · Stock Movement Control
            </div>
            <h1 className="mt-2.5 text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
              Stock Received &amp; Going Out Dashboard
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-300">
              Live DRS summary replacing the manual Bulk RM Stock, GRV Receipts, and IST Issues Excel workbooks — with full truck/GRV/IST traceability.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs">
              <CalendarDays className="h-3.5 w-3.5 text-teal-300" />
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="bg-transparent text-white outline-none [color-scheme:dark]"
              />
              <span className="text-slate-400">to</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="bg-transparent text-white outline-none [color-scheme:dark]"
              />
            </div>

            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-teal-400 disabled:opacity-60 transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            <button
              type="button"
              onClick={exportWorkbook}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20 disabled:opacity-60 transition-colors"
            >
              <Download className="h-3.5 w-3.5 text-amber-300" />
              Export Excel (.xlsx)
            </button>
          </div>
        </div>

        {/* Quick Period Presets + Last Refresh */}
        <div className="relative mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3 text-xs text-slate-300">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-400 mr-1">Quick range:</span>
            {[
              { id: 'today' as const, label: 'Today' },
              { id: 'last_7' as const, label: 'Last 7 Days' },
              { id: 'this_month' as const, label: 'Month-to-Date' },
              { id: 'last_30' as const, label: 'Last 30 Days' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p.id)}
                className="rounded-md border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-white/15 transition-colors"
              >
                {p.label}
              </button>
            ))}
          </div>
          {(() => {
            const syncAgeMin = sageLastSyncedAt
              ? Math.round((Date.now() - new Date(sageLastSyncedAt).getTime()) / 60000)
              : null;
            const isStale = syncAgeMin !== null && syncAgeMin > 15;
            return (
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] font-semibold ${
                  isStale ? 'text-amber-300' : 'text-teal-200'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${isStale ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'}`} />
                {sageLastSyncedAt
                  ? isStale
                    ? `Sage Sync Delayed (${syncAgeMin}m ago · ${format(new Date(sageLastSyncedAt), 'dd MMM HH:mm')})`
                    : `Live Sage RM (WH 18) & PD (WH 19) · synced ${format(new Date(sageLastSyncedAt), 'HH:mm:ss')}`
                  : lastRefreshed
                  ? `Refreshed at ${format(lastRefreshed, 'HH:mm:ss')}`
                  : 'Loading live records...'}
              </span>
            );
          })()}
        </div>
      </section>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* KPI Strip */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-emerald-200/80 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Stock Received (IN)</span>
            <span className="rounded-lg bg-emerald-50 p-2 text-emerald-600">
              <ArrowDownToLine className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">
            {fmtMt(kpis.totalReceivedKg)} <span className="text-sm font-semibold text-slate-500">MT</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
            {fmtKg(kpis.totalReceivedKg, 0)} kg across <strong>{kpis.receivedCount}</strong> GRV line{kpis.receivedCount === 1 ? '' : 's'}
          </p>
        </div>

        <div className="rounded-xl border border-amber-200/80 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700">Stock Going Out (OUT)</span>
            <span className="rounded-lg bg-amber-50 p-2 text-amber-600">
              <ArrowUpFromLine className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">
            {fmtMt(kpis.totalOutgoingKg)} <span className="text-sm font-semibold text-slate-500">MT</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
            {fmtKg(kpis.totalOutgoingKg, 0)} kg across <strong>{kpis.outgoingCount}</strong> IST transfer{kpis.outgoingCount === 1 ? '' : 's'}
          </p>
        </div>

        <div className="rounded-xl border border-sky-200/80 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-sky-700">Net Stock Movement</span>
            <span className="rounded-lg bg-sky-50 p-2 text-sky-600">
              <Scale className="h-4 w-4" />
            </span>
          </div>
          <p
            className={`mt-2 text-2xl font-extrabold tabular-nums ${
              kpis.netKg >= 0 ? 'text-emerald-700' : 'text-rose-700'
            }`}
          >
            {kpis.netKg >= 0 ? '+' : ''}
            {fmtMt(kpis.netKg)} <span className="text-sm font-semibold text-slate-500">MT</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
            {kpis.netKg >= 0 ? '+' : ''}
            {fmtKg(kpis.netKg, 0)} kg ({kpis.activeMaterials} active material{kpis.activeMaterials === 1 ? '' : 's'})
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">Reconciliation Alerts</span>
            <span className={`rounded-lg p-2 ${kpis.varianceAlerts > 0 ? 'bg-rose-50 text-rose-600' : 'bg-teal-50 text-teal-600'}`}>
              <AlertTriangle className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">
            {kpis.varianceAlerts}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Material{kpis.varianceAlerts === 1 ? '' : 's'} with &gt;10 kg variance vs Sage
          </p>
        </div>
      </section>

      {/* Navigation Tabs + Global Material & Search Filters */}
      <section className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'summary' as const, label: 'DRS Summary', icon: BarChart3, badge: visibleSummaryRows.length },
            { id: 'received' as const, label: 'Stock Received (GRV)', icon: ArrowDownToLine, badge: visibleReceivedLines.length },
            { id: 'outgoing' as const, label: 'Stock Going Out (IST)', icon: ArrowUpFromLine, badge: visibleOutgoingLines.length },
            { id: 'matrix' as const, label: 'Daily In/Out Matrix', icon: Layers },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold transition-colors ${
                  active
                    ? 'bg-[#0c1f2e] text-white shadow-2xs'
                    : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${active ? 'text-teal-300' : 'text-slate-500'}`} />
                {item.label}
                {item.badge !== undefined && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                      active ? 'bg-teal-500/25 text-teal-200' : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
            <Filter className="h-3.5 w-3.5 text-slate-400" />
            <select
              value={selectedMaterial}
              onChange={(e) => setSelectedMaterial(e.target.value)}
              className="bg-transparent text-xs font-semibold text-slate-700 outline-none max-w-[200px]"
            >
              <option value="ALL">All Raw Materials</option>
              {materialFilterOptions.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.name} ({m.code})
                </option>
              ))}
            </select>
          </div>

          <div className="relative min-w-[200px] flex-1 sm:flex-initial">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search material, GRV, IST, truck..."
              className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs outline-none focus:border-teal-600 focus:bg-white"
            />
          </div>

          {tab === 'summary' && (
            <>
              <button
                type="button"
                onClick={() => setBulksOnly((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  bulksOnly
                    ? 'border-teal-700 bg-teal-700 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
                title="Show only the 37 Bulk Raw Materials or include other stocks below them"
              >
                {bulksOnly ? 'Bulks Only (37)' : 'Bulks + Others'}
              </button>
              <button
                type="button"
                onClick={() => setHideZeros((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  hideZeros
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {hideZeros ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {hideZeros ? 'Active only' : 'All items'}
              </button>
            </>
          )}
        </div>
      </section>

      {/* TAB 1: DRS SUMMARY + DAILY IN VS OUT CHART */}
      {tab === 'summary' && (
        <div className="space-y-5">
          {/* Daily In vs Out Bar Chart */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-2xs">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">Daily Tonnage: Received (IN) vs Going Out (OUT)</h2>
                <p className="text-xs text-slate-500">
                  Metric tonnes (MT) received via GRV vs issued/transferred via IST from {startDate} to {endDate}
                </p>
              </div>
              {selectedMaterial !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setSelectedMaterial('ALL')}
                  className="rounded-md bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-700 hover:bg-teal-100"
                >
                  Clear material filter
                </button>
              )}
            </div>
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dailyTrendData} margin={{ top: 6, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit="t" />
                  <Tooltip
                    formatter={(val: any) => [`${Number(val).toFixed(2)} MT`, '']}
                    contentStyle={{ borderRadius: 10, borderColor: '#cbd5e1', fontSize: 12 }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="receivedMt" name="Received (GRV)" fill="#10b981" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="outgoingMt" name="Going Out (IST)" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Bulk RM DRS Summary Table (Matches File 1 TODAY Sheet) */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">Bulk Raw Materials — DRS Stock Position</h2>
                <p className="text-xs text-slate-500">
                  37 Bulk Raw Materials listed first in official order, followed by other stocks.{' '}
                  {openingTakeInfo ? (
                    <span className="font-semibold text-teal-700">
                      Opening anchored to Closing Stock Take {openingTakeInfo.takeNumber} ({openingTakeInfo.dateLabel}).
                    </span>
                  ) : (
                    <span>Click any material name to open its full reconciliation breakdown.</span>
                  )}
                </p>
              </div>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600">
                {visibleSummaryRows.length} material{visibleSummaryRows.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[12px]">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-left text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-2.5 py-2.5">Raw Material</th>
                    <th className="px-2 py-2.5 text-right">Opening</th>
                    <th className="px-2 py-2.5 text-right text-emerald-700">Receipts</th>
                    <th className="px-2 py-2.5 text-right">Total</th>
                    <th className="px-2 py-2.5 text-right text-amber-700">Issues</th>
                    <th className="px-2 py-2.5 text-right">Theo. Close</th>
                    <th className="px-2 py-2.5 text-right">Physical</th>
                    <th className="px-2 py-2.5 text-right text-teal-800">Sage (RM/PD)</th>
                    <th className="px-2 py-2.5 text-right">Variance</th>
                    <th className="px-2 py-2.5 w-[104px]">Comment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={10} className="py-14 text-center text-slate-400">
                        Loading live DRS stock movement...
                      </td>
                    </tr>
                  ) : visibleSummaryRows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-14 text-center text-slate-400">
                        No matching raw materials for this period.
                      </td>
                    </tr>
                  ) : (
                    visibleSummaryRows.map((row, idx) => {
                      const prevRow = idx > 0 ? visibleSummaryRows[idx - 1] : null;
                      const showOtherDivider = !row.isBulk && (!prevRow || prevRow.isBulk);
                      const hasVar = Math.abs(row.varianceKg) > 10;
                      const physDisplay =
                        localPhysicalEdits[row.key] !== undefined
                          ? localPhysicalEdits[row.key]
                          : row.physicalStockKg !== null
                          ? String(Math.round(row.physicalStockKg * 100) / 100)
                          : '';
                      return (
                        <Fragment key={row.key}>
                        {showOtherDivider && (
                          <tr className="bg-slate-100 border-y border-slate-300">
                            <td colSpan={10} className="px-3 py-1.5 text-[10px] font-extrabold uppercase tracking-wider text-slate-600">
                              Other Stocks (Premixes, Additives, Packaging &amp; Other Raw Materials)
                            </td>
                          </tr>
                        )}
                        <tr
                          className={`hover:bg-slate-50/80 transition-colors ${hasVar ? 'bg-rose-50/30' : ''}`}
                        >
                          <td className="px-2.5 py-2 max-w-[165px]">
                            <button
                              type="button"
                              onClick={() => setAuditMaterialKey(row.key)}
                              className="w-full text-left group"
                              title="Click to open full PlantControl & Sage reconciliation breakdown"
                            >
                              <p className="font-semibold text-slate-900 truncate group-hover:text-teal-700 group-hover:underline">
                                {row.name}
                              </p>
                              <span className="inline-flex items-center gap-1 font-mono text-[10px] text-slate-400 group-hover:text-teal-600">
                                {row.code}
                                <FileSearch className="h-2.5 w-2.5 opacity-70" />
                              </span>
                            </button>
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums text-slate-600 whitespace-nowrap">
                            {fmtKg(row.openingKg)}
                            {row.openingSource === 'stock_take' ? (
                              <span className="block text-[9px] font-semibold text-teal-600">
                                {row.openingLabel || 'Stock Take'}
                              </span>
                            ) : (
                              <span className="block text-[9px] text-slate-400">auto</span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">
                            {row.receivedKg > 0 ? (
                              <button
                                type="button"
                                onClick={() => drillIntoMaterial(row.key, 'received')}
                                className="inline-flex flex-col items-end font-bold text-emerald-700 hover:underline"
                                title="View GRV receipts for this material"
                              >
                                <span>+{fmtKg(row.receivedKg)}</span>
                                <span className="text-[9px] font-medium text-emerald-600/80">
                                  {row.receivedCount} GRV{row.receivedCount === 1 ? '' : 's'}
                                </span>
                              </button>
                            ) : (
                              <span className="text-slate-300">0</span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums text-slate-700 font-medium whitespace-nowrap">
                            {fmtKg(row.totalAvailableKg)}
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">
                            {row.outgoingKg > 0 ? (
                              <button
                                type="button"
                                onClick={() => drillIntoMaterial(row.key, 'outgoing')}
                                className="inline-flex flex-col items-end font-bold text-amber-700 hover:underline"
                                title="View IST outgoing transfers for this material"
                              >
                                <span>-{fmtKg(row.outgoingKg)}</span>
                                <span className="text-[9px] font-medium text-amber-600/80">
                                  {row.outgoingCount} IST{row.outgoingCount === 1 ? '' : 's'}
                                </span>
                              </button>
                            ) : (
                              <span className="text-slate-300">0</span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums font-semibold text-slate-800 whitespace-nowrap">
                            {fmtKg(row.theoClosingKg)}
                          </td>
                          <td className="px-2 py-2 text-right whitespace-nowrap">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={physDisplay}
                              onChange={(e) => {
                                const cleaned = e.target.value.replace(/[^0-9.-]/g, '');
                                setLocalPhysicalEdits((prev) => ({ ...prev, [row.key]: cleaned }));
                              }}
                              onBlur={(e) => void savePhysicalStock(row, e.target.value)}
                              placeholder="Count"
                              className="w-[82px] rounded border border-slate-200 bg-white px-1.5 py-1 text-right font-mono text-[11px] font-semibold text-slate-900 tabular-nums focus:border-teal-600 focus:outline-none"
                            />
                            {row.physicalSource === 'stock_take' && (
                              <span className="block text-[9px] text-teal-600">Stock Take</span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">
                            <span className="font-semibold text-slate-900">{fmtKg(row.systemStockKg)}</span>
                            {row.pdStockKg > 0.5 && (
                              <span
                                className="block text-[9px] font-semibold text-sky-700"
                                title="Live stock currently sitting unconsumed in Production (PD) warehouse in Sage"
                              >
                                +PD: {fmtKg(row.pdStockKg, 0)}
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums whitespace-nowrap">
                            {Math.abs(row.varianceKg) < 0.5 ? (
                              <span className="text-[11px] font-semibold text-emerald-600">0</span>
                            ) : (
                              <span
                                className={`inline-block rounded px-1.5 py-0.5 text-[11px] font-bold ${
                                  Math.abs(row.varianceKg) > 10
                                    ? 'bg-rose-100 text-rose-700'
                                    : 'bg-amber-100 text-amber-700'
                                }`}
                                title={
                                  row.varianceBasis === 'physical_vs_sage'
                                    ? 'Physical Counted minus Live Sage RM (WH 18)'
                                    : row.varianceBasis === 'theo_vs_sage'
                                    ? 'Theoretical Closing (Stock Take Opening + GRVs − ISTs) minus Live Sage RM (WH 18)'
                                    : 'PlantControl Stock minus Live Sage RM (WH 18)'
                                }
                              >
                                {row.varianceKg > 0 ? '+' : ''}
                                {fmtKg(row.varianceKg)}
                              </span>
                            )}
                            <span className="block text-[9px] text-slate-400">
                              {row.varianceBasis === 'physical_vs_sage'
                                ? 'Phys − Sage'
                                : row.varianceBasis === 'theo_vs_sage'
                                ? 'Theo − Sage'
                                : 'PC − Sage'}
                            </span>
                          </td>
                          <td className="px-2 py-2">
                            <input
                              type="text"
                              value={row.comment}
                              onChange={(e) =>
                                setLocalCommentEdits((prev) => ({ ...prev, [row.key]: e.target.value }))
                              }
                              onBlur={(e) => void saveRowComment(row, e.target.value)}
                              placeholder="Note..."
                              className="w-full min-w-[84px] rounded border border-slate-200 bg-white px-1.5 py-1 text-[11px] text-slate-700 focus:border-teal-600 focus:outline-none"
                            />
                          </td>
                        </tr>
                        </Fragment>
                      );
                    })
                  )}
                </tbody>
                {visibleSummaryRows.length > 0 && (
                  <tfoot>
                    <tr className="border-t-2 border-slate-300 bg-slate-100 font-extrabold text-slate-900">
                      <td className="px-2.5 py-2.5">TOTAL ({visibleSummaryRows.length})</td>
                      <td className="px-2 py-2.5 text-right tabular-nums">
                        {fmtKg(visibleSummaryRows.reduce((s, r) => s + r.openingKg, 0))}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums text-emerald-700">
                        +{fmtKg(visibleSummaryRows.reduce((s, r) => s + r.receivedKg, 0))}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums">
                        {fmtKg(visibleSummaryRows.reduce((s, r) => s + r.totalAvailableKg, 0))}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums text-amber-700">
                        -{fmtKg(visibleSummaryRows.reduce((s, r) => s + r.outgoingKg, 0))}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums">
                        {fmtKg(visibleSummaryRows.reduce((s, r) => s + r.theoClosingKg, 0))}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums">
                        {fmtKg(visibleSummaryRows.reduce((s, r) => s + (r.physicalStockKg ?? 0), 0))}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums">
                        {fmtKg(visibleSummaryRows.reduce((s, r) => s + r.systemStockKg, 0))}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums">
                        {fmtKg(visibleSummaryRows.reduce((s, r) => s + r.varianceKg, 0))}
                      </td>
                      <td className="px-2 py-2.5" />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: STOCK RECEIVED REGISTER (GRV — Replaces File 3) */}
      {tab === 'received' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
            <div className="flex items-center gap-2">
              <Truck className="h-4 w-4 text-emerald-600" />
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">Stock Received Register (GRV &amp; Weighbridge)</h2>
                <p className="text-xs text-slate-500">
                  Matches the per-material Raw Material Receipts workbook: Date, Supplier, Truck, WBT Mass, Tonnes HYP (GRV), GRV #, WBT #, Comments.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5 tabular-nums">
              Total Received: {fmtKg(kpis.totalReceivedKg)} kg ({fmtMt(kpis.totalReceivedKg)} MT)
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="px-3 py-3">Date</th>
                  <th className="px-2 py-3 text-center">Wk</th>
                  <th className="px-3 py-3">Product / Material</th>
                  <th className="px-3 py-3">Supplier</th>
                  <th className="px-3 py-3">Truck</th>
                  <th className="px-3 py-3 text-right">WBT / Sup. Qty</th>
                  <th className="px-3 py-3 text-right text-emerald-700">GRV Qty (kg)</th>
                  <th className="px-3 py-3 text-right">Variance</th>
                  <th className="px-3 py-3">GRV #</th>
                  <th className="px-3 py-3">WBT #</th>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-3 py-3">Comments</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={12} className="py-14 text-center text-slate-400">
                      Loading GRV receipts...
                    </td>
                  </tr>
                ) : visibleReceivedLines.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="py-14 text-center text-slate-400">
                      No GRV receipts recorded for this selection.
                    </td>
                  </tr>
                ) : (
                  visibleReceivedLines.map((line) => (
                    <tr key={line.id} className="hover:bg-emerald-50/30 transition-colors">
                      <td className="px-3 py-2.5 whitespace-nowrap font-mono text-xs text-slate-700">{line.date}</td>
                      <td className="px-2 py-2.5 text-center font-mono text-xs text-slate-500">W{line.week}</td>
                      <td className="px-3 py-2.5">
                        <p className="font-semibold text-slate-900">{line.materialName}</p>
                        <p className="font-mono text-[11px] text-slate-400">{line.materialCode}</p>
                      </td>
                      <td className="px-3 py-2.5 text-slate-700">{line.supplier}</td>
                      <td className="px-3 py-2.5 font-mono text-xs text-slate-700 whitespace-nowrap">{line.truck}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-500">
                        {line.wbQtyKg !== null ? fmtKg(line.wbQtyKg) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-bold text-emerald-700">
                        {fmtKg(line.grvQtyKg)}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-xs">
                        {line.varianceKg === null ? (
                          <span className="text-slate-300">—</span>
                        ) : Math.abs(line.varianceKg) < 1 ? (
                          <span className="text-emerald-600">0</span>
                        ) : (
                          <span className="font-semibold text-amber-700">
                            {line.varianceKg > 0 ? '+' : ''}
                            {fmtKg(line.varianceKg)}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">
                        {line.grvNumber}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {line.wbtNumber}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <StatusBadge status={line.status} />
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-500 max-w-[220px] truncate" title={line.comments}>
                        {line.comments || '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 3: STOCK GOING OUT REGISTER (IST — Replaces File 2) */}
      {tab === 'outgoing' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
            <div className="flex items-center gap-2">
              <Package className="h-4 w-4 text-amber-600" />
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">Stock Going Out Register (IST Issues &amp; Transfers)</h2>
                <p className="text-xs text-slate-500">
                  Matches the per-material Raw Material Issues workbook: Date, Week, Tonnes HYP (kg), Product, IST Number, Destination &amp; Comments.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 tabular-nums">
              Total Going Out: {fmtKg(kpis.totalOutgoingKg)} kg ({fmtMt(kpis.totalOutgoingKg)} MT)
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="px-3 py-3">Date</th>
                  <th className="px-2 py-3 text-center">Wk</th>
                  <th className="px-3 py-3">Product / Material</th>
                  <th className="px-3 py-3 text-right text-amber-700">Qty Out (kg)</th>
                  <th className="px-3 py-3">IST / Transfer #</th>
                  <th className="px-3 py-3">From → Destination</th>
                  <th className="px-3 py-3">Purpose</th>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-3 py-3">Comments</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={9} className="py-14 text-center text-slate-400">
                      Loading outgoing transfers...
                    </td>
                  </tr>
                ) : visibleOutgoingLines.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-14 text-center text-slate-400">
                      No outgoing IST issues/transfers recorded for this selection.
                    </td>
                  </tr>
                ) : (
                  visibleOutgoingLines.map((line) => (
                    <tr key={line.id} className="hover:bg-amber-50/30 transition-colors">
                      <td className="px-3 py-2.5 whitespace-nowrap font-mono text-xs text-slate-700">{line.date}</td>
                      <td className="px-2 py-2.5 text-center font-mono text-xs text-slate-500">W{line.week}</td>
                      <td className="px-3 py-2.5">
                        <p className="font-semibold text-slate-900">{line.materialName}</p>
                        <p className="font-mono text-[11px] text-slate-400">{line.materialCode}</p>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-bold text-amber-700">
                        {fmtKg(line.qtyKg)}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">
                        {line.istNumber}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-700 whitespace-nowrap">
                        {line.fromWarehouse} → <strong>{line.toLocation}</strong>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-600">{line.purpose}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <StatusBadge status={line.status} />
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-500 max-w-[220px] truncate" title={line.comments}>
                        {line.comments || '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 4: LIVE DAILY MATRIX (Replaces File 1 Raw mat Received & Raw mat Issues&transfers) */}
      {tab === 'matrix' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">
                Daily {matrixMode === 'received' ? 'Receipts (IN)' : 'Issues & Transfers (OUT)'} Matrix
              </h2>
              <p className="text-xs text-slate-500">
                Auto-built day-by-day grid directly from live PlantControl {matrixMode === 'received' ? 'GRVs' : 'IST transfers'} (kg).
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => setMatrixMode('received')}
                className={`rounded-md px-3 py-1.5 text-xs font-bold transition-colors ${
                  matrixMode === 'received'
                    ? 'bg-emerald-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Raw Mat Received
              </button>
              <button
                type="button"
                onClick={() => setMatrixMode('outgoing')}
                className={`rounded-md px-3 py-1.5 text-xs font-bold transition-colors ${
                  matrixMode === 'outgoing'
                    ? 'bg-amber-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Raw Mat Issues &amp; Transfers
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="sticky left-0 z-10 min-w-[175px] border-r border-slate-200 bg-slate-50 px-3 py-2.5 text-left font-bold uppercase tracking-wider">
                    Raw Material
                  </th>
                  {matrixDays.map((d) => (
                    <th key={d.toISOString()} className="min-w-[56px] px-1.5 py-2.5 text-right font-mono font-bold">
                      {getDate(d)}
                    </th>
                  ))}
                  <th className="min-w-[84px] border-l border-slate-200 bg-slate-100 px-3 py-2.5 text-right font-bold uppercase">
                    Total (kg)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleSummaryRows.map((row) => {
                  const dayMap = matrixLookup[matrixMode].get(row.key);
                  let rowSum = 0;
                  return (
                    <tr key={row.key} className="hover:bg-slate-50">
                      <td className="sticky left-0 z-10 border-r border-slate-200 bg-white px-3 py-2 font-semibold text-slate-900 whitespace-nowrap">
                        {row.name}
                      </td>
                      {matrixDays.map((d) => {
                        const dKey = format(d, 'yyyy-MM-dd');
                        const val = dayMap?.get(dKey) || 0;
                        rowSum += val;
                        return (
                          <td
                            key={dKey}
                            className={`px-1.5 py-2 text-right tabular-nums ${
                              val > 0
                                ? matrixMode === 'received'
                                  ? 'bg-emerald-50/70 font-bold text-emerald-800'
                                  : 'bg-amber-50/70 font-bold text-amber-800'
                                : 'text-slate-300'
                            }`}
                          >
                            {val > 0 ? fmtKg(val, 0) : '·'}
                          </td>
                        );
                      })}
                      <td
                        className={`border-l border-slate-200 bg-slate-50 px-3 py-2 text-right tabular-nums font-extrabold ${
                          rowSum > 0
                            ? matrixMode === 'received'
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                            : 'text-slate-400'
                        }`}
                      >
                        {rowSum > 0 ? fmtKg(rowSum, 0) : '0'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Material Reconciliation & Dispute Resolution Drawer */}
      <MaterialReconciliationDrawer
        material={auditMaterialKey ? summaryRows.find((r) => r.key === auditMaterialKey) || null : null}
        startDate={startDate}
        endDate={endDate}
        receivedLines={
          auditMaterialKey
            ? receivedLines.filter((r) => normKey(r.materialName) === auditMaterialKey)
            : []
        }
        outgoingLines={
          auditMaterialKey
            ? outgoingLines.filter((o) => normKey(o.materialName) === auditMaterialKey)
            : []
        }
        onClose={() => setAuditMaterialKey(null)}
      />
    </div>
  );
}
