import { useCallback, useEffect, useMemo, useState } from 'react';
import { eachDayOfInterval, format, parseISO, startOfMonth, subDays } from 'date-fns';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  BarChart3,
  Boxes,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Factory,
  Layers,
  MapPin,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Truck,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import * as XLSX from 'xlsx';
import { supabase } from '../lib/supabase';
import StatusBadge from '../components/ui/StatusBadge';
import { useRealtimeRefresh } from '../hooks/useRealtimeRefresh';

type ViewMode = 'date' | 'batch' | 'fleet' | 'controls';

interface ProdBatch {
  id: string;
  batch_number: string;
  status: string;
  planned_qty: number;
  actual_qty: number;
  actual_bags: number | null;
  unit_size: string | null;
  completed_at: string | null;
  planned_start: string | null;
  created_at: string;
  productName: string;
  productCode: string;
  lineName: string;
}

interface DispatchRow {
  id: string;
  dispatch_number: string;
  dispatch_date: string;
  dispatch_type: string;
  status: string;
  destination: string;
  vehicle: string;
  trailer: string;
  driver: string;
  isHired: boolean;
  transporterName: string;
  deliveryNotes: string;
  total_weight: number;
  items: Array<{
    batch_number: string | null;
    quantity: number;
    quantity_bags: number;
    productName: string;
    productCode: string;
  }>;
}

interface GrnReceipt {
  id: string;
  grnNumber: string;
  date: string;
  qtyKg: number;
  truck: string;
  supplier: string;
}

interface OpenBranchOrder {
  id: string;
  order_number: string;
  order_date: string;
  status: string;
  branchName: string;
  total_weight: number;
}

const PIE_COLORS = ['#0d9488', '#f59e0b', '#0284c7', '#6366f1', '#10b981', '#ec4899', '#8b5cf6', '#64748b'];

function safeDay(v?: string | null): string {
  if (!v) return '';
  return String(v).slice(0, 10);
}

function fmtMt(kg: number): string {
  return (kg / 1000).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtNum(n: number, decimals = 0): string {
  return n.toLocaleString('en-GB', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function relObj<T>(v: T | T[] | null | undefined): T | null {
  if (!v) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

function escHtml(v: string): string {
  return String(v || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export default function LogisticsStockMovementPage() {
  const [viewMode, setViewMode] = useState<ViewMode>('date');
  const [startDate, setStartDate] = useState(() => format(startOfMonth(new Date()), 'yyyy-MM-dd'));
  const [endDate, setEndDate] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  const [search, setSearch] = useState('');
  const [batches, setBatches] = useState<ProdBatch[]>([]);
  const [dispatches, setDispatches] = useState<DispatchRow[]>([]);
  const [inboundGrns, setInboundGrns] = useState<GrnReceipt[]>([]);
  const [openBranchOrders, setOpenBranchOrders] = useState<OpenBranchOrder[]>([]);
  const [drillDate, setDrillDate] = useState<string | null>(null);
  const [drillBatchNo, setDrillBatchNo] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [prodRes, dispRes, grnRes, boRes] = await Promise.all([
        supabase
          .from('production_orders')
          .select('id, batch_number, status, planned_qty, actual_qty, actual_bags, unit_size, completed_at, planned_start, created_at, formulations(name, code, sage_code), machines(name)')
          .neq('status', 'cancelled')
          .order('created_at', { ascending: false })
          .limit(600),
        supabase
          .from('dispatch_orders')
          .select('*, branches(name), dispatch_items(batch_number, quantity, quantity_bags, formulations(name, code, sage_code))')
          .gte('dispatch_date', startDate)
          .lte('dispatch_date', `${endDate}T23:59:59`)
          .neq('status', 'cancelled')
          .order('dispatch_date', { ascending: false }),
        supabase
          .from('goods_received_notes')
          .select('id, grn_number, received_date, wb_vehicle_reg, status, suppliers(name), grn_items(received_qty)')
          .gte('received_date', startDate)
          .lte('received_date', `${endDate}T23:59:59`)
          .neq('status', 'cancelled'),
        supabase
          .from('branch_orders')
          .select('id, order_number, order_date, created_at, status, total_weight, branches(name)')
          .in('status', ['pending', 'approved', 'submitted', 'processing'])
          .order('created_at', { ascending: false })
          .limit(50),
      ]);

      const prodList: ProdBatch[] = [];
      for (const p of (prodRes.data as any[]) || []) {
        const refDay = safeDay(p.completed_at || p.planned_start || p.created_at);
        if (!refDay || refDay < startDate || refDay > endDate) continue;
        const form = relObj<any>(p.formulations);
        const mach = relObj<any>(p.machines);
        prodList.push({
          id: p.id,
          batch_number: p.batch_number || '—',
          status: p.status || 'pending',
          planned_qty: Number(p.planned_qty || 0),
          actual_qty: Number(p.actual_qty || p.planned_qty || 0),
          actual_bags: p.actual_bags != null ? Number(p.actual_bags) : null,
          unit_size: p.unit_size || null,
          completed_at: p.completed_at || null,
          planned_start: p.planned_start || null,
          created_at: p.created_at,
          productName: form?.name || 'Unknown Product',
          productCode: form?.sage_code || form?.code || '—',
          lineName: mach?.name || 'Main Plant',
        });
      }
      setBatches(prodList);

      const dispList: DispatchRow[] = [];
      for (const d of (dispRes.data as any[]) || []) {
        const br = relObj<any>(d.branches);
        const rawItems = Array.isArray(d.dispatch_items) ? d.dispatch_items : [];
        const items = rawItems.map((it: any) => {
          const fm = relObj<any>(it.formulations);
          return {
            batch_number: it.batch_number ? String(it.batch_number).trim() : null,
            quantity: Number(it.quantity || 0),
            quantity_bags: Number(it.quantity_bags || 0),
            productName: fm?.name || 'Finished Feed',
            productCode: fm?.sage_code || fm?.code || '—',
          };
        });
        const itemsWeight = items.reduce((s: number, i: any) => s + i.quantity, 0);
        dispList.push({
          id: d.id,
          dispatch_number: d.dispatch_number || '—',
          dispatch_date: safeDay(d.dispatch_date),
          dispatch_type: d.dispatch_type || 'branch_transfer',
          status: d.status || 'pending',
          destination: br?.name || d.customer_name || 'Direct Customer',
          vehicle: d.vehicle_number ? String(d.vehicle_number).trim().toUpperCase() : 'UNASSIGNED',
          trailer: d.trailer_number ? String(d.trailer_number).trim().toUpperCase() : '',
          driver: d.driver_name || 'Unassigned',
          isHired: Boolean(d.is_hired_truck),
          transporterName: d.transporter_name || '',
          deliveryNotes: d.delivery_notes || '',
          total_weight: Number(d.total_weight || itemsWeight || 0),
          items,
        });
      }
      setDispatches(dispList);

      const grnList: GrnReceipt[] = [];
      for (const g of (grnRes.data as any[]) || []) {
        const gItems = Array.isArray(g.grn_items) ? g.grn_items : [];
        const sup = relObj<any>(g.suppliers);
        const qtyKg = gItems.reduce((s: number, it: any) => s + Number(it.received_qty || 0), 0);
        grnList.push({
          id: g.id,
          grnNumber: g.grn_number || '—',
          date: safeDay(g.received_date),
          qtyKg,
          truck: g.wb_vehicle_reg || '—',
          supplier: sup?.name || '—',
        });
      }
      setInboundGrns(grnList);

      const boList: OpenBranchOrder[] = [];
      if (!boRes.error && Array.isArray(boRes.data)) {
        for (const bo of boRes.data as any[]) {
          const br = relObj<any>(bo.branches);
          boList.push({
            id: bo.id,
            order_number: bo.order_number || '—',
            order_date: safeDay(bo.order_date || bo.created_at),
            status: bo.status || 'pending',
            branchName: br?.name || 'Branch',
            total_weight: Number(bo.total_weight || 0),
          });
        }
      }
      setOpenBranchOrders(boList);
      setLastRefreshed(new Date());
    } finally {
      if (!silent) setLoading(false);
    }
  }, [startDate, endDate]);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  useRealtimeRefresh(
    'logistics-stock-movement-live',
    ['production_orders', 'dispatch_orders', 'dispatch_items', 'goods_received_notes', 'branch_orders'],
    () => loadData(true)
  );

  const applyPreset = (preset: 'today' | 'last_7' | 'this_month' | 'last_30') => {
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

  const q = search.trim().toLowerCase();

  // Filtered dispatches
  const filteredDispatches = useMemo(() => {
    if (!q) return dispatches;
    return dispatches.filter((d) =>
      `${d.dispatch_number} ${d.destination} ${d.vehicle} ${d.driver} ${d.transporterName} ${d.items
        .map((i) => `${i.batch_number || ''} ${i.productName}`)
        .join(' ')}`
        .toLowerCase()
        .includes(q)
    );
  }, [dispatches, q]);

  // 1. BY DATE aggregation
  const dateRows = useMemo(() => {
    const map = new Map<
      string,
      {
        date: string;
        label: string;
        inboundKg: number;
        inboundTrucks: number;
        producedKg: number;
        batchCount: number;
        dispatchedKg: number;
        dispatchCount: number;
      }
    >();

    try {
      for (const d of eachDayOfInterval({ start: parseISO(startDate), end: parseISO(endDate) })) {
        const k = format(d, 'yyyy-MM-dd');
        map.set(k, {
          date: k,
          label: format(d, 'dd MMM'),
          inboundKg: 0,
          inboundTrucks: 0,
          producedKg: 0,
          batchCount: 0,
          dispatchedKg: 0,
          dispatchCount: 0,
        });
      }
    } catch {
      /* ignore invalid range */
    }

    for (const g of inboundGrns) {
      if (!g.date) continue;
      const row = map.get(g.date);
      if (row) {
        row.inboundKg += g.qtyKg;
        row.inboundTrucks += 1;
      }
    }

    for (const b of batches) {
      if (q && !`${b.batch_number} ${b.productName} ${b.productCode} ${b.lineName}`.toLowerCase().includes(q)) continue;
      const dKey = safeDay(b.completed_at || b.planned_start || b.created_at);
      const row = map.get(dKey);
      if (row) {
        row.producedKg += b.actual_qty;
        row.batchCount += 1;
      }
    }

    for (const d of filteredDispatches) {
      const row = map.get(d.dispatch_date);
      if (row) {
        row.dispatchedKg += d.total_weight;
        row.dispatchCount += 1;
      }
    }

    return Array.from(map.values()).map((r) => ({
      ...r,
      inboundMt: Math.round((r.inboundKg / 1000) * 100) / 100,
      producedMt: Math.round((r.producedKg / 1000) * 100) / 100,
      dispatchedMt: Math.round((r.dispatchedKg / 1000) * 100) / 100,
      netFgKg: r.producedKg - r.dispatchedKg,
    }));
  }, [startDate, endDate, inboundGrns, batches, filteredDispatches, q]);

  // 2. BY BATCH aggregation
  const batchRows = useMemo(() => {
    const dispatchByBatch = new Map<
      string,
      { kg: number; bags: number; dnotes: Set<string>; destinations: Set<string>; dispatches: DispatchRow[] }
    >();
    for (const d of dispatches) {
      for (const it of d.items) {
        const bn = (it.batch_number || '').trim().toUpperCase();
        if (!bn) continue;
        const entry = dispatchByBatch.get(bn) || {
          kg: 0,
          bags: 0,
          dnotes: new Set<string>(),
          destinations: new Set<string>(),
          dispatches: [],
        };
        entry.kg += it.quantity;
        entry.bags += it.quantity_bags;
        entry.dnotes.add(d.dispatch_number);
        entry.destinations.add(d.destination);
        if (!entry.dispatches.some((x) => x.id === d.id)) entry.dispatches.push(d);
        dispatchByBatch.set(bn, entry);
      }
    }

    return batches
      .filter((b) => !q || `${b.batch_number} ${b.productName} ${b.productCode} ${b.lineName}`.toLowerCase().includes(q))
      .map((b) => {
        const key = b.batch_number.trim().toUpperCase();
        const disp = dispatchByBatch.get(key);
        const dispatchedKg = disp?.kg || 0;
        const remainingKg = Math.max(0, b.actual_qty - dispatchedKg);
        const dateStr = safeDay(b.completed_at || b.planned_start || b.created_at);
        return {
          ...b,
          date: dateStr,
          producedMt: Math.round((b.actual_qty / 1000) * 100) / 100,
          dispatchedKg,
          dispatchedMt: Math.round((dispatchedKg / 1000) * 100) / 100,
          remainingKg,
          remainingMt: Math.round((remainingKg / 1000) * 100) / 100,
          dnotes: disp ? Array.from(disp.dnotes) : [],
          destinations: disp ? Array.from(disp.destinations) : [],
          linkedDispatches: disp?.dispatches || [],
        };
      });
  }, [batches, dispatches, q]);

  // 3. BY TRUCK / DRIVER & MULTI-BRANCH CONSOLIDATED TRIPS
  const truckStats = useMemo(() => {
    const map = new Map<
      string,
      { vehicle: string; driver: string; isHired: boolean; transporter: string; kg: number; trips: number; destinations: Set<string> }
    >();
    for (const d of filteredDispatches) {
      const key = d.vehicle;
      const cur = map.get(key) || {
        vehicle: d.vehicle,
        driver: d.driver,
        isHired: d.isHired,
        transporter: d.transporterName,
        kg: 0,
        trips: 0,
        destinations: new Set<string>(),
      };
      cur.kg += d.total_weight;
      cur.trips += 1;
      cur.destinations.add(d.destination);
      map.set(key, cur);
    }
    return Array.from(map.values())
      .map((t) => ({
        ...t,
        mt: Math.round((t.kg / 1000) * 100) / 100,
        destList: Array.from(t.destinations),
      }))
      .sort((a, b) => b.kg - a.kg);
  }, [filteredDispatches]);

  const multiBranchTrips = useMemo(() => {
    const map = new Map<string, { date: string; vehicle: string; driver: string; isHired: boolean; orders: DispatchRow[]; totalKg: number }>();
    for (const d of filteredDispatches) {
      if (d.vehicle === 'UNASSIGNED') continue;
      const key = `${d.dispatch_date}::${d.vehicle}`;
      const cur = map.get(key) || {
        date: d.dispatch_date,
        vehicle: d.vehicle,
        driver: d.driver,
        isHired: d.isHired,
        orders: [],
        totalKg: 0,
      };
      cur.orders.push(d);
      cur.totalKg += d.total_weight;
      map.set(key, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.date.localeCompare(a.date) || b.totalKg - a.totalKg);
  }, [filteredDispatches]);

  // 4. Status Pipeline Breakdown (Pending vs In-Transit vs Delivered)
  const statusPipeline = useMemo(() => {
    const buckets = [
      { key: 'pending', label: 'Pending Loading', kg: 0, count: 0, color: '#f59e0b' },
      { key: 'in_transit', label: 'In Transit (GIT)', kg: 0, count: 0, color: '#0284c7' },
      { key: 'delivered', label: 'Delivered', kg: 0, count: 0, color: '#10b981' },
    ];
    for (const d of filteredDispatches) {
      const st = d.status.toLowerCase();
      const target =
        st === 'delivered' || st === 'completed'
          ? buckets[2]
          : st === 'in_transit' || st === 'dispatched'
          ? buckets[1]
          : buckets[0];
      target.kg += d.total_weight;
      target.count += 1;
    }
    return buckets.map((b) => ({ ...b, mt: Math.round((b.kg / 1000) * 100) / 100 }));
  }, [filteredDispatches]);

  const destinationBreakdown = useMemo(() => {
    const byDest = new Map<string, { name: string; kg: number; trips: number }>();
    for (const d of filteredDispatches) {
      const cur = byDest.get(d.destination) || { name: d.destination, kg: 0, trips: 0 };
      cur.kg += d.total_weight;
      cur.trips += 1;
      byDest.set(d.destination, cur);
    }
    return Array.from(byDest.values())
      .map((r) => ({ ...r, mt: Math.round((r.kg / 1000) * 100) / 100 }))
      .sort((a, b) => b.kg - a.kg)
      .slice(0, 8);
  }, [filteredDispatches]);

  const varianceDispatches = useMemo(
    () =>
      filteredDispatches.filter((d) =>
        /short|damage|burst|torn|missing|variance|reject/i.test(d.deliveryNotes || '')
      ),
    [filteredDispatches]
  );

  const kpis = useMemo(() => {
    const totalInboundKg = dateRows.reduce((s, r) => s + r.inboundKg, 0);
    const totalProducedKg = dateRows.reduce((s, r) => s + r.producedKg, 0);
    const totalDispatchedKg = dateRows.reduce((s, r) => s + r.dispatchedKg, 0);
    const totalTrips = dateRows.reduce((s, r) => s + r.dispatchCount, 0);
    const totalBatches = dateRows.reduce((s, r) => s + r.batchCount, 0);
    const totalInboundTrucks = dateRows.reduce((s, r) => s + r.inboundTrucks, 0);
    const hiredCount = filteredDispatches.filter((d) => d.isHired).length;
    return {
      totalInboundKg,
      totalProducedKg,
      totalDispatchedKg,
      totalTrips,
      totalBatches,
      totalInboundTrucks,
      hiredCount,
      netFgKg: totalProducedKg - totalDispatchedKg,
    };
  }, [dateRows, filteredDispatches]);

  const printGateExitPass = (d: DispatchRow) => {
    const itemsHtml =
      d.items.length === 0
        ? `<tr><td colspan="4" style="text-align:center;color:#64748b;">Summary load — ${fmtNum(d.total_weight)} kg</td></tr>`
        : d.items
            .map(
              (it) => `
          <tr>
            <td style="font-family:monospace;">${escHtml(it.productCode)}</td>
            <td>${escHtml(it.productName)}</td>
            <td style="font-family:monospace;">${escHtml(it.batch_number || '—')}</td>
            <td style="text-align:right;font-weight:700;">${fmtNum(it.quantity_bags)} bags (${fmtNum(it.quantity)} kg)</td>
          </tr>`
            )
            .join('');

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Gate Security Exit Pass — ${escHtml(d.dispatch_number)}</title>
  <style>
    @page { size: A5 landscape; margin: 10mm; }
    body { font-family: Arial, sans-serif; color: #0f172a; margin: 0; font-size: 11px; }
    .hdr { display:flex; justify-content:space-between; border-bottom:2px solid #0a1829; padding-bottom:6px; margin-bottom:10px; }
    .grid { display:grid; grid-template-columns:1fr 1fr; gap:6px 14px; margin-bottom:10px; background:#f8fafc; border:1px solid #cbd5e1; padding:8px; border-radius:6px; }
    table { width:100%; border-collapse:collapse; font-size:10.5px; }
    th, td { border:1px solid #cbd5e1; padding:5px 6px; text-align:left; }
    th { background:#e2e8f0; font-size:9.5px; text-transform:uppercase; }
    .sigs { display:grid; grid-template-columns:repeat(3, 1fr); gap:14px; margin-top:20px; }
    .sig { border-top:1px solid #334155; padding-top:4px; font-size:10px; }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <div style="font-size:15px;font-weight:800;color:#0a1829;">HYPERFEEDS — GATE SECURITY EXIT PASS</div>
      <div style="font-size:10px;color:#475569;">Derbyshire Plant · Loading Bay &amp; Security Clearance</div>
    </div>
    <div style="text-align:right;font-family:monospace;font-weight:800;font-size:13px;">
      ${escHtml(d.dispatch_number)}<br/><span style="font-size:10px;font-weight:600;color:#475569;">${escHtml(d.dispatch_date)}</span>
    </div>
  </div>
  <div class="grid">
    <div><strong>Destination:</strong> ${escHtml(d.destination)}</div>
    <div><strong>Vehicle / Trailer:</strong> ${escHtml(d.vehicle)}${d.trailer ? ` / ${escHtml(d.trailer)}` : ''}</div>
    <div><strong>Driver:</strong> ${escHtml(d.driver)}</div>
    <div><strong>Fleet Type:</strong> ${d.isHired ? `Hired (${escHtml(d.transporterName || 'Third-Party')})` : 'Hyperfeeds Own Fleet'}</div>
    <div><strong>Total Load Weight:</strong> ${fmtNum(d.total_weight)} kg (${fmtMt(d.total_weight)} MT)</div>
    <div><strong>Exit Time / Odometer:</strong> ________________________</div>
  </div>
  <table>
    <thead><tr><th>Code</th><th>Product</th><th>Batch #</th><th style="text-align:right;">Quantity</th></tr></thead>
    <tbody>${itemsHtml}</tbody>
  </table>
  <div class="sigs">
    <div class="sig"><strong>Loading Bay Supervisor</strong><br/>Sign / Time</div>
    <div class="sig"><strong>Driver Acknowledgment</strong><br/>Sign / ID</div>
    <div class="sig"><strong>Gate Security Clearance</strong><br/>Sign / Seal # / Time</div>
  </div>
</body>
</html>`;

    const existing = document.getElementById('gate-exit-pass-frame');
    if (existing) existing.remove();
    const iframe = document.createElement('iframe');
    iframe.id = 'gate-exit-pass-frame';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow?.document;
    if (!doc || !iframe.contentWindow) return;
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    }, 200);
  };

  const exportExcel = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        dateRows.map((r) => ({
          Date: r.date,
          'Inbound Trucks': r.inboundTrucks,
          'Inbound RM (MT)': r.inboundMt,
          'Batches Produced': r.batchCount,
          'Produced FG (MT)': r.producedMt,
          'Dispatches Out': r.dispatchCount,
          'Dispatched FG (MT)': r.dispatchedMt,
          'Net FG Movement (MT)': Math.round((r.netFgKg / 1000) * 100) / 100,
        }))
      ),
      '1. Movement by Date'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        batchRows.map((b) => ({
          Date: b.date,
          'Batch #': b.batch_number,
          Code: b.productCode,
          Product: b.productName,
          Line: b.lineName,
          'Produced (kg)': b.actual_qty,
          'Dispatched (kg)': b.dispatchedKg,
          'Remaining (kg)': b.remainingKg,
          'Linked D-Notes': b.dnotes.join(', '),
          Destinations: b.destinations.join(', '),
          Status: b.status,
        }))
      ),
      '2. Movement by Batch'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        truckStats.map((t) => ({
          Vehicle: t.vehicle,
          Driver: t.driver,
          Fleet: t.isHired ? `Hired (${t.transporter || '3rd Party'})` : 'Own Fleet',
          Trips: t.trips,
          'Tonnage Moved (MT)': t.mt,
          Destinations: t.destList.join(', '),
        }))
      ),
      '3. Fleet & Trucks'
    );
    XLSX.writeFile(wb, `Logistics-Stock-Movement_${startDate}_to_${endDate}.xlsx`);
  };

  const selectedBatchDrill = drillBatchNo ? batchRows.find((b) => b.batch_number === drillBatchNo) || null : null;

  return (
    <div className="space-y-5 p-1 sm:p-4 lg:p-6 max-w-[1600px] mx-auto">
      {/* Executive Logistics Header */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] p-5 sm:p-6 text-white shadow-xl">
        <div className="pointer-events-none absolute -right-20 -top-20 h-60 w-60 rounded-full bg-amber-500/10 blur-3xl" />
        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/35 bg-amber-500/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-amber-200">
              <Truck className="h-3.5 w-3.5" />
              Logistics, Fleet &amp; Dispatch Control
            </div>
            <h1 className="mt-2 text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
              Stock Movement Analytics
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-300">
              Graphic visibility of stock movements by <strong>Date</strong>, <strong>Batch</strong>, <strong>Truck / Multi-Branch Loads</strong>, and <strong>Gate Exit &amp; Transit Controls</strong>.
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
              onClick={() => void loadData(false)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-teal-400 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            <button
              type="button"
              onClick={exportExcel}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20 disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5 text-amber-300" />
              Export Excel
            </button>
          </div>
        </div>

        <div className="relative mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3 text-xs text-slate-300">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-400 mr-1">Range:</span>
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
                className="rounded-md border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-white/15"
              >
                {p.label}
              </button>
            ))}
          </div>
          <span className="text-[11px] text-teal-200">
            {lastRefreshed ? `Live updated ${format(lastRefreshed, 'HH:mm:ss')}` : 'Syncing...'}
          </span>
        </div>
      </section>

      {/* KPI Strip */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-emerald-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Inbound RM Received</span>
            <ArrowDownToLine className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">
            {fmtMt(kpis.totalInboundKg)} <span className="text-sm font-semibold text-slate-500">MT</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">{kpis.totalInboundTrucks} inbound GRV deliveries</p>
        </div>

        <div className="rounded-xl border border-teal-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Batches Produced</span>
            <Factory className="h-4 w-4 text-teal-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">
            {fmtMt(kpis.totalProducedKg)} <span className="text-sm font-semibold text-slate-500">MT</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">{kpis.totalBatches} MFP production batches</p>
        </div>

        <div className="rounded-xl border border-amber-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700">Dispatched Out</span>
            <ArrowUpFromLine className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">
            {fmtMt(kpis.totalDispatchedKg)} <span className="text-sm font-semibold text-slate-500">MT</span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {kpis.totalTrips} D-Notes ({kpis.hiredCount} hired · {kpis.totalTrips - kpis.hiredCount} own fleet)
          </p>
        </div>

        <div className="rounded-xl border border-sky-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-sky-700">Open Branch Orders</span>
            <Boxes className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-2 text-2xl font-extrabold text-slate-900 tabular-nums">{openBranchOrders.length}</p>
          <p className="mt-0.5 text-xs text-slate-500">
            Awaiting truck allocation · Net FG {kpis.netFgKg >= 0 ? '+' : ''}
            {fmtMt(kpis.netFgKg)} MT
          </p>
        </div>
      </section>

      {/* 4-Tab View Switcher + Search */}
      <section className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs xl:flex-row xl:items-center xl:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'date' as const, label: '1. By Date', icon: CalendarDays },
            { id: 'batch' as const, label: '2. By Batch', icon: Layers },
            { id: 'fleet' as const, label: '3. Trucks & Multi-Drop Trips', icon: Truck },
            { id: 'controls' as const, label: '4. Gate Exit & Pipeline', icon: ShieldCheck },
          ].map((t) => {
            const Icon = t.icon;
            const active = viewMode === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setViewMode(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-extrabold transition-colors ${
                  active ? 'bg-[#0a1829] text-white shadow-xs' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${active ? 'text-amber-300' : 'text-slate-500'}`} />
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full xl:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter batch #, product, branch, truck..."
            className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs outline-none focus:border-teal-600 focus:bg-white"
          />
        </div>
      </section>

      {/* VIEW 1: BY DATE */}
      {viewMode === 'date' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            <section className="xl:col-span-8 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900">Daily Stock Movement Trend (MT)</h2>
                  <p className="text-xs text-slate-500">
                    Inbound Raw Materials vs Production Batches vs Outbound Dispatches ({startDate} to {endDate})
                  </p>
                </div>
                <BarChart3 className="h-4 w-4 text-teal-600" />
              </div>
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={dateRows} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="gradProd" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#0d9488" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="#0d9488" stopOpacity={0.02} />
                      </linearGradient>
                      <linearGradient id="gradDisp" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="#f59e0b" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit="t" />
                    <Tooltip
                      formatter={(val: any) => [`${Number(val).toFixed(2)} MT`, '']}
                      contentStyle={{ borderRadius: 10, borderColor: '#cbd5e1', fontSize: 12 }}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Area type="monotone" dataKey="inboundMt" name="Inbound RM (GRV)" stroke="#10b981" fill="none" strokeWidth={2} strokeDasharray="4 3" />
                    <Area type="monotone" dataKey="producedMt" name="Produced FG (Batches)" stroke="#0d9488" fill="url(#gradProd)" strokeWidth={2.5} />
                    <Area type="monotone" dataKey="dispatchedMt" name="Dispatched Out (D-Notes)" stroke="#f59e0b" fill="url(#gradDisp)" strokeWidth={2.5} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </section>

            <section className="xl:col-span-4 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
              <h2 className="text-sm font-extrabold text-slate-900">Dispatched Volume by Destination</h2>
              <p className="text-xs text-slate-500">Top branches &amp; direct customers (MT)</p>
              {destinationBreakdown.length === 0 ? (
                <div className="flex h-64 items-center justify-center text-xs text-slate-400">
                  No dispatches recorded in this date range.
                </div>
              ) : (
                <div className="mt-2 h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={destinationBreakdown}
                        dataKey="mt"
                        nameKey="name"
                        cx="50%"
                        cy="46%"
                        innerRadius={48}
                        outerRadius={78}
                        paddingAngle={2}
                      >
                        {destinationBreakdown.map((entry, idx) => (
                          <Cell key={entry.name} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(val: any) => [`${Number(val).toFixed(2)} MT`, 'Dispatched']} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </section>
          </div>

          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">Daily Movement Summary Table</h2>
                <p className="text-xs text-slate-500">Click any Date to drill down into every truck, batch, and D-Note that moved that day.</p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-right text-emerald-700">Inbound Trucks</th>
                    <th className="px-3 py-2.5 text-right text-emerald-700">Inbound RM (MT)</th>
                    <th className="px-3 py-2.5 text-right text-teal-700">Batches</th>
                    <th className="px-3 py-2.5 text-right text-teal-700">Produced FG (MT)</th>
                    <th className="px-3 py-2.5 text-right text-amber-700">D-Notes Out</th>
                    <th className="px-3 py-2.5 text-right text-amber-700">Dispatched (MT)</th>
                    <th className="px-4 py-2.5 text-right">Net FG (MT)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {dateRows.map((r) => (
                    <tr
                      key={r.date}
                      onClick={() => setDrillDate(r.date)}
                      className="cursor-pointer hover:bg-teal-50/40 transition-colors"
                    >
                      <td className="px-4 py-2 font-mono font-bold text-teal-800 underline decoration-dotted">{r.date}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-600">{r.inboundTrucks || '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-semibold text-emerald-700">
                        {r.inboundMt > 0 ? r.inboundMt.toFixed(2) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-600">{r.batchCount || '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-bold text-teal-700">
                        {r.producedMt > 0 ? r.producedMt.toFixed(2) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-600">{r.dispatchCount || '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums font-bold text-amber-700">
                        {r.dispatchedMt > 0 ? r.dispatchedMt.toFixed(2) : '—'}
                      </td>
                      <td className={`px-4 py-2 text-right tabular-nums font-bold ${r.netFgKg >= 0 ? 'text-slate-800' : 'text-rose-700'}`}>
                        {r.producedKg === 0 && r.dispatchedKg === 0 ? '—' : `${r.netFgKg >= 0 ? '+' : ''}${fmtMt(r.netFgKg)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* VIEW 2: BY BATCH */}
      {viewMode === 'batch' && (
        <div className="space-y-5">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-3">
              <h2 className="text-sm font-extrabold text-slate-900">Batch Movement: Produced vs Dispatched (Top 15 Batches)</h2>
              <p className="text-xs text-slate-500">Metric tonnes produced per MFP batch vs tonnage already dispatched on D-Notes</p>
            </div>
            {batchRows.length === 0 ? (
              <div className="flex h-56 items-center justify-center text-xs text-slate-400">
                No production batches recorded in this period.
              </div>
            ) : (
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={batchRows.slice(0, 15)} margin={{ top: 8, right: 16, left: 0, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="batch_number" tick={{ fontSize: 10, fill: '#475569' }} angle={-20} textAnchor="end" height={45} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit="t" />
                    <Tooltip
                      formatter={(val: any) => [`${Number(val).toFixed(2)} MT`, '']}
                      contentStyle={{ borderRadius: 10, borderColor: '#cbd5e1', fontSize: 12 }}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="producedMt" name="Produced (MT)" fill="#0d9488" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="dispatchedMt" name="Dispatched (MT)" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>

          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">Batch-by-Batch Stock Movement Register</h2>
                <p className="text-xs text-slate-500">Click any Batch # to see its exact D-Notes, vehicles, drivers, and destinations.</p>
              </div>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-600">
                {batchRows.length} batch{batchRows.length === 1 ? '' : 'es'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-left">Batch #</th>
                    <th className="px-3 py-2.5 text-left">Product</th>
                    <th className="px-3 py-2.5 text-left">Line</th>
                    <th className="px-3 py-2.5 text-right text-teal-700">Produced (kg)</th>
                    <th className="px-3 py-2.5 text-right text-amber-700">Dispatched (kg)</th>
                    <th className="px-3 py-2.5 text-right">Remaining (kg)</th>
                    <th className="px-3 py-2.5 text-left">D-Notes / Destinations</th>
                    <th className="px-3 py-2.5 text-left">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {batchRows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-slate-400">
                        No batches match your filter.
                      </td>
                    </tr>
                  ) : (
                    batchRows.map((b) => (
                      <tr
                        key={b.id}
                        onClick={() => setDrillBatchNo(b.batch_number)}
                        className="cursor-pointer hover:bg-teal-50/40 transition-colors"
                      >
                        <td className="px-3 py-2 font-mono whitespace-nowrap">{b.date}</td>
                        <td className="px-3 py-2 font-mono font-bold text-teal-800 underline decoration-dotted whitespace-nowrap">
                          {b.batch_number}
                        </td>
                        <td className="px-3 py-2">
                          <p className="font-semibold text-slate-900">{b.productName}</p>
                          <p className="font-mono text-[10px] text-slate-400">{b.productCode}</p>
                        </td>
                        <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{b.lineName}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-teal-700 tabular-nums">
                          {fmtNum(b.actual_qty)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-amber-700 tabular-nums">
                          {b.dispatchedKg > 0 ? fmtNum(b.dispatchedKg) : '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold text-slate-800 tabular-nums">
                          {fmtNum(b.remainingKg)}
                        </td>
                        <td className="px-3 py-2 text-[11px] text-slate-600 max-w-[220px]">
                          {b.dnotes.length > 0 ? (
                            <>
                              <span className="font-mono font-semibold text-slate-800">{b.dnotes.join(', ')}</span>
                              <span className="block text-[10px] text-slate-500 truncate">{b.destinations.join(', ')}</span>
                            </>
                          ) : (
                            <span className="text-slate-400">Ready on floor</span>
                          )}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <StatusBadge status={b.status} />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* VIEW 3: FLEET, TRUCKS & MULTI-BRANCH TRIPS */}
      {viewMode === 'fleet' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            {/* Tonnage Moved by Truck Bar Chart */}
            <section className="xl:col-span-7 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
              <h2 className="text-sm font-extrabold text-slate-900">Tonnage Moved by Truck / Vehicle (MT)</h2>
              <p className="text-xs text-slate-500">Top active vehicles across own fleet &amp; hired transporters</p>
              {truckStats.length === 0 ? (
                <div className="flex h-64 items-center justify-center text-xs text-slate-400">No truck dispatches in period.</div>
              ) : (
                <div className="mt-2 h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={truckStats.slice(0, 10)} layout="vertical" margin={{ top: 4, right: 20, left: 10, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis type="number" tick={{ fontSize: 11, fill: '#64748b' }} unit="t" />
                      <YAxis type="category" dataKey="vehicle" width={88} tick={{ fontSize: 10.5, fill: '#334155' }} />
                      <Tooltip formatter={(val: any) => [`${Number(val).toFixed(2)} MT`, 'Dispatched']} />
                      <Bar dataKey="mt" name="Dispatched (MT)" radius={[0, 4, 4, 0]}>
                        {truckStats.slice(0, 10).map((t) => (
                          <Cell key={t.vehicle} fill={t.isHired ? '#f59e0b' : '#0d9488'} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
              <div className="mt-2 flex items-center gap-4 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-xs bg-teal-600" /> Hyperfeeds Own Fleet</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-xs bg-amber-500" /> Hired Transporter</span>
              </div>
            </section>

            {/* Dispatch Status Funnel Chart */}
            <section className="xl:col-span-5 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
              <h2 className="text-sm font-extrabold text-slate-900">Dispatch Pipeline: Pending vs In-Transit vs Delivered</h2>
              <p className="text-xs text-slate-500">Live tonnage (MT) by delivery status</p>
              <div className="mt-2 h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={statusPipeline} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit="t" />
                    <Tooltip formatter={(val: any) => [`${Number(val).toFixed(2)} MT`, 'Volume']} />
                    <Bar dataKey="mt" radius={[6, 6, 0, 0]}>
                      {statusPipeline.map((s) => (
                        <Cell key={s.key} fill={s.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs">
                {statusPipeline.map((s) => (
                  <div key={s.key} className="rounded-lg bg-slate-50 p-2 border border-slate-200">
                    <p className="text-[10px] font-bold uppercase text-slate-500">{s.label}</p>
                    <p className="font-mono font-extrabold text-slate-900">{s.count} D-Notes</p>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Multi-Branch Consolidated Trip Table */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">Truck Load &amp; Multi-Branch Trip Consolidation</h2>
                <p className="text-xs text-slate-500">Automatically groups D-Notes loaded onto the same truck on the same day to show combined payload &amp; drops.</p>
              </div>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-600">
                {multiBranchTrips.length} truck trip{multiBranchTrips.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-left">Vehicle</th>
                    <th className="px-3 py-2.5 text-left">Driver</th>
                    <th className="px-3 py-2.5 text-left">Fleet</th>
                    <th className="px-3 py-2.5 text-center">Drops / D-Notes</th>
                    <th className="px-3 py-2.5 text-left">Branches / Customers</th>
                    <th className="px-3 py-2.5 text-right">Combined Load (MT)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {multiBranchTrips.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">No truck-assigned dispatches in this period.</td>
                    </tr>
                  ) : (
                    multiBranchTrips.map((trip) => (
                      <tr key={`${trip.date}-${trip.vehicle}`} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono">{trip.date}</td>
                        <td className="px-3 py-2 font-mono font-bold text-slate-900">{trip.vehicle}</td>
                        <td className="px-3 py-2 text-slate-700">{trip.driver}</td>
                        <td className="px-3 py-2">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${trip.isHired ? 'bg-amber-100 text-amber-800' : 'bg-teal-100 text-teal-800'}`}>
                            {trip.isHired ? 'Hired' : 'Own Fleet'}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-center">
                          <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${trip.orders.length > 1 ? 'bg-indigo-100 text-indigo-800' : 'bg-slate-100 text-slate-700'}`}>
                            {trip.orders.length} {trip.orders.length > 1 ? 'Multi-Drop' : 'Single'}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {trip.orders.map((o) => `${o.destination} (${o.dispatch_number})`).join(' · ')}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-extrabold text-slate-900 tabular-nums">
                          {fmtMt(trip.totalKg)} MT
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* VIEW 4: GATE EXIT PASSES, OPEN BRANCH ORDERS & TRANSIT VARIANCES */}
      {viewMode === 'controls' && (
        <div className="space-y-5">
          {/* Open Branch Orders Awaiting Truck Allocation */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-sky-600" />
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900">Open Branch Orders Awaiting Dispatch ({openBranchOrders.length})</h2>
                  <p className="text-xs text-slate-500">Pending/approved branch requisitions ready for route consolidation &amp; truck assignment</p>
                </div>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-2 text-left">Order #</th>
                    <th className="px-3 py-2 text-left">Date</th>
                    <th className="px-3 py-2 text-left">Branch</th>
                    <th className="px-3 py-2 text-right">Est. Weight (MT)</th>
                    <th className="px-4 py-2 text-left">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {openBranchOrders.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-400">All branch orders have been dispatched.</td>
                    </tr>
                  ) : (
                    openBranchOrders.map((bo) => (
                      <tr key={bo.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2 font-mono font-bold text-slate-900">{bo.order_number}</td>
                        <td className="px-3 py-2 font-mono">{bo.order_date}</td>
                        <td className="px-3 py-2 font-semibold text-slate-800">{bo.branchName}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold tabular-nums">{fmtMt(bo.total_weight)}</td>
                        <td className="px-4 py-2"><StatusBadge status={bo.status} /></td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Gate Security Exit Pass Register */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div className="flex items-center gap-2">
                <ClipboardCheck className="h-4 w-4 text-teal-600" />
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900">Loading Bay &amp; Gate Security Exit Passes</h2>
                  <p className="text-xs text-slate-500">Print an A5 Gate Exit Pass with Loading Bay, Driver, and Gate Security sign-off lines for any D-Note</p>
                </div>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th>
                    <th className="px-3 py-2.5 text-left">D-Note #</th>
                    <th className="px-3 py-2.5 text-left">Destination</th>
                    <th className="px-3 py-2.5 text-left">Truck / Driver</th>
                    <th className="px-3 py-2.5 text-right">Load (MT)</th>
                    <th className="px-3 py-2.5 text-left">Status</th>
                    <th className="px-3 py-2.5 text-right">Gate Pass</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredDispatches.slice(0, 30).map((d) => (
                    <tr key={d.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono">{d.dispatch_date}</td>
                      <td className="px-3 py-2 font-mono font-bold text-slate-900">{d.dispatch_number}</td>
                      <td className="px-3 py-2 font-semibold text-slate-800">{d.destination}</td>
                      <td className="px-3 py-2 text-slate-600">
                        <span className="font-mono font-semibold text-slate-800">{d.vehicle}</span> · {d.driver}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-bold tabular-nums">{fmtMt(d.total_weight)}</td>
                      <td className="px-3 py-2"><StatusBadge status={d.status} /></td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => printGateExitPass(d)}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#0a1829] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#132942]"
                        >
                          <Printer className="h-3 w-3 text-amber-400" /> Exit Pass
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Transit Variances & Short/Damaged Bag Alerts */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
            <div className="flex items-center gap-2">
              {varianceDispatches.length > 0 ? (
                <AlertTriangle className="h-4 w-4 text-rose-600" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              )}
              <h2 className="text-sm font-extrabold text-slate-900">
                Transit Variance &amp; Short/Damaged Bag Flags ({varianceDispatches.length})
              </h2>
            </div>
            {varianceDispatches.length === 0 ? (
              <p className="mt-1.5 text-xs text-slate-500">
                No short/damaged bag or transit variance notes flagged in this period.
              </p>
            ) : (
              <div className="mt-2 space-y-2">
                {varianceDispatches.map((d) => (
                  <div key={d.id} className="rounded-lg border border-rose-200 bg-rose-50/70 p-3 text-xs">
                    <div className="flex justify-between font-bold text-rose-900">
                      <span>{d.dispatch_number} · {d.destination} ({d.vehicle} / {d.driver})</span>
                      <span className="font-mono">{d.dispatch_date}</span>
                    </div>
                    <p className="mt-1 text-rose-800">{d.deliveryNotes}</p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* DATE DRILL-DOWN DRAWER */}
      {drillDate && (
        <div className="fixed inset-0 z-[80] flex justify-end bg-slate-950/60" onClick={() => setDrillDate(null)}>
          <div className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between bg-[#0a1829] px-5 py-4 text-white border-b-2 border-[#f39200]">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-teal-300">Daily Movement Drill-Down</p>
                <h3 className="text-lg font-extrabold">{drillDate}</h3>
              </div>
              <button type="button" onClick={() => setDrillDate(null)} className="rounded-lg bg-white/10 p-1.5 hover:bg-rose-500/80">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              <div>
                <h4 className="font-extrabold uppercase tracking-wider text-amber-700 mb-2">
                  Outbound Dispatches ({filteredDispatches.filter((d) => d.dispatch_date === drillDate).length})
                </h4>
                <div className="space-y-2">
                  {filteredDispatches
                    .filter((d) => d.dispatch_date === drillDate)
                    .map((d) => (
                      <div key={d.id} className="rounded-lg border border-slate-200 p-3 flex items-center justify-between gap-3">
                        <div>
                          <p className="font-mono font-bold text-slate-900">{d.dispatch_number} · {d.destination}</p>
                          <p className="text-slate-500">{d.vehicle} · {d.driver}</p>
                        </div>
                        <div className="text-right">
                          <p className="font-mono font-extrabold text-amber-700">{fmtMt(d.total_weight)} MT</p>
                          <button type="button" onClick={() => printGateExitPass(d)} className="text-[10px] font-bold text-teal-700 hover:underline">
                            Print Exit Pass
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
              <div>
                <h4 className="font-extrabold uppercase tracking-wider text-teal-700 mb-2">
                  Production Batches ({batches.filter((b) => safeDay(b.completed_at || b.planned_start || b.created_at) === drillDate).length})
                </h4>
                <div className="space-y-2">
                  {batches
                    .filter((b) => safeDay(b.completed_at || b.planned_start || b.created_at) === drillDate)
                    .map((b) => (
                      <div key={b.id} className="rounded-lg border border-slate-200 p-3 flex items-center justify-between">
                        <div>
                          <p className="font-mono font-bold text-slate-900">{b.batch_number} · {b.productName}</p>
                          <p className="text-slate-500">{b.lineName}</p>
                        </div>
                        <p className="font-mono font-extrabold text-teal-700">{fmtMt(b.actual_qty)} MT</p>
                      </div>
                    ))}
                </div>
              </div>
              <div>
                <h4 className="font-extrabold uppercase tracking-wider text-emerald-700 mb-2">
                  Inbound GRV Trucks ({inboundGrns.filter((g) => g.date === drillDate).length})
                </h4>
                <div className="space-y-2">
                  {inboundGrns
                    .filter((g) => g.date === drillDate)
                    .map((g) => (
                      <div key={g.id} className="rounded-lg border border-slate-200 p-3 flex items-center justify-between">
                        <div>
                          <p className="font-mono font-bold text-slate-900">{g.grnNumber} · {g.supplier}</p>
                          <p className="text-slate-500">Truck: {g.truck}</p>
                        </div>
                        <p className="font-mono font-extrabold text-emerald-700">+{fmtMt(g.qtyKg)} MT</p>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* BATCH DRILL-DOWN DRAWER */}
      {selectedBatchDrill && (
        <div className="fixed inset-0 z-[80] flex justify-end bg-slate-950/60" onClick={() => setDrillBatchNo(null)}>
          <div className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between bg-[#0a1829] px-5 py-4 text-white border-b-2 border-[#f39200]">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-amber-300">Batch Movement Traceability</p>
                <h3 className="text-lg font-extrabold">{selectedBatchDrill.batch_number} · {selectedBatchDrill.productName}</h3>
              </div>
              <button type="button" onClick={() => setDrillBatchNo(null)} className="rounded-lg bg-white/10 p-1.5 hover:bg-rose-500/80">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-lg border border-teal-200 bg-teal-50 p-3">
                  <p className="text-[10px] font-bold uppercase text-teal-700">Produced</p>
                  <p className="mt-1 font-mono text-base font-extrabold text-teal-900">{fmtNum(selectedBatchDrill.actual_qty)} kg</p>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                  <p className="text-[10px] font-bold uppercase text-amber-700">Dispatched</p>
                  <p className="mt-1 font-mono text-base font-extrabold text-amber-900">{fmtNum(selectedBatchDrill.dispatchedKg)} kg</p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <p className="text-[10px] font-bold uppercase text-slate-600">Remaining</p>
                  <p className="mt-1 font-mono text-base font-extrabold text-slate-900">{fmtNum(selectedBatchDrill.remainingKg)} kg</p>
                </div>
              </div>

              <h4 className="font-extrabold uppercase tracking-wider text-slate-700">
                Linked Dispatch D-Notes ({selectedBatchDrill.linkedDispatches.length})
              </h4>
              {selectedBatchDrill.linkedDispatches.length === 0 ? (
                <p className="text-slate-400">No D-Notes linked to this batch yet — stock is ready on the finished-goods floor.</p>
              ) : (
                <div className="space-y-2">
                  {selectedBatchDrill.linkedDispatches.map((d) => (
                    <div key={d.id} className="rounded-lg border border-slate-200 p-3 flex items-center justify-between">
                      <div>
                        <p className="font-mono font-bold text-slate-900">{d.dispatch_number} · {d.destination}</p>
                        <p className="text-slate-500">{d.dispatch_date} · {d.vehicle} · {d.driver}</p>
                      </div>
                      <button type="button" onClick={() => printGateExitPass(d)} className="rounded-lg bg-[#0a1829] px-2.5 py-1 text-[11px] font-bold text-white">
                        Exit Pass
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
