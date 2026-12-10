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

export function printProductionNoticeWindow(notice: ProductionNoticeRecord, formulation?: Formulation | null) {
  const activeRows = (notice.ingredients_snapshot || []).filter((r) => r.changeStatus !== 'removed');
  const removedRows = (notice.ingredients_snapshot || []).filter((r) => r.changeStatus === 'removed');
  const perMixTotal = activeRows.reduce((s, r) => s + Number(r.baseQty || 0), 0) || 1000;
  const mixCount = perMixTotal > 0 ? notice.target_batch_qty / perMixTotal : 1;
  const activeMixCols = Math.min(15, Math.max(1, Math.ceil(mixCount)));
  const mixHeaders = Array.from({ length: 15 }, (_, i) => {
    const isActive = i < activeMixCols;
    return `<th style="text-align:center;width:28px;${isActive ? 'background:#e2e8f0;color:#0f172a;' : 'background:#f8fafc;color:#94a3b8;'}">${i === 0 ? 'Mix 1' : i + 1}</th>`;
  }).join('');
  const mixCells = Array.from({ length: 15 }, (_, i) => {
    const isActive = i < activeMixCols;
    return `<td style="border:1px solid #475569;height:21px;text-align:center;vertical-align:middle;${isActive ? 'background:#ffffff;' : 'background:#f8fafc;'}">${isActive ? '<span style="display:inline-block;width:10px;height:10px;border:1px solid #94a3b8;border-radius:1px;"></span>' : ''}</td>`;
  }).join('');
  const batchCompletedCells = Array.from({ length: 15 }, (_, i) => {
    const isActive = i < activeMixCols;
    return `<td style="border:1.5px solid #0f172a;height:24px;text-align:center;vertical-align:middle;${isActive ? 'background:#fefce8;' : 'background:#f8fafc;'}">${isActive ? '<span style="display:inline-block;width:13px;height:13px;border:1.5px solid #0f172a;border-radius:2px;background:#fff;"></span>' : ''}</td>`;
  }).join('');

  const renderRows = (rows: NoticeIngredientRow[]) =>
    rows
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

  const issueDate = new Date(notice.issued_at);
  const specDateStr = issueDate.toLocaleDateString('en-GB');
  const dayDateStr = issueDate.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  const emptySpecCells = Array.from({ length: 16 }, () => `<td style="border:1px solid #475569;"></td>`).join('');

  const html = `<!doctype html>
<html>
<head>
  <title>Production Notice ${notice.serial_number}</title>
  <style>
    @page { size: A4 landscape; margin: 9mm; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; margin: 0; font-size: 11px; }
    .topbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
    .serial { font-family: monospace; font-size: 15px; font-weight: 800; border: 2px solid #0f172a; padding: 3px 10px; border-radius: 4px; background: #f1f5f9; }
    .alert { background: #fef3c7; border: 1.5px solid #d97706; color: #78350f; padding: 5px 10px; border-radius: 4px; margin-bottom: 6px; font-weight: 700; font-size: 11px; }
    table { width: 100%; border-collapse: collapse; }
    th { background: #e2e8f0; border: 1px solid #475569; padding: 4px 4px; font-size: 10px; font-weight: 700; }
    .spec-row td { border: 1px solid #475569; padding: 4px 6px; font-weight: 700; font-size: 11px; height: 18px; }
    .batch-row td { border: 1.5px solid #0f172a; padding: 4px 6px; font-weight: 800; font-size: 10px; background: #fefce8; }
    .total-row td { border: 1.5px solid #0f172a; padding: 5px 6px; font-weight: 800; background: #f1f5f9; font-family: monospace; }
    .floor-footer { margin-top: 14px; display: grid; grid-template-columns: 1.2fr 1fr; gap: 24px; font-size: 12px; }
    .line-item { margin-bottom: 8px; }
    .line-blank { display: inline-block; min-width: 240px; border-bottom: 1.5px dotted #334155; padding-left: 6px; font-weight: 700; }
  </style>
</head>
<body>
  <div class="topbar">
    <div>
      <span style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#0f766e;">Hyperfeeds Animal Nutrition · Production Specification</span>
      <span style="margin-left:10px;font-size:13px;font-weight:800;">${notice.formulation_name} (${notice.formulation_code} · v${notice.version})</span>
    </div>
    <div style="display:flex;align-items:center;gap:12px;">
      <span style="font-size:11px;">Mixes: <strong>${Number(mixCount.toFixed(3))}</strong> &nbsp;|&nbsp; Total Target: <strong>${notice.target_batch_qty.toLocaleString()} ${notice.batch_unit}</strong></span>
      <div class="serial">${notice.serial_number}</div>
    </div>
  </div>

  ${
    notice.is_formula_changed
      ? `<div class="alert">⚠ FORMULA CHANGED${notice.previous_version ? ` (v${notice.previous_version} → v${notice.version})` : ''}: ${notice.change_summary || 'Ingredient quantities updated. Verify dosing.'}</div>`
      : ''
  }

  <table>
    <tr class="spec-row" style="background:#f8fafc;">
      <td colspan="2">SPECIFICATION</td>
      <td style="text-align:center;">${specDateStr}</td>
      ${emptySpecCells}
    </tr>
    <tr class="spec-row">
      <td colspan="2" style="font-size:12px;">${notice.formulation_code} — ${notice.formulation_name}</td>
      <td style="text-align:right;font-family:monospace;">Mixes: ${Number(mixCount.toFixed(3))}</td>
      ${emptySpecCells}
    </tr>
    <tr class="spec-row" style="background:#f8fafc;">
      <td colspan="2">${dayDateStr}</td>
      <td style="text-align:right;font-family:monospace;">${notice.target_batch_qty.toLocaleString()} ${notice.batch_unit}</td>
      ${emptySpecCells}
    </tr>
    <thead>
      <tr>
        <th style="text-align:left;width:68px;">Code</th>
        <th style="text-align:left;min-width:170px;">INGREDIENT</th>
        <th style="text-align:right;width:62px;">KG</th>
        ${mixHeaders}
        <th style="text-align:right;width:78px;">Totals</th>
      </tr>
    </thead>
    <tbody>
      ${renderRows(activeRows)}
      <tr class="total-row">
        <td colspan="2">TOTAL</td>
        <td style="text-align:right;">${perMixTotal.toFixed(2)}</td>
        ${Array.from({ length: 15 }, () => `<td style="border:1.5px solid #0f172a;"></td>`).join('')}
        <td style="text-align:right;">${notice.target_batch_qty.toLocaleString(undefined, { maximumFractionDigits: 3 })}</td>
      </tr>
      <tr class="batch-row">
        <td colspan="3" style="text-transform:uppercase;letter-spacing:0.04em;">BATCH COMPLETED (✓)</td>
        ${batchCompletedCells}
        <td style="text-align:center;font-size:9px;color:#475569;">Tick each mix</td>
      </tr>
    </tbody>
  </table>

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
      <div class="line-item">Finished Product: <span class="line-blank">${notice.formulation_code} — ${notice.formulation_name}</span></div>
      <div class="line-item">Bagged Off: <span class="line-blank"></span></div>
      <div class="line-item">Produced by: <span class="line-blank"></span></div>
      <div class="line-item">Batch Number: <span class="line-blank"></span></div>
      <div class="line-item">Signature: <span class="line-blank"></span></div>
    </div>
    <div style="text-align:right;font-size:11px;color:#475569;">
      <div class="line-item" style="color:#0f172a;font-size:12px;">MFP / Order No: <span class="line-blank" style="min-width:160px;">${notice.verification_notes ? notice.verification_notes.replace(/^Completed on\s+/i, '') : ''}</span></div>
      <div>Issued By (Finance / MD): <strong>${notice.issued_by_name || 'Finance / MD'}</strong></div>
      <div style="margin-top:4px;">Serial: <strong>${notice.serial_number}</strong> · Issued: ${issueDate.toLocaleString()}</div>
      ${formulation ? `<div style="margin-top:4px;">Target Spec: CP ${formulation.target_protein}% · Fat ${formulation.target_fat}%</div>` : ''}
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

      // Always normalize 1 Standard Mix to 1,000 kg (Hyperfeeds standard manufacturing batch)
      const rawTotal = ingredients.reduce((s, ing) => s + Number(ing.quantity || 0), 0);
      const scaleTo1000 = rawTotal > 0 ? STANDARD_MIX_KG / rawTotal : 1;

      const initialRows: NoticeIngredientRow[] = ingredients.map((ing) => {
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
      printProductionNoticeWindow(inserted as ProductionNoticeRecord, formulation);
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to issue Production Notice');
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  const nowDate = new Date();
  const specDateLabel = nowDate.toLocaleDateString('en-GB');
  const fullDayLabel = nowDate.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  const mixCountDisplay = Number((targetBatchQty / STANDARD_MIX_KG).toFixed(3));
  const activeMixCols = Math.min(15, Math.max(1, Math.ceil(targetBatchQty / STANDARD_MIX_KG)));

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-xs" onClick={onClose}>
      <div className="flex max-h-[94vh] w-full max-w-[96vw] xl:max-w-[1340px] flex-col overflow-hidden rounded-2xl border border-slate-800 bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded border border-amber-400/50 bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-200">
                Finance &amp; MD Controlled
              </span>
              <span className="text-xs text-teal-300 font-mono font-bold">{formulation.code} · v{formulation.version}</span>
            </div>
            <h2 className="mt-1 text-xl sm:text-2xl font-extrabold tracking-tight text-white">{formulation.name}</h2>
            <p className="text-xs text-slate-300">Production Specification Sheet · 1 Standard Mix = 1,000 kg</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg bg-white/10 p-1.5 hover:bg-rose-500/80">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 bg-slate-50/50">
          {/* Compact Controls Bar */}
          <div className="grid gap-4 rounded-xl border border-slate-200 bg-white p-4 lg:grid-cols-12 shadow-2xs">
            <div className="lg:col-span-5">
              <div className="flex items-center justify-between">
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Target Batch Qty (kg)
                </label>
                <span className="rounded-full bg-teal-100 px-2.5 py-0.5 font-mono text-[11px] font-extrabold text-teal-800">
                  {mixCountDisplay} Mix{mixCountDisplay === 1 ? '' : 'es'}
                </span>
              </div>
              <input
                type="number"
                min={1}
                step="any"
                value={targetBatchQty}
                onChange={(e) => scaleBatch(Number(e.target.value) || 0)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm font-bold text-slate-900 focus:border-teal-600 focus:outline-none"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {PRESET_BATCHES.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => scaleBatch(q)}
                    className={`rounded-md px-2 py-1 text-[11px] font-bold transition-colors ${targetBatchQty === q ? 'bg-slate-900 text-white' : 'bg-slate-50 border border-slate-200 text-slate-600 hover:bg-slate-100'}`}
                  >
                    {q.toLocaleString()} ({q / STANDARD_MIX_KG}×)
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => scaleBatch(STANDARD_MIX_KG)}
                  className="inline-flex items-center gap-1 rounded-md bg-white border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                >
                  <RotateCcw className="h-3 w-3" /> Reset
                </button>
              </div>
            </div>

            <div className="lg:col-span-7 space-y-2">
              <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isFormulaChanged}
                  onChange={(e) => setIsFormulaChanged(e.target.checked)}
                  className="rounded text-amber-600"
                />
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                Flag as &ldquo;Formula Changed&rdquo; on printed specification sheet
              </label>
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={changeSummary}
                  onChange={(e) => setChangeSummary(e.target.value)}
                  placeholder="Formula change summary (optional)..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-teal-600 focus:outline-none"
                />
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Mill floor notes (optional)..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Exact Manual Specification Sheet Layout (On Screen + Print 1:1) */}
          <div className="rounded-xl border-2 border-slate-300 bg-white p-4 shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <tbody>
                  <tr className="bg-slate-100 font-bold text-slate-800">
                    <td colSpan={2} className="border border-slate-400 px-2.5 py-1.5 uppercase tracking-wide">SPECIFICATION</td>
                    <td className="border border-slate-400 px-2 py-1.5 text-center font-mono">{specDateLabel}</td>
                    {Array.from({ length: 15 }, (_, i) => (
                      <td key={i} className="border border-slate-400" />
                    ))}
                    <td className="border border-slate-400 px-2 py-1.5 text-right font-mono text-[11px] text-teal-800">
                      {mixCountDisplay} Mix{mixCountDisplay === 1 ? '' : 'es'}
                    </td>
                  </tr>
                  <tr className="font-extrabold text-slate-900">
                    <td colSpan={2} className="border border-slate-400 px-2.5 py-1.5 text-sm">
                      {formulation.code} — {formulation.name}
                    </td>
                    <td className="border border-slate-400 px-2 py-1.5 text-right font-mono text-[11px]">1,000 kg / Mix</td>
                    {Array.from({ length: 15 }, (_, i) => (
                      <td key={i} className="border border-slate-400" />
                    ))}
                    <td className="border border-slate-400 px-2 py-1.5 text-right font-mono">
                      {targetBatchQty.toLocaleString()} kg
                    </td>
                  </tr>
                  <tr className="bg-slate-50 font-semibold text-slate-700">
                    <td colSpan={2} className="border border-slate-400 px-2.5 py-1.5">{fullDayLabel}</td>
                    <td className="border border-slate-400 px-2 py-1.5 text-center font-mono text-[10px] text-slate-500">v{formulation.version}</td>
                    {Array.from({ length: 15 }, (_, i) => (
                      <td key={i} className="border border-slate-400" />
                    ))}
                    <td className="border border-slate-400 px-2 py-1.5 text-right font-mono text-[10px] text-slate-500">
                      PN-{nowDate.getFullYear()}-XXXX
                    </td>
                  </tr>
                </tbody>
                <thead>
                  <tr className="bg-slate-200/90 text-[11px] font-extrabold text-slate-800">
                    <th className="border border-slate-500 px-2 py-2 text-left w-20">Code</th>
                    <th className="border border-slate-500 px-2.5 py-2 text-left min-w-[180px]">INGREDIENT</th>
                    <th className="border border-slate-500 px-2 py-2 text-right w-20">KG</th>
                    {Array.from({ length: 15 }, (_, i) => {
                      const isActive = i < activeMixCols;
                      return (
                        <th
                          key={i}
                          className={`border border-slate-500 px-1 py-2 text-center w-8 font-mono ${
                            isActive ? 'bg-teal-100/80 text-teal-950' : 'bg-slate-100 text-slate-400'
                          }`}
                        >
                          {i === 0 ? 'Mix 1' : i + 1}
                        </th>
                      );
                    })}
                    <th className="border border-slate-500 px-2 py-2 text-right w-28">Totals</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, idx) => (
                    <tr key={r.raw_material_id} className={r.isPremix ? 'bg-amber-50/40' : 'hover:bg-slate-50/60'}>
                      <td className="border border-slate-400 px-2 py-1.5 font-mono text-[11px] text-slate-600">{r.code}</td>
                      <td className="border border-slate-400 px-2.5 py-1.5 font-semibold text-slate-900">
                        <span>{r.name}</span>
                        {r.changeStatus === 'added' && (
                          <span className="ml-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-extrabold text-emerald-800">NEW</span>
                        )}
                        {r.changeStatus === 'modified' && (
                          <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-extrabold text-amber-800">CHG</span>
                        )}
                      </td>
                      <td className="border border-slate-400 px-2 py-1.5 text-right font-mono font-bold text-slate-800">
                        {Number(r.baseQty.toFixed(3))}
                      </td>
                      {Array.from({ length: 15 }, (_, i) => {
                        const isActive = i < activeMixCols;
                        return (
                          <td
                            key={i}
                            className={`border border-slate-400 text-center align-middle ${
                              isActive ? 'bg-white' : 'bg-slate-50/70'
                            }`}
                          >
                            {isActive && (
                              <span className="inline-block h-3 w-3 rounded-[2px] border border-slate-400" />
                            )}
                          </td>
                        );
                      })}
                      <td className="border border-slate-400 px-1.5 py-1 text-right bg-slate-50/80">
                        <input
                          type="number"
                          min={0}
                          step="0.001"
                          value={Number(r.qty.toFixed(3))}
                          onChange={(e) => updateRowQty(idx, Number(e.target.value) || 0)}
                          className="w-24 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-right font-mono text-xs font-extrabold text-slate-900 focus:border-teal-600 focus:outline-none"
                        />
                      </td>
                    </tr>
                  ))}

                  {/* TOTAL Row */}
                  <tr className="bg-slate-100 font-mono font-extrabold text-slate-900">
                    <td colSpan={2} className="border-2 border-slate-800 px-2.5 py-2 uppercase">TOTAL</td>
                    <td className="border-2 border-slate-800 px-2 py-2 text-right">
                      {rows.reduce((s, r) => s + r.baseQty, 0).toFixed(2)}
                    </td>
                    {Array.from({ length: 15 }, (_, i) => (
                      <td key={i} className="border-2 border-slate-800" />
                    ))}
                    <td className="border-2 border-slate-800 px-2 py-2 text-right text-teal-800">
                      {totals.totalQty.toLocaleString(undefined, { maximumFractionDigits: 3 })}
                    </td>
                  </tr>

                  {/* BATCH COMPLETED Tick Row */}
                  <tr className="bg-amber-50/90 font-bold text-slate-900">
                    <td colSpan={3} className="border-2 border-slate-800 px-2.5 py-2 text-[11px] uppercase tracking-wider">
                      BATCH COMPLETED (✓)
                    </td>
                    {Array.from({ length: 15 }, (_, i) => {
                      const isActive = i < activeMixCols;
                      return (
                        <td
                          key={i}
                          className={`border-2 border-slate-800 text-center align-middle ${
                            isActive ? 'bg-amber-50' : 'bg-slate-100/70'
                          }`}
                        >
                          {isActive && (
                            <span className="inline-block h-4 w-4 rounded-[2px] border-2 border-slate-800 bg-white" />
                          )}
                        </td>
                      );
                    })}
                    <td className="border-2 border-slate-800 px-2 py-2 text-center text-[10px] font-semibold text-slate-600">
                      Tick each mix
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Floor Sign-Off Footer Preview */}
            <div className="mt-4 grid gap-4 pt-2 sm:grid-cols-2 text-xs text-slate-700">
              <div className="space-y-1.5">
                <div>Finished Product: <span className="inline-block min-w-[200px] border-b border-dotted border-slate-500 font-bold text-slate-900">{formulation.code} — {formulation.name}</span></div>
                <div>Bagged Off: <span className="inline-block min-w-[200px] border-b border-dotted border-slate-500">&nbsp;</span></div>
                <div>Produced by: <span className="inline-block min-w-[200px] border-b border-dotted border-slate-500">&nbsp;</span></div>
                <div>Batch Number: <span className="inline-block min-w-[200px] border-b border-dotted border-slate-500">&nbsp;</span></div>
                <div>Signature: <span className="inline-block min-w-[200px] border-b border-dotted border-slate-500">&nbsp;</span></div>
              </div>
              <div className="flex flex-col justify-between sm:items-end text-slate-500">
                <div className="text-slate-800 font-semibold">
                  MFP / Order No: <span className="inline-block min-w-[140px] border-b border-dotted border-slate-500">&nbsp;</span>
                </div>
                <div className="text-[11px]">
                  Issued By: <strong className="text-slate-700">{issuedByName}</strong>
                </div>
              </div>
            </div>
          </div>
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
