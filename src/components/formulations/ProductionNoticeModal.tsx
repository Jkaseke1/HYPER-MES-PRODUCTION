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

const PRESET_BATCHES = [1000, 2000, 2500, 3500, 5000];

export function printProductionNoticeWindow(notice: ProductionNoticeRecord, formulation?: Formulation | null) {
  const bulkRows = (notice.ingredients_snapshot || []).filter((r) => !r.isPremix && r.changeStatus !== 'removed');
  const microRows = (notice.ingredients_snapshot || []).filter((r) => r.isPremix && r.changeStatus !== 'removed');
  const removedRows = (notice.ingredients_snapshot || []).filter((r) => r.changeStatus === 'removed');
  const costPerTonne = notice.target_batch_qty > 0 ? (notice.estimated_batch_cost / notice.target_batch_qty) * 1000 : 0;

  const renderRows = (rows: NoticeIngredientRow[]) =>
    rows
      .map((r, idx) => {
        const badge =
          r.changeStatus === 'added'
            ? '<span style="background:#dcfce7;color:#166534;padding:1px 5px;border-radius:4px;font-size:10px;font-weight:700;">NEW</span>'
            : r.changeStatus === 'modified'
            ? `<span style="background:#fef3c7;color:#92400e;padding:1px 5px;border-radius:4px;font-size:10px;font-weight:700;">CHANGED (${r.deltaFromPrev >= 0 ? '+' : ''}${r.deltaFromPrev.toFixed(2)})</span>`
            : '';
        return `
          <tr>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">${idx + 1}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">${r.code}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-weight:600;">${r.name} ${badge}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:center;">${r.typeCode}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-family:monospace;font-weight:700;">${r.qty.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 })}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">${r.unit}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-family:monospace;">${r.pct.toFixed(2)}%</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;width:90px;"></td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;width:65px;"></td>
          </tr>`;
      })
      .join('');

  const html = `<!doctype html>
<html>
<head>
  <title>Production Notice ${notice.serial_number}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; margin: 24px; font-size: 12px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #0a1829; padding-bottom: 12px; margin-bottom: 14px; }
    .serial { font-family: monospace; font-size: 20px; font-weight: 800; color: #0a1829; background: #f1f5f9; padding: 6px 12px; border: 1.5px solid #0a1829; border-radius: 6px; }
    .alert { background: #fef3c7; border: 1.5px solid #d97706; color: #78350f; padding: 10px 12px; border-radius: 6px; margin-bottom: 14px; font-weight: 600; }
    .meta { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 14px; }
    .meta-box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; }
    .meta-label { font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700; }
    .meta-val { font-size: 14px; font-weight: 800; margin-top: 2px; }
    h3 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; background: #0a1829; color: #fff; padding: 6px 10px; margin: 14px 0 0; border-radius: 4px 4px 0 0; }
    table { width: 100%; border-collapse: collapse; border: 1px solid #cbd5e1; }
    th { background: #f8fafc; text-align: left; font-size: 10px; text-transform: uppercase; color: #475569; padding: 6px 8px; border-bottom: 1px solid #cbd5e1; }
    .signoff { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 28px; }
    .sig-box { border-top: 1.5px solid #334155; padding-top: 6px; font-size: 11px; color: #475569; }
    @media print { body { margin: 12px; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div style="font-size:11px;font-weight:700;color:#0f766e;text-transform:uppercase;letter-spacing:0.08em;">Hyperfeeds Animal Nutrition · Finance &amp; MD Controlled</div>
      <h1 style="margin:4px 0 2px;font-size:22px;">PRODUCTION NOTICE</h1>
      <div style="color:#475569;">${notice.formulation_name} (<span style="font-family:monospace;font-weight:700;">${notice.formulation_code}</span> · v${notice.version})</div>
    </div>
    <div style="text-align:right;">
      <div class="serial">${notice.serial_number}</div>
      <div style="margin-top:6px;font-size:11px;color:#475569;">Issued: ${new Date(notice.issued_at).toLocaleString()}</div>
      <div style="font-size:11px;color:#475569;">By: <strong>${notice.issued_by_name || 'Finance / MD'}</strong></div>
    </div>
  </div>

  ${
    notice.is_formula_changed
      ? `<div class="alert">⚠ FORMULA CHANGED${notice.previous_version ? ` (v${notice.previous_version} → v${notice.version})` : ''}: ${notice.change_summary || 'Ingredient ratios or batch quantities were updated. Verify dosing on mill floor.'}</div>`
      : ''
  }

  <div class="meta">
    <div class="meta-box"><div class="meta-label">Target Batch Qty</div><div class="meta-val">${notice.target_batch_qty.toLocaleString()} ${notice.batch_unit}</div></div>
    <div class="meta-box"><div class="meta-label">Est. Batch Cost</div><div class="meta-val">$${notice.estimated_batch_cost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div></div>
    <div class="meta-box"><div class="meta-label">Cost / Tonne</div><div class="meta-val">$${costPerTonne.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/t</div></div>
    <div class="meta-box"><div class="meta-label">Target Nutrition</div><div class="meta-val">${formulation ? `CP ${formulation.target_protein}% · Fat ${formulation.target_fat}%` : 'Standard Spec'}</div></div>
  </div>

  ${
    bulkRows.length > 0
      ? `<h3>Section A — Macro / Bulk Silo &amp; Hopper Ingredients (${bulkRows.length})</h3>
         <table>
           <thead><tr><th>#</th><th>Code</th><th>Material</th><th style="text-align:center;">Type</th><th style="text-align:right;">Target Qty</th><th>Unit</th><th style="text-align:right;">%</th><th>Actual Weighed</th><th>Initials</th></tr></thead>
           <tbody>${renderRows(bulkRows)}</tbody>
         </table>`
      : ''
  }

  ${
    microRows.length > 0
      ? `<h3>Section B — Micro-Ingredients &amp; Premix Hand-Add (${microRows.length})</h3>
         <table>
           <thead><tr><th>#</th><th>Code</th><th>Material</th><th style="text-align:center;">Type</th><th style="text-align:right;">Target Qty</th><th>Unit</th><th style="text-align:right;">%</th><th>Actual Weighed</th><th>Initials</th></tr></thead>
           <tbody>${renderRows(microRows)}</tbody>
         </table>`
      : ''
  }

  ${
    removedRows.length > 0
      ? `<div style="margin-top:10px;padding:8px;border:1px solid #fecaca;background:#fef2f2;border-radius:4px;font-size:11px;color:#991b1b;">
           <strong>Removed from previous version:</strong> ${removedRows.map((r) => `${r.name} (${r.code})`).join(', ')}
         </div>`
      : ''
  }

  ${notice.notes ? `<div style="margin-top:12px;padding:8px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;"><strong>Production Notes:</strong> ${notice.notes}</div>` : ''}

  <div class="signoff">
    <div class="sig-box"><strong>Issued By (Finance / MD):</strong><br/>${notice.issued_by_name || ''}</div>
    <div class="sig-box"><strong>Mill Operator (Dosed &amp; Mixed):</strong><br/>Name / Signature / Time</div>
    <div class="sig-box"><strong>Supervisor / QC Verification:</strong><br/>Batch # Assigned: ____________</div>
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
  const baseBatch = Number(formulation.batch_size || 1000) || 1000;
  const [targetBatchQty, setTargetBatchQty] = useState<number>(baseBatch);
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
        for (const p of prevIngs || []) {
          prevMap.set((p as any).raw_material_id, Number((p as any).quantity || 0));
        }
      }

      const initialRows: NoticeIngredientRow[] = ingredients.map((ing) => {
        const mat = ing.raw_materials as any;
        const typeInfo = getIngredientTypeCode(mat?.name || '', mat?.code || '');
        const qty = Number(ing.quantity || 0);
        const prevQty = prevMap.get(ing.raw_material_id);
        let changeStatus: NoticeIngredientRow['changeStatus'] = 'unchanged';
        let deltaFromPrev = 0;
        if (previousVersion) {
          if (prevQty === undefined) {
            changeStatus = 'added';
            deltaFromPrev = qty;
          } else if (Math.abs(qty - prevQty) > 0.001) {
            changeStatus = 'modified';
            deltaFromPrev = qty - prevQty;
          }
        }
        return {
          raw_material_id: ing.raw_material_id,
          code: mat?.code || '',
          name: mat?.name || 'Unknown Material',
          unit: ing.unit || mat?.unit || 'kg',
          typeCode: typeInfo.typeCode,
          isPremix: typeInfo.isPremix,
          baseQty: qty,
          qty,
          pct: Number(ing.percentage || 0),
          unitCost: Number(mat?.cost_per_unit || 0),
          changeStatus,
          deltaFromPrev,
        };
      });

      if (!active) return;
      const anyChanged = initialRows.some((r) => r.changeStatus !== 'unchanged');
      setTargetBatchQty(baseBatch);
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
  }, [open, formulation, ingredients, previousVersion, baseBatch]);

  const scaleBatch = (newQty: number) => {
    const safeQty = Math.max(0, newQty);
    setTargetBatchQty(safeQty);
    const factor = baseBatch > 0 ? safeQty / baseBatch : 1;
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
              changeStatus: Math.abs(val - r.baseQty * (targetBatchQty / baseBatch)) > 0.001 ? ('modified' as const) : r.changeStatus,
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

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded border border-amber-400/50 bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-200">
                Finance &amp; MD Controlled
              </span>
              <span className="text-xs text-teal-300 font-mono font-bold">{formulation.code} · v{formulation.version}</span>
            </div>
            <h2 className="mt-1.5 text-2xl font-extrabold tracking-tight text-white">{formulation.name}</h2>
            <p className="text-xs text-slate-300">Production Notice Builder &amp; Print</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg bg-white/10 p-1.5 hover:bg-rose-500/80">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          <div className="grid gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 md:grid-cols-3">
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500">Target Batch Qty ({formulation.batch_unit || 'kg'})</label>
              <input
                type="number"
                min={1}
                step="any"
                value={targetBatchQty}
                onChange={(e) => scaleBatch(Number(e.target.value) || 0)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm font-bold text-slate-900"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {PRESET_BATCHES.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => scaleBatch(q)}
                    className={`rounded-md px-2 py-1 text-[11px] font-bold ${targetBatchQty === q ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'}`}
                  >
                    {q.toLocaleString()}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => scaleBatch(baseBatch)}
                  className="inline-flex items-center gap-1 rounded-md bg-white border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                >
                  <RotateCcw className="h-3 w-3" /> Reset
                </button>
              </div>
            </div>

            <div className="md:col-span-2 space-y-2">
              <div className="flex items-center justify-between">
                <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isFormulaChanged}
                    onChange={(e) => setIsFormulaChanged(e.target.checked)}
                    className="rounded text-amber-600"
                  />
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  Flag as &ldquo;Formula Changed&rdquo; on printed notice
                </label>
                <span className="font-mono text-xs font-bold text-teal-700">
                  Est. Batch Cost: ${totals.totalCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
              <input
                type="text"
                value={changeSummary}
                onChange={(e) => setChangeSummary(e.target.value)}
                placeholder="Reason / summary of formula change (printed on notice alert banner)..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800"
              />
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Mill floor production notes (optional)..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800"
              />
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3 py-2 text-left">Material</th>
                  <th className="px-2 py-2 text-center">Type</th>
                  <th className="px-3 py-2 text-right">Edit Qty ({formulation.batch_unit || 'kg'})</th>
                  <th className="px-3 py-2 text-right">%</th>
                  <th className="px-3 py-2 text-right">Cost ($)</th>
                  <th className="px-3 py-2 text-center">Change Flag</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r, idx) => (
                  <tr key={r.raw_material_id} className={r.isPremix ? 'bg-amber-50/40' : ''}>
                    <td className="px-3 py-2">
                      <span className="font-semibold text-slate-900">{r.name}</span>
                      <span className="ml-2 font-mono text-[10px] text-slate-400">{r.code}</span>
                    </td>
                    <td className="px-2 py-2 text-center font-mono font-bold text-slate-600">{r.typeCode}</td>
                    <td className="px-3 py-1.5 text-right">
                      <input
                        type="number"
                        min={0}
                        step="0.001"
                        value={Number(r.qty.toFixed(3))}
                        onChange={(e) => updateRowQty(idx, Number(e.target.value) || 0)}
                        className="w-28 rounded border border-slate-300 px-2 py-1 text-right font-mono font-bold text-slate-900"
                      />
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-slate-600">{r.pct.toFixed(2)}%</td>
                    <td className="px-3 py-2 text-right font-mono text-slate-700">${(r.qty * r.unitCost).toFixed(2)}</td>
                    <td className="px-3 py-2 text-center">
                      {r.changeStatus === 'added' && <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">NEW</span>}
                      {r.changeStatus === 'modified' && <span className="rounded bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">CHANGED</span>}
                      {r.changeStatus === 'unchanged' && <span className="text-slate-400">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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
