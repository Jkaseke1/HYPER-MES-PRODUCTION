import { FormEvent, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  Loader2,
  Package,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { bagSizeKg, bagsFromKg } from '../../lib/bagUnits';

export interface BranchOption {
  id: string;
  name: string;
  sage_warehouse_code: string | null;
}

export interface FormulaOption {
  id: string;
  code: string;
  name: string;
  sage_code: string | null;
}

export interface DebStockEntry {
  kg: number;
  lastSyncedAt: string | null;
}

export interface DraftReorderLine {
  key: string;
  formulation_id: string;
  qty_bags_raw: string;
}

export interface NonFeedOrderItem {
  id: string;
  category: 'equipment_vet' | 'supplies';
  sage_code: string;
  name: string;
  quantity: number;
  unit: string;
  post_to_sage: boolean;
}

export const NON_FEED_CATALOG: Array<{ sage_code: string; name: string; category: 'equipment_vet' | 'supplies'; unit: string; post_to_sage: boolean }> = [
  // Poultry Equipment (Sage WhseItem = 1)
  { sage_code: 'WF2', name: 'Water Font 2L', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'WF3', name: 'Water Font 3L', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'WF4', name: 'Water Font 4L', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'WF6', name: 'Water Font 6L', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'WF9', name: 'Water Font 9L', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'WF10', name: 'Water Font 10L', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'WF11', name: 'Water Font 11L', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'TF3', name: 'Tube Feeder 3kg', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'TF6', name: 'Tube Feeder 6kg', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'TF8', name: 'Tube Feeder 8kg', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'TF9', name: 'Tube Feeder 9kg', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'TF12', name: 'Tube Feeder 12kg', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  { sage_code: 'LH', name: 'Lamp Holder', category: 'equipment_vet', unit: 'units', post_to_sage: true },
  // Vet Meds & Supplements (Sage WhseItem = 1)
  { sage_code: 'ASHO100', name: 'Ashoxy 20% 100g', category: 'equipment_vet', unit: 'packs', post_to_sage: true },
  { sage_code: 'ASHO25', name: 'Ashoxy 20% 25g', category: 'equipment_vet', unit: 'packs', post_to_sage: true },
  { sage_code: 'ASHOC100', name: 'Ashoxy Chick 100g', category: 'equipment_vet', unit: 'packs', post_to_sage: true },
  { sage_code: 'ASHOE100', name: 'Ashoxy Egg 100g', category: 'equipment_vet', unit: 'packs', post_to_sage: true },
  { sage_code: 'ASHOLA', name: 'Ashoxy 20% LA 100ml', category: 'equipment_vet', unit: 'bottles', post_to_sage: true },
  { sage_code: 'STRESS100', name: 'Stressmix 100g', category: 'equipment_vet', unit: 'packs', post_to_sage: true },
  { sage_code: 'STR100', name: "Irvine's Stressmix 100g", category: 'equipment_vet', unit: 'packs', post_to_sage: true },
  { sage_code: 'STR1000', name: 'Stressmix 1kg', category: 'equipment_vet', unit: 'packs', post_to_sage: true },
  { sage_code: 'STRW100', name: 'Stresswin 100g', category: 'equipment_vet', unit: 'packs', post_to_sage: true },
  // Non-Stock Branch Supplies & Stationery (D-Note Only)
  { sage_code: '', name: 'Infrared Light', category: 'supplies', unit: 'units', post_to_sage: false },
  { sage_code: '', name: 'Analysis Book', category: 'supplies', unit: 'books', post_to_sage: false },
  { sage_code: '', name: 'Blue Receipt Book', category: 'supplies', unit: 'books', post_to_sage: false },
  { sage_code: '', name: 'Manual Invoice Book', category: 'supplies', unit: 'books', post_to_sage: false },
  { sage_code: '', name: 'Pens', category: 'supplies', unit: 'pcs', post_to_sage: false },
  { sage_code: '', name: 'Toilet Cleaner 5L', category: 'supplies', unit: 'bottles', post_to_sage: false },
  { sage_code: '', name: 'Dishwasher 5L', category: 'supplies', unit: 'bottles', post_to_sage: false },
];

export interface ReorderDraftPayload {
  branch_id: string;
  priority: 'normal' | 'urgent' | 'critical';
  needed_by_date: string;
  notes: string;
  items: {
    formulation_id: string;
    code: string;
    name: string;
    bag_size_kg: number;
    qty_bags: number;
    qty_kg: number;
  }[];
  extra_items: NonFeedOrderItem[];
}

interface Props {
  open: boolean;
  onClose: () => void;
  branches: BranchOption[];
  lockedBranchId?: string | null;
  formulas: FormulaOption[];
  debStock: Record<string, DebStockEntry>;
  saving: boolean;
  onSubmit: (payload: ReorderDraftPayload) => Promise<boolean>;
}

const STALE_THRESHOLD_MS = 60 * 60 * 1000; // 60 minutes

export function inferBagKg(name?: string | null, code?: string | null): number {
  const match = String(name || '').match(/(\d+)\s*kg/i) || String(code || '').match(/(\d+)$/);
  return match ? bagSizeKg(match[1], 50) : 50;
}

function makeLine(): DraftReorderLine {
  return { key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, formulation_id: '', qty_bags_raw: '' };
}

export default function NewBranchReorderModal({
  open,
  onClose,
  branches,
  lockedBranchId,
  formulas,
  debStock,
  saving,
  onSubmit,
}: Props) {
  const [branchId, setBranchId] = useState(lockedBranchId || '');
  const effectiveBranchId = lockedBranchId || branchId;
  const [priority, setPriority] = useState<'normal' | 'urgent' | 'critical'>('normal');
  const [neededByDate, setNeededByDate] = useState(() => new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftReorderLine[]>(() => [makeLine()]);
  const [extraLines, setExtraLines] = useState<Array<{ key: string; sage_code: string; name: string; qty_raw: string; unit: string; category: 'equipment_vet' | 'supplies'; post_to_sage: boolean }>>([]);
  const [openPickerKey, setOpenPickerKey] = useState<string | null>(null);
  const [pickerSearch, setPickerSearch] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const formulaById = useMemo(() => new Map(formulas.map((f) => [f.id, f])), [formulas]);

  const duplicateIds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const l of lines) {
      if (!l.formulation_id) continue;
      counts.set(l.formulation_id, (counts.get(l.formulation_id) || 0) + 1);
    }
    return new Set(Array.from(counts.entries()).filter(([, c]) => c > 1).map(([id]) => id));
  }, [lines]);

  const analyzedLines = useMemo(() => {
    const now = Date.now();
    return lines.map((line) => {
      const f = line.formulation_id ? formulaById.get(line.formulation_id) || null : null;
      const packKg = f ? inferBagKg(f.name, f.sage_code || f.code) : 50;
      const raw = line.qty_bags_raw.trim();
      const parsed = raw === '' ? null : Number(raw);
      const isValidWholeBags = parsed !== null && Number.isFinite(parsed) && Number.isInteger(parsed) && parsed > 0;
      const qtyBags = isValidWholeBags ? parsed : 0;
      const qtyKg = qtyBags * packKg;
      const isDuplicate = Boolean(line.formulation_id && duplicateIds.has(line.formulation_id));

      let stockState: 'none' | 'missing' | 'stale' | 'ok' | 'short' = 'none';
      let debBags: number | null = null;
      let syncedLabel: string | null = null;
      if (f) {
        const codeKey = String(f.sage_code || f.code || '').trim().toUpperCase();
        const entry = debStock[codeKey] || debStock[f.id];
        if (!entry || entry.lastSyncedAt == null) {
          stockState = 'missing';
        } else {
          debBags = bagsFromKg(entry.kg, packKg);
          const ageMs = now - new Date(entry.lastSyncedAt).getTime();
          syncedLabel = new Date(entry.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          if (!Number.isFinite(ageMs) || ageMs > STALE_THRESHOLD_MS) {
            stockState = 'stale';
          } else if (qtyBags > 0 && debBags < qtyBags) {
            stockState = 'short';
          } else {
            stockState = 'ok';
          }
        }
      }

      return {
        line,
        formula: f,
        packKg,
        raw,
        isValidWholeBags,
        qtyBags,
        qtyKg,
        isDuplicate,
        stockState,
        debBags,
        syncedLabel,
      };
    });
  }, [lines, formulaById, duplicateIds, debStock]);

  const summary = useMemo(() => {
    let validLines = 0;
    let totalBags = 0;
    let totalKg = 0;
    let okCount = 0;
    let shortCount = 0;
    let unverifiedCount = 0;
    for (const a of analyzedLines) {
      if (a.formula && a.isValidWholeBags) {
        validLines += 1;
        totalBags += a.qtyBags;
        totalKg += a.qtyKg;
        if (a.stockState === 'ok') okCount += 1;
        else if (a.stockState === 'short') shortCount += 1;
        else if (a.stockState === 'missing' || a.stockState === 'stale') unverifiedCount += 1;
      }
    }
    return { validLines, totalBags, totalKg, okCount, shortCount, unverifiedCount };
  }, [analyzedLines]);

  const filteredFormulas = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return formulas;
    // Strip leading zeros on numeric suffixes (e.g. RRG05 -> rrg5, BSC05 -> bsc5) so typing "rrg5" matches "RRG05"
    const stripZeros = (s: string) => s.toLowerCase().replace(/([a-z])0+(\d)/g, '$1$2').replace(/\s+/g, ' ');
    const qNorm = stripZeros(q);
    return formulas.filter((f) => {
      const name = f.name.toLowerCase();
      const code = f.code.toLowerCase();
      const sage = (f.sage_code || '').toLowerCase();
      return (
        name.includes(q) ||
        code.includes(q) ||
        sage.includes(q) ||
        stripZeros(name).includes(qNorm) ||
        stripZeros(code).includes(qNorm) ||
        stripZeros(sage).includes(qNorm)
      );
    });
  }, [formulas, pickerSearch]);

  if (!open) return null;

  const updateLine = (key: string, patch: Partial<DraftReorderLine>) => {
    setValidationError(null);
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const removeLine = (key: string) => {
    setValidationError(null);
    setLines((prev) => (prev.length <= 1 ? [makeLine()] : prev.filter((l) => l.key !== key)));
    if (openPickerKey === key) setOpenPickerKey(null);
  };

  const resetForm = () => {
    setBranchId('');
    setPriority('normal');
    setNeededByDate(new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10));
    setNotes('');
    setLines([makeLine()]);
    setExtraLines([]);
    setOpenPickerKey(null);
    setPickerSearch('');
    setValidationError(null);
  };

  const addExtraLine = () => {
    setValidationError(null);
    setExtraLines((prev) => [
      ...prev,
      {
        key: `ex-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sage_code: '',
        name: '',
        qty_raw: '',
        unit: 'units',
        category: 'supplies',
        post_to_sage: false,
      },
    ]);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    if (!effectiveBranchId) {
      setValidationError('Select a destination branch.');
      return;
    }
    if (duplicateIds.size > 0) {
      setValidationError('Duplicate products detected. Combine or remove duplicate product lines before submitting.');
      return;
    }

    const nonEmpty = analyzedLines.filter((a) => a.line.formulation_id || a.raw !== '');
    const nonEmptyExtras = extraLines.filter((ex) => ex.name.trim() || ex.sage_code.trim() || ex.qty_raw.trim());
    if (nonEmpty.length === 0 && nonEmptyExtras.length === 0) {
      setValidationError('Add at least one finished product or non-feed item before submitting.');
      return;
    }
    for (const a of nonEmpty) {
      if (!a.formula) {
        setValidationError('Every feed line with a quantity must have a product selected.');
        return;
      }
      if (!a.isValidWholeBags) {
        setValidationError(`Enter a positive whole number of bags for ${a.formula.name}.`);
        return;
      }
    }
    const parsedExtras: NonFeedOrderItem[] = [];
    for (const ex of nonEmptyExtras) {
      const label = ex.name.trim() || ex.sage_code.trim();
      const qty = Math.round(Number(ex.qty_raw.trim() || 0));
      if (!label) {
        setValidationError('Enter a name or code for every non-feed item.');
        return;
      }
      if (!Number.isInteger(qty) || qty <= 0) {
        setValidationError(`Enter a positive whole quantity for ${label}.`);
        return;
      }
      parsedExtras.push({
        id: ex.key,
        category: ex.category,
        sage_code: ex.sage_code.trim().toUpperCase(),
        name: label,
        quantity: qty,
        unit: ex.unit.trim() || 'units',
        post_to_sage: Boolean(ex.post_to_sage && ex.sage_code.trim()),
      });
    }

    const ok = await onSubmit({
      branch_id: effectiveBranchId,
      priority,
      needed_by_date: neededByDate,
      notes: notes.trim(),
      items: nonEmpty.map((a) => ({
        formulation_id: a.formula!.id,
        code: a.formula!.sage_code || a.formula!.code,
        name: a.formula!.name,
        bag_size_kg: a.packKg,
        qty_bags: a.qtyBags,
        qty_kg: a.qtyKg,
      })),
      extra_items: parsedExtras,
    });

    if (ok) {
      resetForm();
      onClose();
    } else {
      toast.error('Submission failed — your entries have been preserved so you can retry.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/65 sm:p-4 backdrop-blur-xs"
      onClick={() => !saving && onClose()}
    >
      <div
        className="flex h-[100dvh] w-full flex-col overflow-hidden bg-white sm:h-auto sm:max-h-[90vh] sm:max-w-4xl sm:rounded-2xl sm:border sm:border-slate-700/80 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Navy Header */}
        <div className="flex shrink-0 items-center justify-between border-b-2 border-[#f39200] bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-5 py-3.5 text-white">
          <div className="min-w-0">
            <span className="inline-flex items-center gap-1 rounded-full border border-teal-400/40 bg-teal-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-teal-300">
              Branch Replenishment
            </span>
            <h2 className="mt-1 text-lg font-extrabold tracking-tight text-white">New Branch Reorder</h2>
            <p className="text-xs text-slate-300">Request finished feed from DEB Dispatch with live stock visibility.</p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-lg bg-white/10 p-2 text-slate-200 transition-colors hover:bg-rose-500/80 hover:text-white"
            aria-label="Close dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <form id="new-branch-reorder-form" onSubmit={handleSubmit} className="flex-1 overflow-y-auto bg-slate-50/70 p-4 sm:p-5 space-y-4">
          {validationError && (
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <span>{validationError}</span>
            </div>
          )}

          {/* Section 1: Order Details */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-2">
              <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[#0a1829] text-[10px] font-extrabold text-white">1</span>
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">Order Details</h3>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Destination Branch *
                </label>
                <select
                  required
                  value={effectiveBranchId}
                  disabled={Boolean(lockedBranchId)}
                  onChange={(e) => { setBranchId(e.target.value); setValidationError(null); }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20 focus:outline-none disabled:bg-slate-100 disabled:text-slate-700"
                >
                  <option value="">Select branch...</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.sage_warehouse_code || 'BR'})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Priority
                </label>
                <select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as any)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20 focus:outline-none"
                >
                  <option value="normal">Normal</option>
                  <option value="urgent">Urgent</option>
                  <option value="critical">Critical (Out of Stock)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Needed By
                </label>
                <input
                  type="date"
                  value={neededByDate}
                  onChange={(e) => setNeededByDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20 focus:outline-none"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Delivery Notes / Sundries (Optional)
              </label>
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Agent priority load, route instructions, or non-feed sundries..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20 focus:outline-none"
              />
            </div>
          </section>

          {/* Section 2: Requested Products */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-teal-700 text-[10px] font-extrabold text-white">2</span>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">Requested Products</h3>
              </div>
              <button
                type="button"
                onClick={() => setLines((prev) => [...prev, makeLine()])}
                className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-bold text-white shadow-2xs transition-colors hover:bg-teal-800"
              >
                <Plus className="h-3.5 w-3.5" /> Add Product
              </button>
            </div>

            <div className="space-y-2.5">
              {analyzedLines.map((a, idx) => {
                const isPickerOpen = openPickerKey === a.line.key;
                const invalidQty = a.raw !== '' && !a.isValidWholeBags;

                return (
                  <div
                    key={a.line.key}
                    className={`rounded-xl border p-3 transition-colors ${
                      a.isDuplicate || invalidQty
                        ? 'border-rose-300 bg-rose-50/40'
                        : 'border-slate-200 bg-slate-50/50'
                    }`}
                  >
                    {/* Main Row: Product Picker + Quantity + Remove (never clips on long names!) */}
                    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start">
                      {/* Searchable Product Picker */}
                      <div className="relative min-w-0 flex-1">
                        <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                          Product #{idx + 1} *
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setOpenPickerKey(isPickerOpen ? null : a.line.key);
                            setPickerSearch('');
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg border bg-white px-3 py-2 text-left text-sm transition-colors ${
                            a.isDuplicate
                              ? 'border-rose-400'
                              : isPickerOpen
                                ? 'border-teal-600 ring-2 ring-teal-500/20'
                                : 'border-slate-300 hover:border-slate-400'
                          }`}
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {a.formula ? (
                              <>
                                <span className="font-bold text-slate-900">{a.formula.name}</span>
                                <span className="ml-2 font-mono text-xs text-slate-500">
                                  {a.formula.sage_code || a.formula.code}
                                </span>
                              </>
                            ) : (
                              <span className="text-slate-400">Search by feed name or SKU...</span>
                            )}
                          </span>
                          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                        </button>

                        {isPickerOpen && (
                          <div className="absolute left-0 right-0 z-30 mt-1 overflow-hidden rounded-xl border border-slate-300 bg-white shadow-xl">
                            <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
                              <Search className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                              <input
                                autoFocus
                                value={pickerSearch}
                                onChange={(e) => setPickerSearch(e.target.value)}
                                placeholder="Type product name or SKU (e.g. BSG50, Layer, Calf)..."
                                className="w-full bg-transparent text-xs font-medium text-slate-900 outline-none"
                              />
                              {pickerSearch && (
                                <button type="button" onClick={() => setPickerSearch('')} className="text-slate-400 hover:text-slate-600">
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                            <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
                              {filteredFormulas.length === 0 ? (
                                <div className="px-3 py-6 text-center text-xs text-slate-400">
                                  No finished products match "{pickerSearch}"
                                </div>
                              ) : (
                                filteredFormulas.map((f) => {
                                  const fPack = inferBagKg(f.name, f.sage_code || f.code);
                                  const fCodeKey = String(f.sage_code || f.code || '').trim().toUpperCase();
                                  const entry = debStock[fCodeKey] || debStock[f.id];
                                  const fDebBags = entry ? bagsFromKg(entry.kg, fPack) : null;
                                  const alreadyPicked = lines.some((l) => l.key !== a.line.key && l.formulation_id === f.id);
                                  return (
                                    <button
                                      key={f.id}
                                      type="button"
                                      onClick={() => {
                                        updateLine(a.line.key, { formulation_id: f.id });
                                        setOpenPickerKey(null);
                                        setPickerSearch('');
                                      }}
                                      className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs transition-colors hover:bg-teal-50 ${
                                        a.line.formulation_id === f.id ? 'bg-teal-50/80' : ''
                                      }`}
                                    >
                                      <div className="min-w-0 flex-1">
                                        <p className="truncate font-bold text-slate-900">
                                          {f.name}
                                          {alreadyPicked && (
                                            <span className="ml-1.5 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                                              Already added
                                            </span>
                                          )}
                                        </p>
                                        <p className="font-mono text-[10px] text-slate-500">
                                          {f.sage_code || f.code} · {fPack} kg/bag
                                        </p>
                                      </div>
                                      <div className="shrink-0 text-right font-mono text-[11px]">
                                        {fDebBags !== null ? (
                                          <span className={fDebBags > 0 ? 'font-bold text-teal-700' : 'font-semibold text-amber-700'}>
                                            DEB: {fDebBags.toLocaleString()} bags
                                          </span>
                                        ) : (
                                          <span className="text-slate-400">Stock N/A</span>
                                        )}
                                      </div>
                                    </button>
                                  );
                                })
                              )}
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Quantity (Bags) + Remove Control — fixed shrink-0 so NEVER clipped */}
                      <div className="flex items-end gap-2 shrink-0">
                        <div className="w-32">
                          <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            Qty (Bags) *
                          </label>
                          <input
                            type="number"
                            inputMode="numeric"
                            min={1}
                            step={1}
                            value={a.line.qty_bags_raw}
                            onChange={(e) => updateLine(a.line.key, { qty_bags_raw: e.target.value })}
                            placeholder="e.g. 50"
                            className={`w-full rounded-lg border bg-white px-3 py-2 text-right font-mono text-sm font-extrabold text-slate-900 focus:outline-none focus:ring-2 ${
                              invalidQty
                                ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/20'
                                : 'border-slate-300 focus:border-teal-600 focus:ring-teal-500/20'
                            }`}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => removeLine(a.line.key)}
                          title="Remove product line"
                          aria-label="Remove product line"
                          className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {/* Line Metadata Strip: Pack Size, Calculated Weight, DEB Availability, Validation */}
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-2 text-slate-600">
                        {a.formula && (
                          <span className="rounded bg-white border border-slate-200 px-2 py-0.5 font-mono font-semibold text-slate-700">
                            Pack: {a.packKg} kg/bag
                          </span>
                        )}
                        {a.qtyBags > 0 && (
                          <span className="rounded bg-teal-50 border border-teal-200 px-2 py-0.5 font-mono font-bold text-teal-800">
                            Weight: {a.qtyKg.toLocaleString()} kg ({(a.qtyKg / 1000).toFixed(2)} MT)
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {a.isDuplicate && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 font-bold text-rose-700">
                            <AlertCircle className="h-3 w-3" /> Duplicate product
                          </span>
                        )}
                        {invalidQty && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 font-bold text-rose-700">
                            Whole positive bags required
                          </span>
                        )}
                        {a.stockState === 'ok' && a.debBags !== null && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 font-bold text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" /> DEB Available: {a.debBags.toLocaleString()} bags
                            {a.syncedLabel && <span className="font-normal text-emerald-600">({a.syncedLabel})</span>}
                          </span>
                        )}
                        {a.stockState === 'short' && a.debBags !== null && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 border border-amber-300 px-2 py-0.5 font-bold text-amber-900">
                            <AlertTriangle className="h-3 w-3" /> Confirmed Shortage: DEB has {a.debBags.toLocaleString()} bags (short {(a.qtyBags - a.debBags).toLocaleString()})
                          </span>
                        )}
                        {a.stockState === 'stale' && a.debBags !== null && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 border border-sky-200 px-2 py-0.5 font-semibold text-sky-800">
                            <Clock className="h-3 w-3" /> Stale DEB Snapshot: {a.debBags.toLocaleString()} bags (verify live stock)
                          </span>
                        )}
                        {a.stockState === 'missing' && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 font-semibold text-slate-600">
                            <Clock className="h-3 w-3" /> DEB Stock Data Missing (not confirmed short)
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Section 2B: Non-Feed Items (Equipment, Vet Meds & Branch Supplies) */}
          <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-teal-600 text-[10px] font-extrabold text-white">+</span>
                <div>
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#0a1829]">
                    Non-Feed Items (Equipment, Vet Meds &amp; Branch Supplies)
                  </h3>
                  <p className="text-[10.5px] text-slate-500">
                    Optional — Water fonts, feeders, Ashoxy/Stresspack, lamp holders, books, pens, cleaning supplies.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={addExtraLine}
                className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-bold text-teal-800 hover:bg-teal-100"
              >
                <Plus className="h-3.5 w-3.5" /> Add Non-Feed Item
              </button>
            </div>

            {extraLines.length > 0 && (
              <div className="space-y-2.5">
                <datalist id="non-feed-catalog-list">
                  {NON_FEED_CATALOG.map((c) => (
                    <option key={`${c.sage_code}-${c.name}`} value={c.sage_code ? `${c.sage_code} — ${c.name}` : c.name} />
                  ))}
                </datalist>
                {extraLines.map((ex) => (
                  <div key={ex.key} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                      <div className="sm:col-span-6">
                        <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">
                          Item (Pick Equipment/Vet Code or Type Supply) *
                        </label>
                        <input
                          type="text"
                          list="non-feed-catalog-list"
                          value={ex.sage_code ? `${ex.sage_code} — ${ex.name}` : ex.name}
                          onChange={(e) => {
                            const raw = e.target.value;
                            const matched = NON_FEED_CATALOG.find(
                              (c) =>
                                (c.sage_code && `${c.sage_code} — ${c.name}`.toLowerCase() === raw.trim().toLowerCase()) ||
                                (c.sage_code && c.sage_code.toLowerCase() === raw.trim().toLowerCase()) ||
                                c.name.toLowerCase() === raw.trim().toLowerCase()
                            );
                            setExtraLines((prev) =>
                              prev.map((row) =>
                                row.key !== ex.key
                                  ? row
                                  : matched
                                    ? {
                                        ...row,
                                        sage_code: matched.sage_code,
                                        name: matched.name,
                                        unit: matched.unit,
                                        category: matched.category,
                                        post_to_sage: matched.post_to_sage,
                                      }
                                    : {
                                        ...row,
                                        sage_code: '',
                                        name: raw,
                                        category: 'supplies',
                                        post_to_sage: false,
                                      }
                              )
                            );
                          }}
                          placeholder="e.g. WF3 — Water Font 3L, ASHO100, Analysis Book, Pens..."
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-900 focus:border-teal-600 focus:outline-none"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Qty *</label>
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={ex.qty_raw}
                          onChange={(e) =>
                            setExtraLines((prev) => prev.map((r) => (r.key === ex.key ? { ...r, qty_raw: e.target.value } : r)))
                          }
                          placeholder="e.g. 50"
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-right font-mono text-xs font-extrabold text-slate-900"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Unit</label>
                        <select
                          value={ex.unit}
                          onChange={(e) =>
                            setExtraLines((prev) => prev.map((r) => (r.key === ex.key ? { ...r, unit: e.target.value } : r)))
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-semibold text-slate-800"
                        >
                          <option value="units">units</option>
                          <option value="packs">packs</option>
                          <option value="bottles">bottles</option>
                          <option value="books">books</option>
                          <option value="pcs">pcs</option>
                          <option value="boxes">boxes</option>
                          <option value="5L">5L</option>
                        </select>
                      </div>
                      <div className="sm:col-span-1 flex justify-end">
                        <button
                          type="button"
                          onClick={() => setExtraLines((prev) => prev.filter((r) => r.key !== ex.key))}
                          className="flex h-[34px] w-[34px] items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                          title="Remove non-feed item"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
                      {ex.post_to_sage && ex.sage_code ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 border border-teal-200 px-2 py-0.5 font-bold text-teal-800">
                          Sage Stock IBT ({ex.sage_code} · Units)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 font-semibold text-slate-600">
                          D-Note Only (Non-Stock Branch Supply)
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Section 3: Order Summary */}
          <section className="rounded-xl border border-slate-800 bg-[#0a1829] p-4 text-white">
            <div className="flex items-center gap-2 border-b border-white/10 pb-2 mb-3">
              <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[#f39200] text-[10px] font-extrabold text-white">3</span>
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-200">Order Summary</h3>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Products</p>
                <p className="mt-0.5 font-mono text-lg font-extrabold text-white">{summary.validLines}</p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Bags</p>
                <p className="mt-0.5 font-mono text-lg font-extrabold text-teal-300">{summary.totalBags.toLocaleString()}</p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Weight</p>
                <p className="mt-0.5 font-mono text-lg font-extrabold text-amber-300">
                  {summary.totalKg.toLocaleString()} <span className="text-xs font-semibold">kg</span>
                </p>
                <p className="font-mono text-[10px] text-slate-400">{(summary.totalKg / 1000).toFixed(2)} MT</p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">DEB Stock Check</p>
                <div className="mt-1 space-y-0.5 text-[11px] font-semibold">
                  {summary.okCount > 0 && <p className="text-emerald-300">{summary.okCount} line(s) in stock</p>}
                  {summary.shortCount > 0 && <p className="text-amber-300">{summary.shortCount} confirmed short</p>}
                  {summary.unverifiedCount > 0 && <p className="text-sky-300">{summary.unverifiedCount} stock unverified/stale</p>}
                  {summary.validLines === 0 && <p className="text-slate-400">Add products above</p>}
                </div>
              </div>
            </div>
          </section>
        </form>

        {/* Sticky Visible Action Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-white px-5 py-3.5">
          <p className="hidden sm:block text-xs text-slate-500">
            <Package className="mr-1 inline h-3.5 w-3.5 text-teal-600" />
            {summary.totalBags > 0
              ? `${summary.totalBags.toLocaleString()} bags (${(summary.totalKg / 1000).toFixed(2)} MT) ready to submit`
              : 'Enter products and positive whole bags'}
          </p>
          <div className="flex w-full sm:w-auto items-center justify-end gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="new-branch-reorder-form"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#f39200] px-5 py-2 text-xs font-extrabold text-white shadow-sm transition-colors hover:bg-[#d98100] disabled:opacity-60"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {saving ? 'Submitting...' : 'Submit Branch Reorder'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
