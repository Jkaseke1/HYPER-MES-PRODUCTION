import { useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Factory,
  FileSearch,
  Printer,
  Scale,
  Truck,
  X,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { supabase } from '../../lib/supabase';
import StatusBadge from '../ui/StatusBadge';

export interface BreakdownMaterialSummary {
  key: string;
  materialId: string | null;
  name: string;
  code: string;
  openingKg: number;
  receivedKg: number;
  receivedCount: number;
  totalAvailableKg: number;
  outgoingKg: number;
  outgoingCount: number;
  theoClosingKg: number;
  physicalStockKg: number | null;
  mesStockKg: number;
  systemStockKg: number; // Live Sage RM (WH 18)
  pdStockKg: number; // Live Sage PD (WH 19)
  varianceKg: number;
  varianceBasis: 'physical_vs_sage' | 'theo_vs_sage' | 'mes_vs_sage';
  comment: string;
}

export interface BreakdownReceivedLine {
  id: string;
  date: string;
  week: number;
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

export interface BreakdownOutgoingLine {
  id: string;
  date: string;
  week: number;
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

interface UnlinkedWbt {
  id: string;
  ticket_no: string;
  created_at: string;
  vehicle_reg: string | null;
  product_name: string | null;
  nett_mass: number | null;
  status: string;
  supplierName: string;
}

interface SageTxRow {
  id: string;
  transaction_date: string;
  transaction_type: string;
  warehouse_code: string | null;
  quantity_in: number;
  quantity_out: number;
  reference: string | null;
  import_status: string;
}

interface Props {
  material: BreakdownMaterialSummary | null;
  startDate: string;
  endDate: string;
  receivedLines: BreakdownReceivedLine[];
  outgoingLines: BreakdownOutgoingLine[];
  onClose: () => void;
}

function fmtKg(n: number | null | undefined, decimals = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (Math.abs(n) < 0.0005) return '0';
  return n.toLocaleString('en-GB', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function escHtml(v: string): string {
  return String(v || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export default function MaterialReconciliationDrawer({
  material,
  startDate,
  endDate,
  receivedLines,
  outgoingLines,
  onClose,
}: Props) {
  const [unlinkedWbts, setUnlinkedWbts] = useState<UnlinkedWbt[]>([]);
  const [sageTxs, setSageTxs] = useState<SageTxRow[]>([]);
  const [loadingDiagnostics, setLoadingDiagnostics] = useState(false);

  useEffect(() => {
    if (!material) return;
    let active = true;
    const loadDiagnostics = async () => {
      setLoadingDiagnostics(true);
      try {
        const linkedWbtNos = new Set(
          receivedLines
            .map((r) => String(r.wbtNumber || '').trim().toUpperCase())
            .filter((x) => x && x !== '—')
        );

        const codeUpper = String(material.code || '').trim().toUpperCase();
        const namePrefix = String(material.name || '').trim().split(/\s+/).slice(0, 2).join(' ');

        const [wbtRes, sageRes] = await Promise.all([
          supabase
            .from('weigh_bridge_tickets')
            .select('id, ticket_no, created_at, vehicle_reg, product_name, product_code, nett_mass, status, unregistered_supplier_name, suppliers(name)')
            .gte('created_at', startDate)
            .lte('created_at', `${endDate}T23:59:59`)
            .neq('status', 'cancelled')
            .order('created_at', { ascending: false }),
          codeUpper && codeUpper !== '—'
            ? supabase
                .from('sage_imported_transactions')
                .select('id, transaction_date, transaction_type, warehouse_code, quantity_in, quantity_out, reference, import_status')
                .eq('item_code', codeUpper)
                .gte('transaction_date', startDate)
                .lte('transaction_date', `${endDate}T23:59:59`)
                .order('transaction_date', { ascending: false })
                .limit(100)
            : Promise.resolve({ data: [], error: null }),
        ]);

        if (!active) return;

        // Filter weighbridge tickets belonging to this material that do NOT have a matching GRN yet
        const matNorm = material.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        const nameLower = namePrefix.toLowerCase();
        const matchingUnlinked: UnlinkedWbt[] = [];
        for (const t of (wbtRes.data as any[]) || []) {
          const tCode = String(t.product_code || '').trim().toUpperCase();
          const tName = String(t.product_name || '').trim().toLowerCase();
          const tNorm = tName.replace(/[^a-z0-9]/g, '');
          const isMatch =
            (codeUpper && codeUpper !== '—' && tCode === codeUpper) ||
            (matNorm && tNorm && (tNorm.includes(matNorm) || matNorm.includes(tNorm))) ||
            (nameLower.length >= 5 && tName.includes(nameLower));
          if (!isMatch) continue;

          const tNo = String(t.ticket_no || '').trim().toUpperCase();
          if (tNo && linkedWbtNos.has(tNo)) continue;
          const st = String(t.status || '').trim().toLowerCase();
          if (st === 'completed' || st === 'linked' || st === 'closed' || st === 'grn_created') continue;

          const supObj = Array.isArray(t.suppliers) ? t.suppliers[0] : t.suppliers;
          matchingUnlinked.push({
            id: t.id,
            ticket_no: t.ticket_no || '—',
            created_at: t.created_at ? String(t.created_at).slice(0, 10) : '',
            vehicle_reg: t.vehicle_reg || '—',
            product_name: t.product_name || material.name,
            nett_mass: t.nett_mass != null ? Number(t.nett_mass) : null,
            status: t.status || 'open',
            supplierName: supObj?.name || t.unregistered_supplier_name || '—',
          });
        }
        setUnlinkedWbts(matchingUnlinked);
        setSageTxs(((sageRes as any)?.data as SageTxRow[]) || []);
      } finally {
        if (active) setLoadingDiagnostics(false);
      }
    };
    void loadDiagnostics();
    return () => {
      active = false;
    };
  }, [material, startDate, endDate, receivedLines]);

  // Chronological movement timeline with running balance
  const timeline = useMemo(() => {
    if (!material) return [];
    type EventItem = {
      id: string;
      date: string;
      direction: 'IN' | 'OUT';
      docNo: string;
      subRef: string;
      partyOrDest: string;
      qtyKg: number;
      status: string;
      notes: string;
    };
    const events: EventItem[] = [
      ...receivedLines.map((r) => ({
        id: `in-${r.id}`,
        date: r.date,
        direction: 'IN' as const,
        docNo: r.grvNumber,
        subRef: r.wbtNumber !== '—' ? `WBT ${r.wbtNumber}` : r.truck !== '—' ? r.truck : '',
        partyOrDest: `${r.supplier}${r.truck && r.truck !== '—' ? ` (${r.truck})` : ''}`,
        qtyKg: r.grvQtyKg,
        status: r.status,
        notes: r.comments,
      })),
      ...outgoingLines.map((o) => ({
        id: `out-${o.id}`,
        date: o.date,
        direction: 'OUT' as const,
        docNo: o.istNumber,
        subRef: o.purpose,
        partyOrDest: `${o.fromWarehouse} → ${o.toLocation}`,
        qtyKg: o.qtyKg,
        status: o.status,
        notes: o.comments,
      })),
    ];

    events.sort((a, b) => a.date.localeCompare(b.date) || (a.direction === 'IN' ? -1 : 1));

    let running = material.openingKg;
    return events.map((ev) => {
      running = ev.direction === 'IN' ? running + ev.qtyKg : running - ev.qtyKg;
      return { ...ev, runningBalanceKg: running };
    });
  }, [material, receivedLines, outgoingLines]);

  if (!material) return null;

  const totalUnlinkedWbtKg = unlinkedWbts.reduce((s, w) => s + Number(w.nett_mass || 0), 0);
  const wbtVarianceTotal = receivedLines.reduce((s, r) => s + (r.varianceKg ?? 0), 0);
  const totalPlantSageKg = material.systemStockKg + material.pdStockKg;
  const mesVsSageDiff = material.mesStockKg - material.systemStockKg;

  // Build automated dispute findings list
  const findings: { level: 'warn' | 'info' | 'ok'; title: string; detail: string }[] = [];
  if (unlinkedWbts.length > 0) {
    findings.push({
      level: 'warn',
      title: `${unlinkedWbts.length} Weighbridge Ticket(s) Not Yet GRN'd (+${fmtKg(totalUnlinkedWbtKg, 0)} kg)`,
      detail: `Offloaded trucks recorded at the weighbridge without a posted GRV yet. Physical shed stock includes this weight, while Sage & GRV totals do not.`,
    });
  }
  if (material.pdStockKg > 1) {
    findings.push({
      level: 'info',
      title: `${fmtKg(material.pdStockKg)} kg Sitting in Production Floor WIP (Sage PD — WH 19)`,
      detail: `Already issued out of RM (WH 18) via IST, but not yet consumed by completed Sage MFP batches. Total Plant Stock (RM + PD) = ${fmtKg(totalPlantSageKg)} kg.`,
    });
  }
  if (Math.abs(wbtVarianceTotal) > 10) {
    findings.push({
      level: 'info',
      title: `Weighbridge vs GRV Adjustment Total: ${wbtVarianceTotal > 0 ? '+' : ''}${fmtKg(wbtVarianceTotal)} kg`,
      detail: `Difference between Weighbridge nett mass and final GRV received weight (e.g. moisture deductions or scale variances).`,
    });
  }
  if (Math.abs(mesVsSageDiff) > 10) {
    findings.push({
      level: 'warn',
      title: `PlantControl vs Live Sage RM Drift: ${mesVsSageDiff > 0 ? '+' : ''}${fmtKg(mesVsSageDiff)} kg`,
      detail: `PlantControl shows ${fmtKg(material.mesStockKg)} kg vs Live Sage RM (WH 18) ${fmtKg(material.systemStockKg)} kg. Check direct Sage sales/invoices (DEB/OInv) or unposted Sage GRVs.`,
    });
  }
  if (findings.length === 0) {
    findings.push({
      level: 'ok',
      title: 'Clean Reconciliation — No Open Cut-Off Gaps Detected',
      detail: `All Weighbridge tickets have GRNs, no unconsumed PD floor WIP is distorting RM, and PlantControl aligns with Live Sage RM (WH 18).`,
    });
  }

  const exportMaterialExcel = () => {
    const wb = XLSX.utils.book_new();
    const eqRows = [
      { Metric: 'Material', Value: `${material.name} (${material.code})` },
      { Metric: 'Period', Value: `${startDate} to ${endDate}` },
      { Metric: 'Opening Stock (kg)', Value: Math.round(material.openingKg * 100) / 100 },
      { Metric: '+ Stock Receipts / GRVs (kg)', Value: Math.round(material.receivedKg * 100) / 100 },
      { Metric: '= Total Available (kg)', Value: Math.round(material.totalAvailableKg * 100) / 100 },
      { Metric: '- Issues to Production / ISTs (kg)', Value: Math.round(material.outgoingKg * 100) / 100 },
      { Metric: '= Theo. Closing RM (kg)', Value: Math.round(material.theoClosingKg * 100) / 100 },
      { Metric: 'Live Sage RM — WH 18 (kg)', Value: Math.round(material.systemStockKg * 100) / 100 },
      { Metric: 'Live Sage PD Floor WIP — WH 19 (kg)', Value: Math.round(material.pdStockKg * 100) / 100 },
      { Metric: 'Total Plant Stock RM + PD (kg)', Value: Math.round(totalPlantSageKg * 100) / 100 },
      { Metric: 'Physical Counted (kg)', Value: material.physicalStockKg ?? 'Not entered' },
      { Metric: `Variance (${material.varianceBasis === 'physical_vs_sage' ? 'Physical - Sage RM' : material.varianceBasis === 'theo_vs_sage' ? 'Theo Closing - Sage RM' : 'PlantControl - Sage RM'})`, Value: Math.round(material.varianceKg * 100) / 100 },
      { Metric: 'Un-GRNd Weighbridge Trucks (kg)', Value: Math.round(totalUnlinkedWbtKg * 100) / 100 },
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(eqRows), 'Reconciliation Equation');

    const ledgerRows = timeline.map((t) => ({
      Date: t.date,
      Direction: t.direction,
      'Document #': t.docNo,
      Reference: t.subRef,
      'Party / Destination': t.partyOrDest,
      'In (kg)': t.direction === 'IN' ? t.qtyKg : '',
      'Out (kg)': t.direction === 'OUT' ? t.qtyKg : '',
      'Running Balance (kg)': Math.round(t.runningBalanceKg * 100) / 100,
      Status: t.status,
      Notes: t.notes,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(ledgerRows), 'Movement Breakdown');

    XLSX.writeFile(wb, `Reconciliation-Proof_${material.code}_${startDate}_to_${endDate}.xlsx`);
  };

  const printProofSheet = () => {
    const timelineHtml =
      timeline.length === 0
        ? `<tr><td colspan="7" style="text-align:center;color:#64748b;padding:12px;">No GRV or IST movements in this period.</td></tr>`
        : timeline
            .map(
              (t) => `
          <tr>
            <td>${escHtml(t.date)}</td>
            <td style="font-weight:700;color:${t.direction === 'IN' ? '#047857' : '#b45309'};">${t.direction}</td>
            <td style="font-family:monospace;font-weight:600;">${escHtml(t.docNo)}</td>
            <td>${escHtml(t.partyOrDest)}</td>
            <td style="text-align:right;color:#047857;">${t.direction === 'IN' ? '+' + fmtKg(t.qtyKg) : ''}</td>
            <td style="text-align:right;color:#b45309;">${t.direction === 'OUT' ? '-' + fmtKg(t.qtyKg) : ''}</td>
            <td style="text-align:right;font-weight:700;">${fmtKg(t.runningBalanceKg)}</td>
          </tr>`
            )
            .join('');

    const findingsHtml = findings
      .map(
        (f) =>
          `<div style="border:1px solid ${f.level === 'warn' ? '#fca5a5' : f.level === 'info' ? '#bae6fd' : '#86efac'};background:${f.level === 'warn' ? '#fef2f2' : f.level === 'info' ? '#f0f9ff' : '#f0fdf4'};padding:8px 10px;border-radius:6px;margin-bottom:6px;">
            <div style="font-weight:700;font-size:11px;color:#0f172a;">${escHtml(f.title)}</div>
            <div style="font-size:10px;color:#334155;margin-top:2px;">${escHtml(f.detail)}</div>
          </div>`
      )
      .join('');

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Stock Reconciliation Proof — ${escHtml(material.name)}</title>
  <style>
    @page { size: A4 portrait; margin: 12mm; }
    body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; font-size: 11px; }
    .hdr { display:flex; justify-content:space-between; border-bottom: 2px solid #0c1f2e; padding-bottom: 8px; margin-bottom: 12px; }
    .grid { display:grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
    .box { border:1px solid #cbd5e1; border-radius:6px; padding:8px; }
    .lbl { font-size:9px; text-transform:uppercase; color:#64748b; font-weight:700; }
    .val { font-size:14px; font-weight:800; margin-top:3px; }
    table { width:100%; border-collapse:collapse; margin-top:6px; font-size:10px; }
    th, td { border:1px solid #cbd5e1; padding:5px 6px; text-align:left; }
    th { background:#f1f5f9; font-size:9px; text-transform:uppercase; }
    .sigs { display:grid; grid-template-columns: repeat(3, 1fr); gap:16px; margin-top:22px; }
    .sig { border-top:1px solid #475569; padding-top:4px; font-size:10px; color:#334155; }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <div style="font-size:16px;font-weight:800;color:#0c1f2e;">HYPERFEEDS — STOCK RECONCILIATION PROOF</div>
      <div style="font-size:12px;font-weight:700;margin-top:2px;">${escHtml(material.name)} (${escHtml(material.code)})</div>
    </div>
    <div style="text-align:right;font-size:10px;color:#475569;">
      <div><strong>Period:</strong> ${escHtml(startDate)} to ${escHtml(endDate)}</div>
      <div><strong>Printed:</strong> ${format(new Date(), 'dd MMM yyyy HH:mm')}</div>
    </div>
  </div>

  <div class="grid">
    <div class="box"><div class="lbl">Opening Stock</div><div class="val">${fmtKg(material.openingKg)} kg</div></div>
    <div class="box"><div class="lbl">+ GRV Receipts (${material.receivedCount})</div><div class="val" style="color:#047857;">+${fmtKg(material.receivedKg)} kg</div></div>
    <div class="box"><div class="lbl">- IST Issues (${material.outgoingCount})</div><div class="val" style="color:#b45309;">-${fmtKg(material.outgoingKg)} kg</div></div>
    <div class="box"><div class="lbl">= Theo. Closing RM</div><div class="val">${fmtKg(material.theoClosingKg)} kg</div></div>
    <div class="box"><div class="lbl">Live Sage RM (WH 18)</div><div class="val">${fmtKg(material.systemStockKg)} kg</div></div>
    <div class="box"><div class="lbl">Live Sage PD WIP (WH 19)</div><div class="val" style="color:#0369a1;">${fmtKg(material.pdStockKg)} kg</div></div>
    <div class="box"><div class="lbl">Physical Counted</div><div class="val">${material.physicalStockKg !== null ? fmtKg(material.physicalStockKg) + ' kg' : 'Not entered'}</div></div>
    <div class="box"><div class="lbl">Variance (${material.varianceBasis === 'physical_vs_sage' ? 'Phys - Sage' : material.varianceBasis === 'theo_vs_sage' ? 'Theo - Sage' : 'PlantControl - Sage'})</div><div class="val" style="color:${Math.abs(material.varianceKg) > 10 ? '#b91c1c' : '#047857'};">${material.varianceKg > 0 ? '+' : ''}${fmtKg(material.varianceKg)} kg</div></div>
  </div>

  <div style="font-weight:800;font-size:11px;margin:10px 0 6px;">AUTOMATED RECONCILIATION FINDINGS</div>
  ${findingsHtml}

  <div style="font-weight:800;font-size:11px;margin:12px 0 4px;">CHRONOLOGICAL DOCUMENT BREAKDOWN (${timeline.length} MOVEMENTS)</div>
  <table>
    <thead>
      <tr>
        <th>Date</th>
        <th>Dir</th>
        <th>Doc #</th>
        <th>Supplier / Destination</th>
        <th style="text-align:right;">In (kg)</th>
        <th style="text-align:right;">Out (kg)</th>
        <th style="text-align:right;">Running Bal (kg)</th>
      </tr>
    </thead>
    <tbody>
      <tr style="background:#f8fafc;font-weight:700;">
        <td>${escHtml(startDate)}</td>
        <td>OPEN</td>
        <td>—</td>
        <td>Opening Balance</td>
        <td></td>
        <td></td>
        <td style="text-align:right;">${fmtKg(material.openingKg)}</td>
      </tr>
      ${timelineHtml}
    </tbody>
  </table>

  <div class="sigs">
    <div class="sig"><strong>Raw Materials Stores</strong><br/>Name / Signature / Date</div>
    <div class="sig"><strong>Production Manager</strong><br/>Name / Signature / Date</div>
    <div class="sig"><strong>Finance / Audit Sign-Off</strong><br/>Name / Signature / Date</div>
  </div>
</body>
</html>`;

    const existing = document.getElementById('rm-recon-proof-frame');
    if (existing) existing.remove();
    const iframe = document.createElement('iframe');
    iframe.id = 'rm-recon-proof-frame';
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

  return (
    <div
      className="fixed inset-0 z-[80] flex justify-end bg-slate-950/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-4xl flex-col bg-slate-50 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b-2 border-[#f39200] bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-teal-400/30 bg-teal-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-teal-200">
              <FileSearch className="h-3 w-3" />
              Material Reconciliation &amp; Dispute Breakdown
            </div>
            <h2 className="mt-1.5 text-xl font-extrabold tracking-tight">
              {material.name}{' '}
              <span className="ml-1 rounded bg-white/10 px-2 py-0.5 font-mono text-xs font-semibold text-amber-300">
                {material.code}
              </span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-300">
              Period: {startDate} to {endDate} · Every kilogram traced to live GRVs, ISTs, Weighbridge &amp; Sage warehouses
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={printProofSheet}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#f39200] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#d98100] transition-colors"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Proof
            </button>
            <button
              type="button"
              onClick={exportMaterialExcel}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-bold text-white hover:bg-white/20 transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              Excel
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-white/10 p-1.5 text-white hover:bg-rose-500/80 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* 1. The Solved Equation */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
              1. Stock Balance Equation (100% Live System &amp; Sage)
            </h3>
            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-[10px] font-bold uppercase text-slate-500">Opening Stock</p>
                <p className="mt-1 text-base font-extrabold text-slate-900 tabular-nums">{fmtKg(material.openingKg)} kg</p>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
                <p className="text-[10px] font-bold uppercase text-emerald-700">+ Receipts ({material.receivedCount} GRVs)</p>
                <p className="mt-1 text-base font-extrabold text-emerald-800 tabular-nums">+{fmtKg(material.receivedKg)} kg</p>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3">
                <p className="text-[10px] font-bold uppercase text-amber-700">− Going Out ({material.outgoingCount} ISTs)</p>
                <p className="mt-1 text-base font-extrabold text-amber-800 tabular-nums">-{fmtKg(material.outgoingKg)} kg</p>
              </div>
              <div className="rounded-lg border border-slate-300 bg-slate-100 p-3">
                <p className="text-[10px] font-bold uppercase text-slate-600">= Theo. Closing RM</p>
                <p className="mt-1 text-base font-extrabold text-slate-900 tabular-nums">{fmtKg(material.theoClosingKg)} kg</p>
              </div>
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-lg border border-teal-200 bg-teal-50/50 p-3">
                <p className="text-[10px] font-bold uppercase text-teal-700">Live Sage RM (WH 18)</p>
                <p className="mt-1 text-base font-extrabold text-slate-900 tabular-nums">{fmtKg(material.systemStockKg)} kg</p>
              </div>
              <div className="rounded-lg border border-sky-200 bg-sky-50/60 p-3">
                <p className="text-[10px] font-bold uppercase text-sky-700">Live Sage PD WIP (WH 19)</p>
                <p className="mt-1 text-base font-extrabold text-sky-900 tabular-nums">{fmtKg(material.pdStockKg)} kg</p>
                <p className="text-[10px] text-sky-700 tabular-nums">RM + PD = {fmtKg(totalPlantSageKg, 0)} kg</p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <p className="text-[10px] font-bold uppercase text-slate-500">Physical Counted</p>
                <p className="mt-1 text-base font-extrabold text-slate-900 tabular-nums">
                  {material.physicalStockKg !== null ? `${fmtKg(material.physicalStockKg)} kg` : 'Not entered'}
                </p>
              </div>
              <div
                className={`rounded-lg border p-3 ${
                  Math.abs(material.varianceKg) > 10
                    ? 'border-rose-300 bg-rose-50'
                    : 'border-emerald-300 bg-emerald-50'
                }`}
              >
                <p className="text-[10px] font-bold uppercase text-slate-600">
                  Variance ({material.varianceBasis === 'physical_vs_sage' ? 'Phys − Sage' : material.varianceBasis === 'theo_vs_sage' ? 'Theo − Sage' : 'PlantControl − Sage'})
                </p>
                <p
                  className={`mt-1 text-base font-extrabold tabular-nums ${
                    Math.abs(material.varianceKg) > 10 ? 'text-rose-700' : 'text-emerald-700'
                  }`}
                >
                  {material.varianceKg > 0 ? '+' : ''}
                  {fmtKg(material.varianceKg)} kg
                </p>
              </div>
            </div>
          </section>

          {/* 2. Automated Dispute Diagnostics */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                2. Automated Dispute Diagnostics (Where Any Gap Is Hiding)
              </h3>
              {loadingDiagnostics && <span className="text-[11px] text-slate-400">Checking Weighbridge &amp; Sage...</span>}
            </div>
            {findings.map((f, i) => (
              <div
                key={i}
                className={`flex items-start gap-2.5 rounded-lg border p-3 ${
                  f.level === 'warn'
                    ? 'border-rose-200 bg-rose-50/70 text-rose-950'
                    : f.level === 'info'
                    ? 'border-sky-200 bg-sky-50/70 text-sky-950'
                    : 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                }`}
              >
                {f.level === 'warn' ? (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                ) : f.level === 'info' ? (
                  <Factory className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                )}
                <div>
                  <p className="text-xs font-extrabold">{f.title}</p>
                  <p className="mt-0.5 text-xs opacity-90">{f.detail}</p>
                </div>
              </div>
            ))}

            {/* Unlinked Weighbridge Tickets Table if any */}
            {unlinkedWbts.length > 0 && (
              <div className="mt-2 overflow-hidden rounded-lg border border-rose-200">
                <div className="bg-rose-100/70 px-3 py-1.5 text-[11px] font-bold text-rose-900 flex items-center gap-1.5">
                  <Scale className="h-3.5 w-3.5" />
                  Open Weighbridge Tickets Without a Posted GRN
                </div>
                <table className="w-full text-xs">
                  <thead className="bg-white text-[10px] uppercase text-slate-500 border-b border-rose-100">
                    <tr>
                      <th className="px-3 py-2 text-left">Date</th>
                      <th className="px-3 py-2 text-left">WBT #</th>
                      <th className="px-3 py-2 text-left">Supplier</th>
                      <th className="px-3 py-2 text-left">Truck</th>
                      <th className="px-3 py-2 text-right">Nett Mass (kg)</th>
                      <th className="px-3 py-2 text-left">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rose-100 bg-white">
                    {unlinkedWbts.map((w) => (
                      <tr key={w.id}>
                        <td className="px-3 py-2 font-mono">{w.created_at}</td>
                        <td className="px-3 py-2 font-mono font-bold text-rose-700">{w.ticket_no}</td>
                        <td className="px-3 py-2">{w.supplierName}</td>
                        <td className="px-3 py-2 font-mono">{w.vehicle_reg}</td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums">{fmtKg(w.nett_mass)}</td>
                        <td className="px-3 py-2"><StatusBadge status={w.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 3. Chronological Movement Breakdown with Running Balance */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div className="flex items-center gap-2">
                <ClipboardCheck className="h-4 w-4 text-teal-600" />
                <div>
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                    3. Chronological Document-by-Document Breakdown ({timeline.length} Movements)
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Every GRV (+IN) and IST (−OUT) in sequence with live running RM balance
                  </p>
                </div>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Date</th>
                    <th className="px-2 py-2.5 text-center">Dir</th>
                    <th className="px-3 py-2.5 text-left">Document #</th>
                    <th className="px-3 py-2.5 text-left">Supplier / Destination</th>
                    <th className="px-3 py-2.5 text-right text-emerald-700">In (kg)</th>
                    <th className="px-3 py-2.5 text-right text-amber-700">Out (kg)</th>
                    <th className="px-3 py-2.5 text-right">Running Bal</th>
                    <th className="px-3 py-2.5 text-left">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr className="bg-slate-50/80 font-bold text-slate-700">
                    <td className="px-3 py-2 font-mono">{startDate}</td>
                    <td className="px-2 py-2 text-center">
                      <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px]">OPEN</span>
                    </td>
                    <td className="px-3 py-2 font-mono">—</td>
                    <td className="px-3 py-2">Opening Balance (Derived from Live Sage RM)</td>
                    <td className="px-3 py-2 text-right">—</td>
                    <td className="px-3 py-2 text-right">—</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtKg(material.openingKg)}</td>
                    <td className="px-3 py-2">—</td>
                  </tr>
                  {timeline.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-400">
                        No GRV or IST documents recorded for {material.name} in this period.
                      </td>
                    </tr>
                  ) : (
                    timeline.map((ev) => (
                      <tr key={ev.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono whitespace-nowrap">{ev.date}</td>
                        <td className="px-2 py-2 text-center">
                          {ev.direction === 'IN' ? (
                            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                              <ArrowDownToLine className="h-2.5 w-2.5" /> IN
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                              <ArrowUpFromLine className="h-2.5 w-2.5" /> OUT
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className="font-mono font-bold text-slate-900">{ev.docNo}</span>
                          {ev.subRef && <span className="block text-[10px] text-slate-400">{ev.subRef}</span>}
                        </td>
                        <td className="px-3 py-2 text-slate-700">{ev.partyOrDest}</td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums text-emerald-700 whitespace-nowrap">
                          {ev.direction === 'IN' ? `+${fmtKg(ev.qtyKg)}` : ''}
                        </td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums text-amber-700 whitespace-nowrap">
                          {ev.direction === 'OUT' ? `-${fmtKg(ev.qtyKg)}` : ''}
                        </td>
                        <td className="px-3 py-2 text-right font-extrabold tabular-nums text-slate-900 whitespace-nowrap">
                          {fmtKg(ev.runningBalanceKg)}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <StatusBadge status={ev.status} />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* 4. Sage Imported Transactions Cross-Check (when available) */}
          {sageTxs.length > 0 && (
            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
              <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3">
                <Truck className="h-4 w-4 text-indigo-600" />
                <div>
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                    4. Sage Ledger Cross-Check ({sageTxs.length} Imported Transactions)
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Includes direct Sage invoices/sales, warehouse transfers, and MFP postings
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto max-h-60">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2 text-left">Date</th>
                      <th className="px-3 py-2 text-left">Type</th>
                      <th className="px-3 py-2 text-left">Whse</th>
                      <th className="px-3 py-2 text-left">Reference</th>
                      <th className="px-3 py-2 text-right">In (kg)</th>
                      <th className="px-3 py-2 text-right">Out (kg)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sageTxs.map((tx) => (
                      <tr key={tx.id}>
                        <td className="px-3 py-1.5 font-mono">{String(tx.transaction_date).slice(0, 10)}</td>
                        <td className="px-3 py-1.5 capitalize">{String(tx.transaction_type || '').replace(/_/g, ' ')}</td>
                        <td className="px-3 py-1.5 font-mono">{tx.warehouse_code || '—'}</td>
                        <td className="px-3 py-1.5 font-mono text-slate-600">{tx.reference || '—'}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-emerald-700">
                          {Number(tx.quantity_in || 0) > 0 ? fmtKg(Number(tx.quantity_in)) : ''}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-amber-700">
                          {Number(tx.quantity_out || 0) > 0 ? fmtKg(Number(tx.quantity_out)) : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
