import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileText, Loader2, Printer, RotateCcw, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { Formulation, FormulationIngredient } from '../../types/database';
import { getIngredientTypeCode } from '../../pages/FormulationsPage';

export interface ProductionNoticeRecord {
  id: string;
  serial_number: string;
  formulation_id: string;
  formulation_code: string;
  formulation_name: string;
  version: number;
  previous_version: number | null;
  is_formula_changed: boolean;
  change_summary: string | null;
  target_batch_qty: number;
  batch_unit: string;
  estimated_batch_cost: number;
  notes: string | null;
  ingredients_snapshot: NoticeIngredientRow[];
  issued_by_name: string | null;
  issued_at: string;
  production_order_id?: string | null;
  status?: string;
  verified_at?: string | null;
  verification_notes?: string | null;
}

export interface NoticeIngredientRow {
  raw_material_id: string;
  code: string;
  name: string;
  unit: string;
  typeCode: string;
  isPremix: boolean;
  baseQty: number;
  qty: number;
  pct: number;
  unitCost: number;
  changeStatus: 'unchanged' | 'modified' | 'added' | 'removed';
  deltaFromPrev: number;
}

interface Props {
  open: boolean;
  onClose: () => void;
  formulation: Formulation;
  ingredients: FormulationIngredient[];
  previousVersion: Formulation | null;
  issuedById?: string | null;
  issuedByName: string;
  onNoticeIssued?: () => void;
}

const STANDARD_MIX_KG = 1000;
const PRESET_BATCHES = [1000, 2000, 3000, 5000, 10000];

function isPackagingMaterial(name?: string | null, code?: string | null, unit?: string | null): boolean {
  const n = String(name || '').trim().toUpperCase();
  const c = String(code || '').trim().toUpperCase();
  const u = String(unit || '').trim().toLowerCase();
  if (['bag', 'bags', 'ea', 'each', 'unit', 'units', 'pc', 'pcs'].includes(u)) return true;
  if (n.startsWith('PACKAGING') || n.includes('PACKAGING BAG')) return true;
  if (/^PA[A-Z0-9]{2,}\d{2}$/.test(c)) return true;
  return false;
}

export interface FloorSignOffFields {
  baggedOff?: string;
  producedBy?: string;
  batchNumber?: string;
  mfpNumber?: string;
  totalMixCols?: number;
}

export function printProductionNoticeWindow(
  notice: ProductionNoticeRecord,
  formulation?: Formulation | null,
  floorFields?: FloorSignOffFields
) {
  const activeRows = (notice.ingredients_snapshot || []).filter((r) => r.changeStatus !== 'removed');
  const removedRows = (notice.ingredients_snapshot || []).filter((r) => r.changeStatus === 'removed');
  const perMixTotal = activeRows.reduce((s, r) => s + Number(r.baseQty || 0), 0) || 1000;
  const mixCount = perMixTotal > 0 ? notice.target_batch_qty / perMixTotal : 1;
  const activeMixCols = Math.max(1, Math.ceil(mixCount));
  const totalMixCols = Math.max(15, activeMixCols, Number(floorFields?.totalMixCols || 15));
  const MIXES_PER_PAGE = 15;
  const totalPages = Math.ceil(totalMixCols / MIXES_PER_PAGE);

  const renderPageTable = (pageIdx: number) => {
    const startIdx = pageIdx * MIXES_PER_PAGE;
    const endIdx = startIdx + MIXES_PER_PAGE;
    const mixHeaders = Array.from({ length: MIXES_PER_PAGE }, (_, offset) => {
      const i = startIdx + offset;
      const isActive = i < activeMixCols;
      const label = i === 0 ? 'Mix 1' : String(i + 1);
      return `<th style="text-align:center;width:28px;${isActive ? 'background:#ccfbf1;color:#0f172a;border-bottom:2px solid #0f766e;' : 'background:#f8fafc;color:#64748b;'}">${label}</th>`;
    }).join('');
    const mixCells = Array.from({ length: MIXES_PER_PAGE }, (_, offset) => {
      const i = startIdx + offset;
      const isActive = i < activeMixCols;
      return `<td style="border:1px solid #475569;height:21px;text-align:center;vertical-align:middle;${isActive ? 'background:#ffffff;' : 'background:#f8fafc;'}">${isActive ? '<span style="display:inline-block;width:10px;height:10px;border:1px solid #94a3b8;border-radius:1px;"></span>' : ''}</td>`;
    }).join('');
    const batchCompletedCells = Array.from({ length: MIXES_PER_PAGE }, (_, offset) => {
      const i = startIdx + offset;
      const isActive = i < activeMixCols;
      return `<td style="border:1.5px solid #0f172a;height:24px;text-align:center;vertical-align:middle;${isActive ? 'background:#fefce8;' : 'background:#f8fafc;'}">${isActive ? '<span style="display:inline-block;width:13px;height:13px;border:1.5px solid #0f172a;border-radius:2px;background:#fff;"></span>' : ''}</td>`;
    }).join('');

    const rowsHtml = activeRows
      .map((r) => {
        const badge =
          r.changeStatus === 'added'
            ? '<span style="background:#dcfce7;color:#166534;padding:1px 4px;border-radius:3px;font-size:9px;font-weight:700;">NEW</span>'
            : r.changeStatus === 'modified'
            ? `<span style="background:#fef3c7;color:#92400e;padding:1px 4px;border-radius:3px;font-size:9px;font-weight:700;">CHG (${r.deltaFromPrev >= 0 ? '+' : ''}${Number(r.deltaFromPrev.toFixed(3))})</span>`
            : '';
        return `
          <tr>
            <td style="padding:4px 6px;border:1px solid #475569;font-family:monospace;font-size:10px;">${r.code}</td>
            <td style="padding:4px 6px;border:1px solid #475569;font-weight:600;">${r.name} ${badge}</td>
            <td style="padding:4px 6px;border:1px solid #475569;text-align:right;font-family:monospace;font-weight:700;">${Number(r.baseQty.toFixed(3))}</td>
            ${mixCells}
            <td style="padding:4px 6px;border:1px solid #475569;text-align:right;font-family:monospace;font-weight:800;background:#f8fafc;">${Number(r.qty.toFixed(3)).toLocaleString()}</td>
          </tr>`;
      })
      .join('');

    return `
      <table>
        <thead>
          <tr>
            <th style="text-align:left;width:72px;">Code</th>
            <th style="text-align:left;min-width:175px;">INGREDIENT</th>
            <th style="text-align:right;width:64px;">KG</th>
            ${mixHeaders}
            <th style="text-align:right;width:80px;">Totals</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
          <tr class="total-row">
            <td colspan="2">TOTAL</td>
            <td style="text-align:right;">${perMixTotal.toFixed(2)}</td>
            ${Array.from({ length: MIXES_PER_PAGE }, () => `<td style="border:1.5px solid #0f172a;"></td>`).join('')}
            <td style="text-align:right;">${notice.target_batch_qty.toLocaleString(undefined, { maximumFractionDigits: 3 })}</td>
          </tr>
          <tr class="batch-row">
            <td colspan="3" style="text-transform:uppercase;letter-spacing:0.04em;">BATCH COMPLETED (✓) ${totalPages > 1 ? `· MIX ${startIdx + 1}–${endIdx}` : ''}</td>
            ${batchCompletedCells}
            <td style="text-align:center;font-size:9px;color:#475569;">Tick each mix</td>
          </tr>
        </tbody>
      </table>`;
  };

  const issueDate = new Date(notice.issued_at);
  const dayDateStr = issueDate.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  const cleanProductName = String(notice.formulation_name || '').replace(/\s*\b\d+\s*kg\b/gi, '').trim() || notice.formulation_name;

  const html = `<!doctype html>
<html>
<head>
  <title>${cleanProductName}</title>
  <style>
    @page { size: A4 landscape; margin: 0; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; margin: 0; padding: 9mm 11mm; font-size: 10.5px; }
    .topbar { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 10px; padding-bottom: 8px; border-bottom: 2.5px solid #0f172a; }
    .title-block { display: flex; flex-direction: column; gap: 3px; }
    .product-title { font-size: 20px; font-weight: 800; letter-spacing: -0.015em; color: #0f172a; line-height: 1.1; }
    .date-sub { font-size: 11px; font-weight: 600; color: #475569; }
    .pn-badge { font-family: monospace; font-size: 14px; font-weight: 800; color: #0f172a; letter-spacing: 0.04em; background: #f1f5f9; border: 1.5px solid #0f172a; padding: 4px 12px; border-radius: 5px; }
    .alert { background: #fef3c7; border: 1.5px solid #d97706; color: #78350f; padding: 5px 9px; border-radius: 5px; margin-bottom: 8px; font-weight: 700; font-size: 10px; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; page-break-inside: avoid; border: 1.5px solid #0f172a; }
    thead th { background: #e2e8f0; color: #0f172a; border: 1px solid #334155; border-bottom: 2px solid #0f172a; padding: 6px 5px; font-size: 9.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em; overflow: hidden; }
    tbody tr:nth-child(even) td { background: #f8fafc; }
    td { padding: 5px 6px; font-size: 10.5px; overflow: hidden; }
    .batch-row td { border: 1.5px solid #0f172a; padding: 5.5px 6px; font-weight: 800; font-size: 9.5px; background: #fefce8 !important; }
    .total-row td { border: 1.5px solid #0f172a; padding: 6px 6px; font-weight: 800; background: #e2e8f0 !important; font-family: monospace; font-size: 11px; }
    .floor-footer { margin-top: 12px; padding: 10px 14px; border: 1px solid #cbd5e1; border-radius: 6px; background: #f8fafc; display: grid; grid-template-columns: 1.3fr 1fr; gap: 20px; font-size: 11px; page-break-inside: avoid; }
    .line-item { margin-bottom: 7px; display: flex; align-items: baseline; gap: 6px; }
    .line-item:last-child { margin-bottom: 0; }
    .line-label { font-weight: 700; color: #334155; min-width: 112px; }
    .line-blank { flex: 1; max-width: 250px; border-bottom: 1.5px dotted #475569; padding-left: 4px; font-weight: 700; color: #0f172a; min-height: 15px; }
  </style>
</head>
<body>
  <div class="topbar">
    <div class="title-block">
      <div class="product-title">${cleanProductName}</div>
      <div class="date-sub">${dayDateStr}</div>
    </div>
    <div class="pn-badge">PN — ${notice.serial_number.replace(/^PN-?/i, '')}</div>
  </div>

  ${
    notice.is_formula_changed
      ? `<div class="alert">⚠ FORMULA CHANGED${notice.previous_version ? ` (v${notice.previous_version} → v${notice.version})` : ''}: ${notice.change_summary || 'Ingredient quantities updated. Verify dosing.'}</div>`
      : ''
  }

  ${Array.from({ length: totalPages }, (_, pageIdx) => `
    <div style="${pageIdx > 0 ? 'page-break-before: always; padding-top: 2mm;' : ''}">
      ${pageIdx > 0 ? `<div class="topbar"><div class="title-block"><div class="product-title">${cleanProductName}</div><div class="date-sub">${dayDateStr}</div></div><div class="pn-badge">PN — ${notice.serial_number.replace(/^PN-?/i, '')} (${pageIdx + 1}/${totalPages})</div></div>` : ''}
      ${renderPageTable(pageIdx)}
    </div>
  `).join('')}

  ${
    removedRows.length > 0
      ? `<div style="margin-top:6px;padding:5px 8px;border:1px solid #fecaca;background:#fef2f2;font-size:10px;color:#991b1b;">
           <strong>Removed from previous version:</strong> ${removedRows.map((r) => `${r.name} (${r.code})`).join(', ')}
         </div>`
      : ''
  }

  ${notice.notes ? `<div style="margin-top:8px;font-size:11px;"><strong>Notes:</strong> ${notice.notes}</div>` : ''}

  <div class="floor-footer">
    <div>
      <div class="line-item"><span class="line-label">Finished Product:</span><span class="line-blank">${cleanProductName}</span></div>
      <div class="line-item"><span class="line-label">Bagged Off:</span><span class="line-blank">${floorFields?.baggedOff || ''}</span></div>
      <div class="line-item"><span class="line-label">Produced by:</span><span class="line-blank">${floorFields?.producedBy || ''}</span></div>
      <div class="line-item"><span class="line-label">Batch Number:</span><span class="line-blank">${floorFields?.batchNumber || ''}</span></div>
      <div class="line-item"><span class="line-label">Signature:</span><span class="line-blank"></span></div>
      <div class="line-item" style="margin-top:6px;"><span class="line-label">Serial Number:</span><strong style="font-family:monospace;font-size:12px;color:#0f172a;">${notice.serial_number}</strong></div>
    </div>
    <div style="display:flex;flex-direction:column;align-items:flex-end;font-size:11px;color:#475569;">
      <div class="line-item" style="color:#0f172a;font-size:12px;justify-content:flex-end;width:100%;">
        <span style="font-weight:700;">MFP / Order No:</span>
        <span class="line-blank" style="max-width:170px;">${floorFields?.mfpNumber || (notice.verification_notes ? notice.verification_notes.replace(/^Completed on\s+/i, '') : '')}</span>
      </div>
    </div>
  </div>
</body>
</html>`;

  const existing = document.getElementById('production-notice-print-frame');
  if (existing) existing.remove();
  const iframe = document.createElement('iframe');
  iframe.id = 'production-notice-print-frame';
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    toast.error('Could not initialize print frame');
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
  }, 250);
}

export default function ProductionNoticeModal({
  open,
  onClose,
  formulation,
  ingredients,
  previousVersion,
  issuedById,
  issuedByName,
  onNoticeIssued,
}: Props) {
  const [targetBatchQty, setTargetBatchQty] = useState<number>(STANDARD_MIX_KG);
  const [rows, setRows] = useState<NoticeIngredientRow[]>([]);
  const [isFormulaChanged, setIsFormulaChanged] = useState(false);
  const [changeSummary, setChangeSummary] = useState('');
  const [notes, setNotes] = useState(formulation.description || '');
  const [checkedMixes, setCheckedMixes] = useState<Record<number, boolean>>({});
  const [extraMixCols, setExtraMixCols] = useState<number>(0);
  const [baggedOff, setBaggedOff] = useState('');
  const [producedBy, setProducedBy] = useState('');
  const [batchNumber, setBatchNumber] = useState('');
  const [mfpNumber, setMfpNumber] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const init = async () => {
      let prevMap = new Map<string, number>();
      if (previousVersion) {
        const { data: prevIngs } = await supabase
          .from('formulation_ingredients')
          .select('raw_material_id, quantity, raw_materials(code, name, unit)')
          .eq('formulation_id', previousVersion.id);
        const prevTotal = (prevIngs || []).reduce((s: number, p: any) => s + Number(p.quantity || 0), 0);
        const prevScale = prevTotal > 0 ? STANDARD_MIX_KG / prevTotal : 1;
        for (const p of prevIngs || []) {
          prevMap.set((p as any).raw_material_id, Math.round(Number((p as any).quantity || 0) * prevScale * 1000) / 1000);
        }
      }

      // Fetch live Sage PD (WH 19) unit costs so Est. Batch Cost reflects real USD costs
      const ingCodes = Array.from(
        new Set(
          ingredients
            .map((ing) => String((ing.raw_materials as any)?.sage_code || (ing.raw_materials as any)?.code || '').trim().toUpperCase())
            .filter(Boolean)
        )
      );
      const sageCostMap = new Map<string, number>();
      if (ingCodes.length > 0) {
        const { data: costRows } = await supabase
          .from('sage_stock_balances')
          .select('sage_code, average_unit_cost')
          .eq('warehouse_id', 19)
          .in('sage_code', ingCodes);
        for (const c of costRows || []) {
          const codeKey = String((c as any).sage_code || '').trim().toUpperCase();
          const avg = Number((c as any).average_unit_cost);
          if (codeKey && Number.isFinite(avg) && avg > 0) sageCostMap.set(codeKey, avg);
        }
      }

      // Exclude packaging items from the 1,000 kg feed mix (packaging is counted in bags, not kg)
      const feedIngredients = ingredients.filter((ing) => {
        const mat = ing.raw_materials as any;
        return !isPackagingMaterial(mat?.name, mat?.sage_code || mat?.code, ing.unit || mat?.unit);
      });

      // Always normalize 1 Standard Mix to 1,000 kg (Hyperfeeds standard manufacturing batch)
      const rawTotal = feedIngredients.reduce((s, ing) => s + Number(ing.quantity || 0), 0);
      const scaleTo1000 = rawTotal > 0 ? STANDARD_MIX_KG / rawTotal : 1;

      const initialRows: NoticeIngredientRow[] = feedIngredients.map((ing) => {
        const mat = ing.raw_materials as any;
        const typeInfo = getIngredientTypeCode(mat?.name || '', mat?.code || '');
        const rawQty = Number(ing.quantity || 0);
        const qtyPer1000 = Math.round(rawQty * scaleTo1000 * 1000) / 1000;
        const prevQty = prevMap.get(ing.raw_material_id);
        let changeStatus: NoticeIngredientRow['changeStatus'] = 'unchanged';
        let deltaFromPrev = 0;
        if (previousVersion) {
          if (prevQty === undefined) {
            changeStatus = 'added';
            deltaFromPrev = qtyPer1000;
          } else if (Math.abs(qtyPer1000 - prevQty) > 0.01) {
            changeStatus = 'modified';
            deltaFromPrev = Math.round((qtyPer1000 - prevQty) * 1000) / 1000;
          }
        }
        const codeKey = String(mat?.sage_code || mat?.code || '').trim().toUpperCase();
        const unitCost = sageCostMap.get(codeKey) ?? Number(mat?.cost_per_unit || 0);
        return {
          raw_material_id: ing.raw_material_id,
          code: mat?.code || '',
          name: mat?.name || 'Unknown Material',
          unit: ing.unit || mat?.unit || 'kg',
          typeCode: typeInfo.typeCode,
          isPremix: typeInfo.isPremix,
          baseQty: qtyPer1000,
          qty: qtyPer1000,
          pct: STANDARD_MIX_KG > 0 ? (qtyPer1000 / STANDARD_MIX_KG) * 100 : Number(ing.percentage || 0),
          unitCost,
          changeStatus,
          deltaFromPrev,
        };
      });

      if (!active) return;
      const anyChanged = initialRows.some((r) => r.changeStatus !== 'unchanged');
      setTargetBatchQty(STANDARD_MIX_KG);
      setRows(initialRows);
      setIsFormulaChanged(anyChanged);
      setChangeSummary(
        anyChanged && previousVersion
          ? `Updated from v${previousVersion.version} to v${formulation.version}`
          : ''
      );
      setNotes(formulation.description || '');
    };
    void init();
    return () => {
      active = false;
    };
  }, [open, formulation, ingredients, previousVersion]);

  const scaleBatch = (newQty: number) => {
    const safeQty = Math.max(0, newQty);
    setTargetBatchQty(safeQty);
    const factor = safeQty / STANDARD_MIX_KG;
    setRows((prev) => {
      const scaled = prev.map((r) => ({
        ...r,
        qty: Math.round(r.baseQty * factor * 1000) / 1000,
      }));
      const total = scaled.reduce((s, r) => s + r.qty, 0);
      return scaled.map((r) => ({ ...r, pct: total > 0 ? (r.qty / total) * 100 : 0 }));
    });
  };

  const updateRowQty = (idx: number, val: number) => {
    setRows((prev) => {
      const next = prev.map((r, i) =>
        i === idx
          ? {
              ...r,
              qty: Math.max(0, val),
              changeStatus: Math.abs(val - r.baseQty * (targetBatchQty / STANDARD_MIX_KG)) > 0.01 ? ('modified' as const) : r.changeStatus,
            }
          : r
      );
      const total = next.reduce((s, r) => s + r.qty, 0);
      setTargetBatchQty(Math.round(total * 1000) / 1000);
      return next.map((r) => ({ ...r, pct: total > 0 ? (r.qty / total) * 100 : 0 }));
    });
    setIsFormulaChanged(true);
    if (!changeSummary) setChangeSummary('Quantity adjusted on Production Notice');
  };

  const totals = useMemo(() => {
    const totalQty = rows.reduce((s, r) => s + r.qty, 0);
    const totalCost = rows.reduce((s, r) => s + r.qty * r.unitCost, 0);
    return { totalQty, totalCost };
  }, [rows]);

  async function issueAndPrint() {
    if (totals.totalQty <= 0) return toast.error('Batch quantity must be greater than 0');
    setSaving(true);
    try {
      const year = new Date().getFullYear();
      const { data: latest } = await supabase
        .from('formula_production_notices')
        .select('serial_number')
        .like('serial_number', `PN-${year}-%`)
        .order('serial_number', { ascending: false })
        .limit(1)
        .maybeSingle();

      let nextNum = 1;
      if (latest?.serial_number) {
        const parts = latest.serial_number.split('-');
        const parsed = parseInt(parts[2] || '0', 10);
        if (Number.isFinite(parsed)) nextNum = parsed + 1;
      }
      const serialNumber = `PN-${year}-${String(nextNum).padStart(4, '0')}`;

      const payload = {
        serial_number: serialNumber,
        formulation_id: formulation.id,
        formulation_code: formulation.code,
        formulation_name: formulation.name,
        version: formulation.version,
        previous_version: previousVersion?.version || null,
        is_formula_changed: isFormulaChanged,
        change_summary: changeSummary.trim() || null,
        target_batch_qty: totals.totalQty,
        batch_unit: formulation.batch_unit || 'kg',
        estimated_batch_cost: Math.round(totals.totalCost * 100) / 100,
        notes: notes.trim() || null,
        ingredients_snapshot: rows,
        issued_by: issuedById || null,
        issued_by_name: issuedByName,
      };

      const { data: inserted, error } = await supabase
        .from('formula_production_notices')
        .insert(payload)
        .select('*')
        .single();

      if (error) throw error;
      toast.success(`Issued Production Notice ${serialNumber}`);
      onNoticeIssued?.();
      printProductionNoticeWindow(inserted as ProductionNoticeRecord, formulation, {
        baggedOff: baggedOff.trim(),
        producedBy: producedBy.trim(),
        batchNumber: batchNumber.trim(),
        mfpNumber: mfpNumber.trim(),
        totalMixCols: Math.max(15, Math.ceil(targetBatchQty / STANDARD_MIX_KG)) + extraMixCols,
      });
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to issue Production Notice');
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  const nowDate = new Date();
  const fullDayLabel = nowDate.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  const cleanFormulationName = String(formulation.name || '').replace(/\s*\b\d+\s*kg\b/gi, '').trim() || formulation.name;
  const mixCountDisplay = Number((targetBatchQty / STANDARD_MIX_KG).toFixed(3));
  const activeMixCols = Math.max(1, Math.ceil(targetBatchQty / STANDARD_MIX_KG));
  const displayMixCols = Math.max(15, activeMixCols) + extraMixCols;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-2 sm:p-3 backdrop-blur-xs" onClick={onClose}>
      <div className="flex max-h-[96vh] w-full max-w-[98vw] xl:max-w-[1220px] flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        {/* Crisp Dark Navy Header */}
        <div className="flex items-center justify-between bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-3.5 text-white border-b-2 border-[#f39200]">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-extrabold tracking-tight text-white">
              {cleanFormulationName}
            </h2>
            <span className="rounded-full bg-teal-500/20 border border-teal-400/30 px-2.5 py-0.5 font-mono text-[11px] font-bold text-teal-200">
              {mixCountDisplay} Mix{mixCountDisplay === 1 ? '' : 'es'} ({targetBatchQty.toLocaleString()} kg)
            </span>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg bg-white/10 p-1.5 transition-colors hover:bg-rose-500/80">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 space-y-3 bg-slate-100/70">
          {/* Smart Controls Strip */}
          {(() => {
            const bagMatch = String(formulation.name || '').match(/(\d+)\s*kg/i) || String(formulation.code || '').match(/(\d+)$/);
            const inferredBagKg = bagMatch ? Math.max(1, Number(bagMatch[1])) : 50;
            const estBags = Math.round((targetBatchQty / inferredBagKg) * 10) / 10;
            const completedMixCount = Array.from({ length: activeMixCols }, (_, i) => Boolean(checkedMixes[i])).filter(Boolean).length;
            return (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 shadow-2xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Target Batch</span>
                    <div className="inline-flex items-center overflow-hidden rounded-lg border border-slate-300 bg-white">
                      <button
                        type="button"
                        onClick={() => scaleBatch(Math.max(STANDARD_MIX_KG, targetBatchQty - STANDARD_MIX_KG))}
                        className="px-2.5 py-1 text-xs font-extrabold text-slate-600 hover:bg-slate-100"
                        title="Minus 1 Mix (-1,000 kg)"
                      >
                        −
                      </button>
                      <input
                        type="number"
                        min={1}
                        step="any"
                        value={targetBatchQty}
                        onChange={(e) => scaleBatch(Number(e.target.value) || 0)}
                        className="w-20 border-x border-slate-200 px-2 py-1 text-center font-mono text-xs font-extrabold text-slate-900 focus:bg-teal-50/40 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => scaleBatch(targetBatchQty + STANDARD_MIX_KG)}
                        className="px-2.5 py-1 text-xs font-extrabold text-slate-600 hover:bg-slate-100"
                        title="Plus 1 Mix (+1,000 kg)"
                      >
                        +
                      </button>
                    </div>
                    <span className="text-xs font-semibold text-slate-500">kg</span>

                    <div className="flex items-center gap-1 pl-1">
                      {PRESET_BATCHES.map((q) => (
                        <button
                          key={q}
                          type="button"
                          onClick={() => scaleBatch(q)}
                          className={`rounded-md px-2 py-1 text-[11px] font-bold transition-all ${
                            targetBatchQty === q
                              ? 'bg-[#0a1829] text-white shadow-2xs'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {q / STANDARD_MIX_KG}×
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          scaleBatch(STANDARD_MIX_KG);
                          setCheckedMixes({});
                          setExtraMixCols(0);
                        }}
                        className="inline-flex items-center rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                        title="Reset to 1,000 kg (1 Mix)"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-teal-50 border border-teal-200 px-2.5 py-0.5 font-mono text-[11px] font-bold text-teal-800">
                      ≈ {estBags.toLocaleString()} × {inferredBagKg}kg bags
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <label className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold cursor-pointer transition-colors ${
                      isFormulaChanged ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}>
                      <input
                        type="checkbox"
                        checked={isFormulaChanged}
                        onChange={(e) => setIsFormulaChanged(e.target.checked)}
                        className="rounded text-amber-600"
                      />
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                      Formula Changed
                    </label>
                    {isFormulaChanged && (
                      <input
                        type="text"
                        value={changeSummary}
                        onChange={(e) => setChangeSummary(e.target.value)}
                        placeholder="Change reason..."
                        className="w-40 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs text-slate-800 focus:border-amber-500 focus:outline-none"
                      />
                    )}
                    <input
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Floor notes (optional)..."
                      className="w-40 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-800 focus:border-teal-600 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Modern Production Notice Sheet Card */}
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  {/* Date & Mix Progress Bar */}
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
                    <span className="text-sm font-bold text-slate-800">{fullDayLabel}</span>
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="rounded-md bg-slate-100 border border-slate-200 px-2.5 py-0.5 font-mono font-bold text-slate-700">
                        1 Mix = 1,000 kg
                      </span>
                      <span className="rounded-md bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 font-mono font-bold text-emerald-800">
                        {completedMixCount} / {activeMixCols} Mix{activeMixCols === 1 ? '' : 'es'} Ticked
                      </span>
                      <button
                        type="button"
                        onClick={() => scaleBatch(targetBatchQty + STANDARD_MIX_KG)}
                        className="rounded-md border border-teal-300 bg-teal-50 px-2.5 py-0.5 font-bold text-teal-800 hover:bg-teal-100 transition-colors"
                        title="Add 1 more 1,000 kg mix (expands columns automatically past 15, 50, etc.)"
                      >
                        + Add Mix
                      </button>
                      <button
                        type="button"
                        onClick={() => scaleBatch(targetBatchQty + STANDARD_MIX_KG * 5)}
                        className="rounded-md border border-slate-300 bg-white px-2 py-0.5 font-bold text-slate-700 hover:bg-slate-100 transition-colors"
                        title="Add 5 mixes (+5,000 kg)"
                      >
                        +5 Mixes
                      </button>
                    </div>
                  </div>

                  {/* Interactive Specification Grid (Mix 1–15) */}
                  <div className="overflow-x-auto rounded-lg border border-slate-300 shadow-2xs">
                    <table className={`border-collapse text-[11px] ${displayMixCols > 15 ? 'w-max min-w-full' : 'w-full table-fixed'}`}>
                      <thead>
                        <tr className="bg-[#0a1829] text-[10px] font-extrabold uppercase tracking-wider text-slate-100">
                          <th className="border-b border-r border-slate-700 px-2.5 py-2.5 text-left w-[74px]">Code</th>
                          <th className="border-b border-r border-slate-700 px-3 py-2.5 text-left w-[195px]">Ingredient</th>
                          <th className="border-b border-r border-slate-700 px-2.5 py-2.5 text-right w-[70px]">KG/Mix</th>
                          {Array.from({ length: displayMixCols }, (_, i) => {
                            const isActive = i < activeMixCols;
                            const isDone = Boolean(checkedMixes[i]);
                            return (
                              <th
                                key={i}
                                onClick={() => isActive && setCheckedMixes((prev) => ({ ...prev, [i]: !prev[i] }))}
                                className={`border-b border-r border-slate-700 px-0.5 py-2.5 text-center w-[28px] font-mono select-none transition-colors ${
                                  isActive
                                    ? isDone
                                      ? 'cursor-pointer bg-emerald-600 text-white'
                                      : 'cursor-pointer bg-teal-700 text-white hover:bg-teal-600'
                                    : 'bg-[#0d2137] text-slate-500'
                                }`}
                                title={isActive ? `Click to toggle Mix ${i + 1} completed` : undefined}
                              >
                                {i === 0 ? 'M1' : i + 1}
                              </th>
                            );
                          })}
                          <th className="border-b border-slate-700 px-2.5 py-2.5 text-right w-[90px] bg-[#0a1829]">Totals (kg)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {rows.map((r, idx) => (
                          <tr key={r.raw_material_id} className={r.isPremix ? 'bg-amber-50/35 hover:bg-amber-50/60' : 'odd:bg-white even:bg-slate-50/40 hover:bg-teal-50/20'}>
                            <td className="border-r border-slate-200 px-2 py-1.5 font-mono text-[10px] font-semibold text-slate-500 truncate">{r.code}</td>
                            <td className="border-r border-slate-200 px-2.5 py-1.5 font-semibold text-slate-900 truncate" title={r.name}>
                              <span>{r.name}</span>
                              {r.changeStatus === 'added' && (
                                <span className="ml-1.5 rounded bg-emerald-100 px-1 py-0.5 text-[9px] font-extrabold text-emerald-800">NEW</span>
                              )}
                              {r.changeStatus === 'modified' && (
                                <span className="ml-1.5 rounded bg-amber-100 px-1 py-0.5 text-[9px] font-extrabold text-amber-800">CHG</span>
                              )}
                            </td>
                            <td className="border-r border-slate-200 px-2 py-1.5 text-right font-mono font-bold text-slate-700">
                              {Number(r.baseQty.toFixed(3))}
                            </td>
                            {Array.from({ length: displayMixCols }, (_, i) => {
                              const isActive = i < activeMixCols;
                              const isDone = Boolean(checkedMixes[i]);
                              return (
                                <td
                                  key={i}
                                  onClick={() => isActive && setCheckedMixes((prev) => ({ ...prev, [i]: !prev[i] }))}
                                  className={`border-r border-slate-200 text-center align-middle transition-colors ${
                                    isActive
                                      ? isDone
                                        ? 'cursor-pointer bg-emerald-50/80 text-emerald-700 font-black'
                                        : 'cursor-pointer bg-white hover:bg-teal-50/40'
                                      : 'bg-slate-50/70'
                                  }`}
                                >
                                  {isActive && (
                                    isDone
                                      ? <span className="text-[11px] font-black text-emerald-600">✓</span>
                                      : <span className="inline-block h-3 w-3 rounded-[2px] border border-slate-300" />
                                  )}
                                </td>
                              );
                            })}
                            <td className="px-1.5 py-1 text-right bg-slate-50/60">
                              <input
                                type="number"
                                min={0}
                                step="0.001"
                                value={Number(r.qty.toFixed(3))}
                                onChange={(e) => updateRowQty(idx, Number(e.target.value) || 0)}
                                className="w-full rounded border border-transparent bg-transparent px-1.5 py-0.5 text-right font-mono text-[11px] font-extrabold text-slate-900 hover:border-slate-300 hover:bg-white focus:border-teal-600 focus:bg-white focus:outline-none"
                              />
                            </td>
                          </tr>
                        ))}

                        {/* TOTAL Row */}
                        <tr className="border-t-2 border-slate-800 bg-slate-100 font-mono font-extrabold text-slate-900">
                          <td colSpan={2} className="border-r border-slate-300 px-2.5 py-2 uppercase tracking-wide">TOTAL</td>
                          <td className="border-r border-slate-300 px-2 py-2 text-right">
                            {rows.reduce((s, r) => s + r.baseQty, 0).toFixed(2)}
                          </td>
                          {Array.from({ length: displayMixCols }, (_, i) => (
                            <td key={i} className={`border-r border-slate-300 ${i < activeMixCols && checkedMixes[i] ? 'bg-emerald-100/60' : ''}`} />
                          ))}
                          <td className="px-2 py-2 text-right text-teal-800">
                            {totals.totalQty.toLocaleString(undefined, { maximumFractionDigits: 3 })}
                          </td>
                        </tr>

                        {/* Interactive BATCH COMPLETED Tick Row */}
                        <tr className="border-t border-slate-300 bg-amber-50/80 font-bold text-slate-900">
                          <td colSpan={3} className="border-r border-slate-300 px-2.5 py-2 text-[10px] uppercase tracking-wider text-amber-950">
                            BATCH COMPLETED (CLICK TO TICK)
                          </td>
                          {Array.from({ length: displayMixCols }, (_, i) => {
                            const isActive = i < activeMixCols;
                            const isChecked = Boolean(checkedMixes[i]);
                            return (
                              <td
                                key={i}
                                className={`border-r border-slate-300 text-center align-middle ${
                                  isActive ? (isChecked ? 'bg-emerald-50' : 'bg-amber-50/90') : 'bg-slate-100/70'
                                }`}
                              >
                                {isActive && (
                                  <button
                                    type="button"
                                    onClick={() => setCheckedMixes((prev) => ({ ...prev, [i]: !prev[i] }))}
                                    className={`inline-flex h-4 w-4 items-center justify-center rounded border-2 text-[10px] font-black transition-all ${
                                      isChecked
                                        ? 'border-emerald-700 bg-emerald-600 text-white scale-105'
                                        : 'border-slate-700 bg-white text-transparent hover:border-teal-600'
                                    }`}
                                    title={`Mark Mix ${i + 1} completed`}
                                  >
                                    ✓
                                  </button>
                                )}
                              </td>
                            );
                          })}
                          <td className="px-2 py-1.5 text-center font-mono text-[10px] font-extrabold text-emerald-800">
                            {completedMixCount}/{activeMixCols} done
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  {/* Compact Editable Floor Sign-Off Strip */}
                  <div className="mt-3.5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-[11px] text-slate-600 items-center">
                    <div className="truncate">
                      <span className="block text-[9px] font-bold uppercase tracking-wider text-slate-400">Product</span>
                      <strong className="text-xs font-extrabold text-slate-900" title={cleanFormulationName}>{cleanFormulationName}</strong>
                    </div>
                    <div>
                      <label className="block text-[9px] font-bold uppercase tracking-wider text-slate-400">Bagged Off</label>
                      <input
                        type="text"
                        value={baggedOff}
                        onChange={(e) => setBaggedOff(e.target.value)}
                        placeholder={`${estBags}×${inferredBagKg}kg`}
                        className="mt-0.5 w-full rounded-md border border-slate-200 bg-slate-50/70 px-2 py-1 text-[11px] font-semibold text-slate-900 focus:border-teal-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[9px] font-bold uppercase tracking-wider text-slate-400">Produced By</label>
                      <input
                        type="text"
                        value={producedBy}
                        onChange={(e) => setProducedBy(e.target.value)}
                        placeholder="Operator name"
                        className="mt-0.5 w-full rounded-md border border-slate-200 bg-slate-50/70 px-2 py-1 text-[11px] font-semibold text-slate-900 focus:border-teal-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[9px] font-bold uppercase tracking-wider text-slate-400">Batch No</label>
                      <input
                        type="text"
                        value={batchNumber}
                        onChange={(e) => setBatchNumber(e.target.value)}
                        placeholder="Batch #"
                        className="mt-0.5 w-full rounded-md border border-slate-200 bg-slate-50/70 px-2 py-1 font-mono text-[11px] font-semibold text-slate-900 focus:border-teal-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[9px] font-bold uppercase tracking-wider text-slate-400">MFP No</label>
                      <input
                        type="text"
                        value={mfpNumber}
                        onChange={(e) => setMfpNumber(e.target.value)}
                        placeholder="e.g. MFP011116"
                        className="mt-0.5 w-full rounded-md border border-slate-200 bg-slate-50/70 px-2 py-1 font-mono text-[11px] font-semibold text-slate-900 focus:border-teal-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <span className="block text-[9px] font-bold uppercase tracking-wider text-slate-400">Signature</span>
                      <span className="mt-2.5 block border-b border-dotted border-slate-400 text-[10px] text-slate-400">Sign on print</span>
                    </div>
                  </div>
                </div>
              </>
            );
          })()}
        </div>

        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <FileText className="h-4 w-4 text-teal-600" />
            <span>Assigns next incremental serial (<span className="font-mono font-bold">PN-{new Date().getFullYear()}-XXXX</span>) and saves audit copy</span>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100">
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={issueAndPrint}
              className="inline-flex items-center gap-2 rounded-lg bg-[#f39200] px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-[#d98100] disabled:opacity-60"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
              Save &amp; Print Notice
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
