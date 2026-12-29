import { Fragment, useState, useEffect, useMemo, useRef } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Plus, Search, Factory, Calendar, Eye, Check, CheckCircle, CheckCircle2, ArrowRight, Package, Truck, Trash2, X, Loader2, Clock, AlertTriangle, RefreshCw, ChevronDown, ChevronRight, RotateCcw, Wheat, Boxes, Layers } from 'lucide-react';
import { format } from 'date-fns';
import { supabase } from '../lib/supabase';
import { transferSyncStatus } from '../lib/transferSyncStatus';
import { verifiedTransferBalances } from '../lib/transferStockValidation';
import { transferRequestIdentity } from '../lib/transferRequestIdentity';
import { isValidTransferDocumentDate } from '../lib/transferDocumentDate';
import { transferQuantitySummary } from '../lib/transferQuantitySummary';
import { Dialog, DialogContent } from '../components/ui/dialog';
import SearchableSelect from '../components/ui/SearchableSelect';
import StatusBadge from '../components/ui/StatusBadge';
import ApprovalHistory from '../components/approval/ApprovalHistory';
import StockTakeFrozenBanner from '../components/stock/StockTakeFrozenBanner';
import { useAuth } from '../context/AuthContext';
import { canCreateMaterialTransfer } from '../lib/roleAccess';
import { Link, useSearchParams } from 'react-router-dom';

interface MaterialTransfer {
  id: string;
  transfer_number: string;
  raw_material_id: string;
  from_warehouse_id: string;
  to_location: string;
  quantity: number;
  unit: string;
  transfer_date: string;
  requested_by: string;
  approved_by?: string;
  buffer_approved_by?: string;
  buffer_approved_at?: string;
  production_approved_by?: string;
  production_approved_at?: string;
  status: 'pending' | 'in_buffer' | 'approved' | 'in_transit' | 'received' | 'rejected';
  purpose: string;
  production_order_id?: string;
  notes: string;
  rejection_reason?: string;
  reversed_by?: string;
  reversed_at?: string;
  created_at: string;
  raw_materials?: { name: string; code: string; unit: string };
  warehouses?: { name: string };
}

interface SavedTransferRequest {
  id: string;
  transfer_batch_key: string;
  transfer_date: string;
  purpose: string;
  requested_by: string;
  lines: Array<{ raw_material_id: string; quantity: number; unit: string }>;
  status: 'pending' | 'verifying' | 'needs_review' | 'created' | 'cancelled';
  attempt_count: number;
  last_error: string | null;
  created_at: string;
  requester?: { full_name?: string | null; email?: string | null } | null;
}

interface SageTransferSyncLog {
  id: string;
  reference_id: string;
  status: 'success' | 'failed' | 'pending' | 'processing' | 'pending_finance_review' | 'retry';
  message?: string | null;
  error_details?: any;
  sage_response?: any;
  updated_at: string;
  created_at: string;
}

interface MaterialTransferReversal {
  id: string;
  reversal_number: string;
  original_transfer_id: string;
  status: 'pending' | 'processing' | 'posted' | 'failed' | 'cancelled';
  sage_reference: string;
  failure_message?: string | null;
  requested_at?: string | null;
  posted_at?: string | null;
  failed_at?: string | null;
  updated_at?: string | null;
}

interface ReturnOutcome {
  transferId: string;
  tone: 'progress' | 'success' | 'error';
  title: string;
  message: string;
}

function withClientTimeout<T>(operation: PromiseLike<T>, timeoutMs: number, message: string): Promise<T> {
  let timeoutId: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = window.setTimeout(() => reject(new Error(message)), timeoutMs);
  });

  return Promise.race([Promise.resolve(operation), timeout])
    .finally(() => {
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    });
}

function getSageSyncText(log?: SageTransferSyncLog) {
  if (!log) return 'Not queued';
  if (log.status === 'success') return 'Posted to Sage';
  if (log.status === 'failed') return 'Sage failed';
  if (log.status === 'processing') return 'Posting to Sage';
  if (log.status === 'pending') return 'Sage pending';
  return log.status.replace(/_/g, ' ');
}

function getLineSageReference(
  transferNumber?: string | null,
  reversal?: MaterialTransferReversal,
  log?: SageTransferSyncLog,
) {
  return reversal?.sage_reference
    || log?.sage_response?.transfer?.reference
    || transferNumber
    || 'Awaiting Sage reference';
}

function SageSyncBadge({ log }: { log?: SageTransferSyncLog }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!log || !['pending', 'processing', 'retry'].includes(log.status)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, [log?.status]);
  const stage = transferSyncStatus(log, now);
  const tones: Record<string, string> = {
    slate: 'bg-slate-50 text-slate-600 border-slate-200',
    emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    amber: 'bg-amber-50 text-amber-800 border-amber-200',
    rose: 'bg-rose-50 text-rose-700 border-rose-200',
  };
  return <span className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-bold ${tones[stage.tone]}`} title={log?.message || stage.label}>
    {stage.confirmed ? <CheckCircle2 className="h-3 w-3 shrink-0" /> : stage.delayed || log?.status === 'failed' ? <AlertTriangle className="h-3 w-3 shrink-0" /> : <Clock className="h-3 w-3 shrink-0" />}
    {stage.label}
  </span>;
}

function ReturnToRmBadge({ reversal }: { reversal?: MaterialTransferReversal }) {
  if (!reversal) return null;

  const base = 'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold whitespace-nowrap';

  if (reversal.status === 'posted') {
    return (
      <span className={`${base} bg-orange-50 text-orange-700 border-orange-200`} title={reversal.sage_reference}>
        <CheckCircle2 className="w-3 h-3" /> Returned to RM
      </span>
    );
  }

  if (reversal.status === 'failed') {
    return (
      <span className={`${base} bg-red-50 text-red-700 border-red-200`} title={reversal.failure_message || 'The Sage return needs attention.'}>
        <AlertTriangle className="w-3 h-3" /> Return needs attention
      </span>
    );
  }

  if (reversal.status === 'processing') {
    return (
      <span className={`${base} bg-blue-50 text-blue-700 border-blue-200`} title={reversal.sage_reference}>
        <Loader2 className="w-3 h-3 animate-spin" /> Returning to RM
      </span>
    );
  }

  return (
    <span className={`${base} bg-amber-50 text-amber-700 border-amber-200`} title={reversal.sage_reference}>
      <Clock className="w-3 h-3" /> Return queued
    </span>
  );
}

function MaterialTransferStatusBadge({ status, reversal }: { status: string; reversal?: MaterialTransferReversal }) {
  if (status === 'received' && reversal) {
    return <ReturnToRmBadge reversal={reversal} />;
  }

  if (status === 'received') {
    return (
      <span
        title="Physical receipt confirmed in PlantControl. Sage posting is tracked separately."
        className="inline-flex min-h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-orange-200 bg-orange-50 px-2.5 py-1 text-[11px] font-semibold text-[#09072c]"
      >
        <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-orange-600" />
        Received in PD
      </span>
    );
  }

  return (
    <StatusBadge status={status} />
  );
}

function ReturnToRmProgress({ reversal }: { reversal?: MaterialTransferReversal }) {
  if (!reversal) return null;

  const isPosted = reversal.status === 'posted';
  const isProcessing = reversal.status === 'processing';
  const isFailed = reversal.status === 'failed';
  const activeStage = isPosted ? 4 : isProcessing || isFailed ? 3 : 2;
  const stages = [
    { label: 'Requested', detail: 'Return recorded' },
    { label: 'Queued', detail: 'Awaiting Sage' },
    { label: 'Sage posting', detail: 'PD to RM transfer' },
    { label: 'Returned to RM', detail: 'Sage confirmed' },
  ];
  const summary = isPosted
    ? `Sage confirmed this material back in RM${reversal.sage_reference ? ` as ${reversal.sage_reference}` : ''}.`
    : isFailed
      ? reversal.failure_message || 'Sage could not confirm the return. Review the error before retrying.'
      : isProcessing
        ? 'The Sage bridge is posting the PD to RM warehouse transfer now.'
        : 'The return is recorded and waiting for the Sage bridge to collect it.';

  return (
    <section className={`border-l-4 px-4 py-3.5 ${isFailed ? 'border-rose-500 bg-rose-50' : isPosted ? 'border-orange-500 bg-orange-50' : 'border-amber-500 bg-amber-50'}`} aria-label="Return to RM progress">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${isFailed ? 'bg-rose-100 text-rose-700' : 'bg-orange-100 text-orange-700'}`}>
            {isFailed ? <AlertTriangle className="h-4 w-4" /> : isProcessing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
          </span>
          <div>
            <p className="text-sm font-black text-slate-900">Return to RM status</p>
            <p className="mt-0.5 max-w-3xl text-xs leading-5 text-slate-600">{summary}</p>
          </div>
        </div>
        <ReturnToRmBadge reversal={reversal} />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-4">
        {stages.map((stage, index) => {
          const step = index + 1;
          const complete = !isFailed && step < activeStage || isPosted;
          const current = !isFailed && step === activeStage;
          const failed = isFailed && step === activeStage;
          return (
            <div key={stage.label} className="min-w-0">
              <div className="mb-1.5 flex items-center gap-2">
                <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-black ${failed ? 'border-rose-300 bg-rose-100 text-rose-700' : complete ? 'border-orange-300 bg-orange-100 text-orange-700' : current ? 'border-amber-300 bg-amber-100 text-amber-800' : 'border-slate-200 bg-white text-slate-400'}`}>
                  {failed ? '!' : complete ? <CheckCircle2 className="h-3 w-3" /> : step}
                </span>
                <span className={`h-px flex-1 ${step === stages.length ? 'hidden' : complete ? 'bg-orange-300' : 'bg-slate-200'}`} />
              </div>
              <p className={`text-[11px] font-bold ${failed ? 'text-rose-800' : current ? 'text-amber-900' : complete ? 'text-orange-800' : 'text-slate-500'}`}>{stage.label}</p>
              <p className="mt-0.5 text-[10px] text-slate-500">{failed ? 'Needs attention' : stage.detail}</p>
            </div>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-orange-200/70 pt-2 text-[11px] text-slate-600">
        <span><strong className="text-slate-800">Return reference:</strong> {reversal.reversal_number}</span>
        <span><strong className="text-slate-800">Sage reference:</strong> {reversal.sage_reference || 'Awaiting Sage reference'}</span>
      </div>
    </section>
  );
}

function ReturnToRmTimeline({ reversal, originalSageLog }: { reversal?: MaterialTransferReversal; originalSageLog?: SageTransferSyncLog }) {
  if (!reversal) return null;

  const formatTimestamp = (value?: string | null) => value ? format(new Date(value), 'dd MMM yyyy, HH:mm') : 'Awaiting update';
  const base = 'flex gap-3 border-l-2 pl-3.5';

  return (
    <div className="mt-5 border-t border-slate-100 pt-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h4 className="text-xs font-black uppercase tracking-wider text-slate-800">Return to RM</h4>
        <ReturnToRmBadge reversal={reversal} />
      </div>
      <div className="space-y-3">
        <div className={`${base} border-emerald-200`}>
          <CheckCircle2 className="-ml-[1.45rem] mt-0.5 h-4 w-4 shrink-0 rounded-full bg-emerald-50 p-0.5 text-emerald-700" />
          <div className="min-w-0 pb-0.5">
            <p className="text-xs font-bold text-slate-800">Original transfer posted to Sage</p>
            <p className="mt-0.5 text-[11px] text-slate-500">{originalSageLog?.updated_at ? formatTimestamp(originalSageLog.updated_at) : 'Original transfer confirmed'}</p>
          </div>
        </div>
        <div className={`${base} border-orange-200`}>
          <RotateCcw className="-ml-[1.45rem] mt-0.5 h-4 w-4 shrink-0 rounded-full bg-orange-50 p-0.5 text-orange-700" />
          <div className="min-w-0 pb-0.5">
            <p className="text-xs font-bold text-slate-800">Return requested</p>
            <p className="mt-0.5 text-[11px] text-slate-500">{formatTimestamp(reversal.requested_at)} · {reversal.reversal_number}</p>
          </div>
        </div>
        {reversal.status === 'posted' ? (
          <div className={`${base} border-orange-400`}>
            <CheckCircle2 className="-ml-[1.45rem] mt-0.5 h-4 w-4 shrink-0 rounded-full bg-orange-100 p-0.5 text-orange-700" />
            <div className="min-w-0 pb-0.5">
              <p className="text-xs font-bold text-orange-800">Returned to RM</p>
              <p className="mt-0.5 text-[11px] text-slate-500">Sage confirmed · {formatTimestamp(reversal.posted_at)} · {reversal.sage_reference}</p>
            </div>
          </div>
        ) : reversal.status === 'failed' ? (
          <div className={`${base} border-rose-300`}>
            <AlertTriangle className="-ml-[1.45rem] mt-0.5 h-4 w-4 shrink-0 rounded-full bg-rose-50 p-0.5 text-rose-700" />
            <div className="min-w-0 pb-0.5">
              <p className="text-xs font-bold text-rose-800">Return needs attention</p>
              <p className="mt-0.5 text-[11px] text-rose-700">{reversal.failure_message || 'Sage did not confirm the return.'}</p>
            </div>
          </div>
        ) : (
          <div className={`${base} border-amber-300`}>
            {reversal.status === 'processing' ? <Loader2 className="-ml-[1.45rem] mt-0.5 h-4 w-4 shrink-0 animate-spin rounded-full bg-blue-50 p-0.5 text-blue-700" /> : <Clock className="-ml-[1.45rem] mt-0.5 h-4 w-4 shrink-0 rounded-full bg-amber-50 p-0.5 text-amber-700" />}
            <div className="min-w-0 pb-0.5">
              <p className="text-xs font-bold text-slate-800">{reversal.status === 'processing' ? 'Posting return to Sage' : 'Return queued for Sage'}</p>
              <p className="mt-0.5 text-[11px] text-slate-500">Reference {reversal.sage_reference}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function isPackagingMaterial(material: any) {
  const code = String(material.sage_code || material.code || '').trim().toUpperCase();
  const category = String(material.category || '').trim().toLowerCase();
  const description = `${material.code || ''} ${material.sage_code || ''} ${material.name || ''}`.toUpperCase();
  if (code === 'PARA500') return false;
  return category === 'packaging'
    || /^(?:PA|PLD|PGC|PIP|GEP)/.test(code)
    || description.includes('PACKAGING')
    || description.includes('PACKADGING')
    || description.includes('MACRO PACK')
    || description.includes('MACROPACK')
    || description.includes('MAXIPACK');
}

function isMacroPackMaterial(material: any) {
  const description = `${material.code || ''} ${material.sage_code || ''} ${material.name || ''}`.toUpperCase();
  return description.includes('MACRO PACK')
    || description.includes('MACROPACK')
    || description.includes('MAXIPACK');
}

function SageMaterialPicker({
  selectedMaterialId,
  materials,
  rmBalances,
  rmSyncedAt,
  bufferBalances,
  selectedMaterialIds,
  open,
  onOpenChange,
  onSelect,
}: {
  selectedMaterialId: string;
  materials: any[];
  rmBalances: Record<string, number>;
  rmSyncedAt: Record<string, string | null>;
  bufferBalances: Record<string, number>;
  selectedMaterialIds: Set<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (materialId: string) => void;
}) {
  const [category, setCategory] = useState<'all' | 'raw' | 'packaging' | 'macro'>('all');
  const [search, setSearch] = useState('');
  const [inStockOnly, setInStockOnly] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selected = useMemo(
    () => materials.find((material) => material.id === selectedMaterialId) || null,
    [materials, selectedMaterialId]
  );

  const getAvailable = (materialId: string) =>
    Math.max(0, (rmBalances[materialId] || 0) - (bufferBalances[materialId] || 0));

  const categorized = useMemo(() => {
    const sortByName = (a: any, b: any) => a.name.localeCompare(b.name, undefined, { numeric: true });
    const raw = materials.filter((m) => !isPackagingMaterial(m) && !isMacroPackMaterial(m)).sort(sortByName);
    const packaging = materials.filter((m) => isPackagingMaterial(m) && !isMacroPackMaterial(m)).sort(sortByName);
    const macro = materials.filter(isMacroPackMaterial).sort(sortByName);
    return { raw, packaging, macro };
  }, [materials]);

  const matchesFilters = (material: any) => {
    if (inStockOnly && getAvailable(material.id) <= 0) return false;
    const query = search.trim().toLowerCase();
    if (!query) return true;
    const tokens = query.split(/\s+/).filter(Boolean);
    const haystack = `${material.name || ''} ${material.code || ''} ${material.sage_code || ''}`.toLowerCase();
    return tokens.every((t) => haystack.includes(t));
  };

  const sections = useMemo(() => {
    const rawFiltered = categorized.raw.filter(matchesFilters);
    const packFiltered = categorized.packaging.filter(matchesFilters);
    const macroFiltered = categorized.macro.filter(matchesFilters);

    const list: Array<{ key: string; heading: string; Icon: typeof Package; rows: any[] }> = [];
    if (category === 'all' || category === 'raw') {
      if (rawFiltered.length > 0) list.push({ key: 'raw', heading: 'Raw Materials', Icon: Wheat, rows: rawFiltered });
    }
    if (category === 'all' || category === 'packaging') {
      if (packFiltered.length > 0) list.push({ key: 'packaging', heading: 'Packaging', Icon: Package, rows: packFiltered });
    }
    if (category === 'all' || category === 'macro') {
      if (macroFiltered.length > 0) list.push({ key: 'macro', heading: 'Macro Packs', Icon: Boxes, rows: macroFiltered });
    }
    return list;
  }, [categorized, category, search, inStockOnly, rmBalances, bufferBalances]);

  const flatSelectable = useMemo(
    () =>
      sections
        .flatMap((sec) => sec.rows)
        .filter((m) => Boolean(rmSyncedAt[m.id]) && !(m.id !== selectedMaterialId && selectedMaterialIds.has(m.id))),
    [sections, rmSyncedAt, selectedMaterialId, selectedMaterialIds]
  );

  const visibleMaterialCount = useMemo(
    () => sections.reduce((sum, sec) => sum + sec.rows.length, 0),
    [sections]
  );

  useEffect(() => {
    setHighlightIdx(0);
  }, [search, category, inStockOnly, open]);

  const handleChoose = (materialId: string) => {
    onSelect(materialId);
    onOpenChange(false);
  };

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          setCategory('all');
          setSearch('');
          setHighlightIdx(0);
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogPrimitive.Trigger asChild>
        <button
          type="button"
          className="flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-left outline-none transition hover:border-teal-500 focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
          aria-label="Choose transfer material"
        >
          <Package className="h-4 w-4 shrink-0 text-teal-700" />
          <span className="min-w-0 flex-1">
            {selected ? (
              <span className="flex items-center gap-2 min-w-0">
                <span className="shrink-0 rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-mono text-[10.5px] font-extrabold text-teal-800">
                  {selected.code}
                </span>
                <span className="truncate text-xs font-bold text-slate-900">{selected.name}</span>
              </span>
            ) : (
              <span className="block truncate text-xs font-semibold text-slate-500">Search raw material or packaging...</span>
            )}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
        </button>
      </DialogPrimitive.Trigger>

      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[120] bg-slate-950/60 backdrop-blur-[2px]" />
        <DialogPrimitive.Content
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            window.requestAnimationFrame(() => searchInputRef.current?.focus());
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setHighlightIdx((i) => Math.min(Math.max(0, flatSelectable.length - 1), i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setHighlightIdx((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter' && flatSelectable[highlightIdx]) {
              e.preventDefault();
              handleChoose(flatSelectable[highlightIdx].id);
            }
          }}
          className="fixed left-1/2 top-1/2 z-[121] flex max-h-[84vh] w-[min(94vw,690px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl focus:outline-none"
        >
          {/* Solid Glossy Ocean-Teal Header */}
          <div className="flex shrink-0 items-center justify-between border-b border-teal-400/25 bg-gradient-to-r from-[#061423] via-[#0b2339] to-[#083b46] px-5 py-3.5 text-white">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-teal-400/35 bg-teal-500/20 text-teal-200">
                <Package className="h-4 w-4" />
              </span>
              <div>
                <DialogPrimitive.Title className="text-sm font-extrabold tracking-tight">
                  Material Transfer Catalogue
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="text-[11px] text-slate-300">
                  Live Sage RM (WH 18) available stock minus Buffer
                </DialogPrimitive.Description>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-md border border-teal-400/30 bg-teal-400/15 px-2.5 py-1 font-mono text-xs font-bold text-teal-100">
                {visibleMaterialCount} items
              </span>
              <DialogPrimitive.Close asChild>
                <button
                  type="button"
                  aria-label="Close material catalogue"
                  className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </DialogPrimitive.Close>
            </div>
          </div>

          {/* Search Input Bar */}
          <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by material name, item code, or Sage code..."
                className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 pl-10 pr-9 text-sm font-semibold text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/20"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* Category Tabs + In-Stock Only Toggle */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { key: 'all' as const, label: 'All', Icon: Layers, count: categorized.raw.length + categorized.packaging.length + categorized.macro.length },
                { key: 'raw' as const, label: 'Raw materials', Icon: Wheat, count: categorized.raw.length },
                { key: 'packaging' as const, label: 'Packaging', Icon: Package, count: categorized.packaging.length },
                { key: 'macro' as const, label: 'Macro packs', Icon: Boxes, count: categorized.macro.length },
              ].map(({ key, label, Icon, count }) => {
                const active = category === key;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setCategory(key)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                      active
                        ? 'border-teal-700 bg-teal-700 text-white shadow-xs'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-teal-400 hover:text-teal-800'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{label}</span>
                    <span className={`rounded-full px-1.5 font-mono text-[10px] ${active ? 'bg-white/25 text-white' : 'bg-slate-100 text-slate-600'}`}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setInStockOnly((v) => !v)}
              aria-pressed={inStockOnly}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                inStockOnly
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-emerald-400 hover:text-emerald-700'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              In stock only
            </button>
          </div>

          {/* Solid Opaque White Scrollable Results List */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-white p-2.5">
            {visibleMaterialCount === 0 ? (
              <div className="py-12 text-center">
                <p className="text-sm font-bold text-slate-700">No matching materials found</p>
                <p className="mt-1 text-xs text-slate-400">
                  {inStockOnly ? 'Try turning off "In stock only" or adjust your search.' : 'Try a different material name, code, or category.'}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {sections.map(({ key, heading, Icon, rows }) => (
                  <div key={key}>
                    <div className="sticky top-0 z-10 flex items-center gap-2 rounded-lg bg-slate-100/95 px-3 py-1.5 text-[11px] font-extrabold uppercase tracking-wider text-teal-900 backdrop-blur-xs">
                      <Icon className="h-3.5 w-3.5 text-teal-700" />
                      <span>{heading}</span>
                      <span className="ml-auto font-mono text-[10px] text-slate-500">{rows.length}</span>
                    </div>
                    <div className="mt-1 divide-y divide-slate-100">
                      {rows.map((material) => {
                        const hasSageRmSnapshot = Boolean(rmSyncedAt[material.id]);
                        const alreadySelected = material.id !== selectedMaterialId && selectedMaterialIds.has(material.id);
                        const available = getAvailable(material.id);
                        const disabled = !hasSageRmSnapshot || alreadySelected;
                        const isSelected = material.id === selectedMaterialId;
                        const flatIdx = flatSelectable.findIndex((m) => m.id === material.id);
                        const isHighlighted = !disabled && flatIdx === highlightIdx;

                        return (
                          <button
                            key={material.id}
                            type="button"
                            disabled={disabled}
                            onMouseEnter={() => { if (!disabled && flatIdx >= 0) setHighlightIdx(flatIdx); }}
                            onClick={() => handleChoose(material.id)}
                            className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                              disabled
                                ? 'cursor-not-allowed opacity-50 bg-white'
                                : isSelected
                                  ? 'bg-teal-50 ring-1 ring-teal-300'
                                  : isHighlighted
                                    ? 'bg-slate-50'
                                    : 'bg-white hover:bg-slate-50'
                            }`}
                          >
                            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${available > 0 && !disabled ? 'bg-teal-50 text-teal-700' : 'bg-slate-100 text-slate-400'}`}>
                              <Icon className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-bold text-slate-900">{material.name}</p>
                              <p className="font-mono text-xs text-slate-500">{material.code}</p>
                            </div>
                            <span
                              className={`shrink-0 rounded-lg px-2.5 py-1 font-mono text-[11px] font-bold ${
                                !hasSageRmSnapshot
                                  ? 'bg-slate-100 text-slate-500'
                                  : alreadySelected
                                    ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                    : available > 0
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                      : 'bg-slate-100 text-slate-500'
                              }`}
                            >
                              {!hasSageRmSnapshot
                                ? 'Sage RM unavailable'
                                : alreadySelected
                                  ? 'Already selected'
                                  : `${available.toLocaleString()} ${material.unit || 'kg'} available`}
                            </span>
                            {isSelected && <Check className="h-4 w-4 shrink-0 text-teal-700" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex shrink-0 items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-[11px] text-slate-500">
            <span>Use ↑ ↓ keys and Enter to select · Esc to close</span>
            <DialogPrimitive.Close asChild>
              <button
                type="button"
                className="rounded-lg border border-slate-300 bg-white px-3 py-1 font-bold text-slate-700 hover:bg-slate-100"
              >
                Close
              </button>
            </DialogPrimitive.Close>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export default function MaterialTransferPage() {
  const { profile } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [transfers, setTransfers] = useState<MaterialTransfer[]>([]);
  const [savedTransferRequests, setSavedTransferRequests] = useState<SavedTransferRequest[]>([]);
  const [retryingTransferRequestId, setRetryingTransferRequestId] = useState<string | null>(null);
  const [sageSyncLogs, setSageSyncLogs] = useState<Record<string, SageTransferSyncLog>>({});
  const [reversalsByTransferId, setReversalsByTransferId] = useState<Record<string, MaterialTransferReversal>>({});
  const [rawMaterials, setRawMaterials] = useState<any[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [rmWarehouseBalances, setRmWarehouseBalances] = useState<Record<string, number>>({});
  const [rmWarehouseSyncedAt, setRmWarehouseSyncedAt] = useState<Record<string, string | null>>({});
  const [bufferWarehouseBalances, setBufferWarehouseBalances] = useState<Record<string, number>>({});
  const [productionOrders, setProductionOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  useEffect(() => {
    const transferId = searchParams.get('transferId');
    const materialId = searchParams.get('materialId');
    const searchQuery = searchParams.get('search');
    if (!transferId && !materialId && !searchQuery) return;
    if (loading) return;

    if (transferId) {
      const match = transfers.find((t) => t.id === transferId);
      if (match) setViewTransfer(match);
    } else if (materialId) {
      const mat = rawMaterials.find((m) => m.id === materialId);
      setSearchTerm(mat?.code || mat?.name || searchQuery || '');
    } else if (searchQuery) {
      setSearchTerm(searchQuery);
    }

    const next = new URLSearchParams(searchParams);
    next.delete('transferId');
    next.delete('materialId');
    next.delete('search');
    setSearchParams(next, { replace: true });
  }, [searchParams, transfers, rawMaterials, loading, setSearchParams]);
  const [syncClock, setSyncClock] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setSyncClock(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [showCreate, setShowCreate] = useState(false);
  const [viewTransfer, setViewTransfer] = useState<MaterialTransfer | null>(null);
  const [returnTransfer, setReturnTransfer] = useState<MaterialTransfer | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [returnDialogError, setReturnDialogError] = useState<string | null>(null);
  const [returnOutcome, setReturnOutcome] = useState<ReturnOutcome | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string>('');
  const [transferError, setTransferError] = useState<string[] | null>(null);
  const [retryingSageId, setRetryingSageId] = useState<string | null>(null);
  const [refreshingTransferStock, setRefreshingTransferStock] = useState(false);
  const [refreshingReturnStock, setRefreshingReturnStock] = useState(false);
  const [stockCheckStatus, setStockCheckStatus] = useState('');
  const pendingStockChecks = useRef<Record<string, string>>({});
  const transferSubmission = useRef<ReturnType<typeof transferRequestIdentity> | null>(null);
  const creatingTransfers = useRef(false);
  const [openMaterialPickerId, setOpenMaterialPickerId] = useState<string | null>(null);
  const fetchInProgress = useRef(false);
  const fetchQueued = useRef(false);
  const refreshMounted = useRef(false);

  // Multi-line transfer state
  const [transferLines, setTransferLines] = useState<Array<{
    id: string;
    raw_material_id: string;
    quantity: number;
    source_lot_id: string;
  }>>([{ id: crypto.randomUUID(), raw_material_id: '', quantity: 0, source_lot_id: '' }]);

  const [sharedForm, setSharedForm] = useState({
    transfer_date: '',
    purpose: '',
    production_order_id: '',
    notes: '',
  });

  useEffect(() => {
    refreshMounted.current = true;
    void fetchData();
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    // Batch notification bursts without letting continuous updates postpone refresh forever.
    const scheduleRefresh = () => {
      if (document.hidden || refreshTimer !== undefined) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        if (!document.hidden) void fetchData(true);
      }, 1000);
    };
    const onVisibilityChange = () => {
      if (!document.hidden) scheduleRefresh();
    };
    const channel = supabase
      .channel('material-transfer-live-updates')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'material_transfers' }, () => {
        scheduleRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'material_transfer_requests' }, () => {
        scheduleRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'warehouse_stock_balances' }, () => {
        scheduleRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sage_stock_balances' }, () => {
        scheduleRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stock_movements' }, () => {
        scheduleRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sync_log' }, () => {
        scheduleRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'material_transfer_reversals' }, () => {
        scheduleRefresh();
      })
      .subscribe();

    const intervalId = window.setInterval(() => {
      scheduleRefresh();
    }, 30000);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      refreshMounted.current = false;
      fetchQueued.current = false;
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      supabase.removeChannel(channel);
    };
  }, []);

  const linesBottomRef = useRef<HTMLDivElement>(null);

  const addTransferLine = () => {
    setTransferLines((prev) => [...prev, { id: crypto.randomUUID(), raw_material_id: '', quantity: 0, source_lot_id: '' }]);
    window.requestAnimationFrame(() => {
      linesBottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  };

  const removeTransferLine = (id: string) => {
    if (transferLines.length === 1) return;
    setTransferLines(transferLines.filter(line => line.id !== id));
  };

  const updateTransferLine = (id: string, field: string, value: any) => {
    if (field === 'raw_material_id' && value) {
      const alreadySelected = transferLines.some((line) => line.id !== id && line.raw_material_id === value);
      if (alreadySelected) {
        const material = rawMaterials.find((item) => item.id === value);
        setTransferError([`${material?.name || 'This raw material'} is already on another line. Combine the quantities on the existing line.`]);
        return;
      }
      setTransferError(null);
    }
    setTransferLines(transferLines.map(line =>
      line.id === id ? { ...line, [field]: value } : line
    ));
  };

  async function fetchData(silent = false) {
    if (fetchInProgress.current) {
      fetchQueued.current = true;
      return;
    }
    fetchInProgress.current = true;
    if (!silent) setLoading(true);
    try {
    const [transfersRes, materialsRes, warehousesRes, ordersRes, rmBalancesRes, bufferBalancesRes, reversalsRes, transferRequestsRes] = await Promise.all([
      supabase
        .from('material_transfers')
        .select('*, requester:profiles!requested_by(full_name, email), raw_materials(name, code, unit), warehouses:from_warehouse_id(name)')
        .order('created_at', { ascending: false }),
      supabase.from('raw_materials').select('*').eq('is_active', true).order('name'),
      supabase.from('warehouses').select('*').eq('is_active', true).order('name'),
      supabase
        .from('production_orders')
        .select('id, batch_number, status')
        .in('status', ['pending', 'materials_issued', 'in_progress'])
        .order('created_at', { ascending: false }),
      supabase
        .from('sage_stock_balances')
        .select('raw_material_id, sage_code, quantity, last_synced_at')
        .eq('warehouse_id', 18),
      supabase
        .from('warehouse_stock_balances')
        .select('raw_material_id, quantity, warehouses!inner(code)')
        .eq('warehouses.code', 'BUFFER'),
      supabase
        .from('material_transfer_reversals')
        .select('id, reversal_number, original_transfer_id, status, sage_reference, failure_message, requested_at, posted_at, failed_at, updated_at')
        .order('created_at', { ascending: false }),
      supabase
        .from('material_transfer_requests')
        .select('id, transfer_batch_key, transfer_date, purpose, requested_by, lines, status, attempt_count, last_error, created_at, requester:profiles!requested_by(full_name, email)')
        .in('status', ['pending', 'verifying', 'needs_review'])
        .order('created_at', { ascending: false }),
    ]);

    if (transfersRes.data) {
      const nextTransfers = transfersRes.data as any;
      const transferIds = nextTransfers.map((transfer: MaterialTransfer) => transfer.id);
      if (transferIds.length > 0) {
        const { data: syncRows, error: syncError } = await supabase
          .from('sync_log')
          .select('id, reference_id, status, message, error_details, sage_response, created_at, updated_at')
          .eq('event_type', 'material_transfer_to_production')
          .in('reference_id', transferIds)
          .order('created_at', { ascending: false });

        if (syncError) {
          console.warn('Failed to load material transfer Sage sync logs:', syncError);
        } else {
          const nextLogs: Record<string, SageTransferSyncLog> = {};
          (syncRows || []).forEach((row: SageTransferSyncLog) => {
            if (!nextLogs[row.reference_id]) nextLogs[row.reference_id] = row;
          });
          setSageSyncLogs(nextLogs);
        }
      } else {
        setSageSyncLogs({});
      }
      setTransfers(nextTransfers);
    }
    if (materialsRes.data) setRawMaterials(materialsRes.data);
    if (!transferRequestsRes.error && transferRequestsRes.data) {
      setSavedTransferRequests(transferRequestsRes.data as SavedTransferRequest[]);
    } else if (transferRequestsRes.error) {
      console.warn('Failed to load saved material transfer requests:', transferRequestsRes.error.message);
    }
    if (warehousesRes.data) setWarehouses(warehousesRes.data);
    if (ordersRes.data) setProductionOrders(ordersRes.data);
    if (rmBalancesRes.data) {
      const balances: Record<string, number> = {};
      const syncedAt: Record<string, string | null> = {};
      const materialIdBySageCode = new Map<string, string>();
      (materialsRes.data || []).forEach((m: any) => {
        const code = String(m.sage_code || m.code || '').trim().toUpperCase();
        if (code && !materialIdBySageCode.has(code)) {
          materialIdBySageCode.set(code, m.id);
        }
      });
      rmBalancesRes.data.forEach((b: any) => {
        const materialId = b.raw_material_id || materialIdBySageCode.get(String(b.sage_code || '').trim().toUpperCase());
        if (!materialId) return;
        balances[materialId] = Number(b.quantity || 0);
        syncedAt[materialId] = b.last_synced_at || null;
      });
      setRmWarehouseBalances(balances);
      setRmWarehouseSyncedAt(syncedAt);
    }
    if (bufferBalancesRes.data) {
      const balances: Record<string, number> = {};
      bufferBalancesRes.data.forEach((b: any) => {
        balances[b.raw_material_id] = Number(b.quantity || 0);
      });
      setBufferWarehouseBalances(balances);
    }
    if (reversalsRes.error) {
      console.warn('Failed to load material transfer returns:', reversalsRes.error.message);
    } else {
      const nextReversals: Record<string, MaterialTransferReversal> = {};
      (reversalsRes.data || []).forEach((reversal: MaterialTransferReversal) => {
        if (!nextReversals[reversal.original_transfer_id]) nextReversals[reversal.original_transfer_id] = reversal;
      });
      setReversalsByTransferId(nextReversals);
    }
    } catch (error) {
      console.error('Failed to refresh material transfers:', error);
    } finally {
      fetchInProgress.current = false;
      if (!silent) setLoading(false);
      if (fetchQueued.current) {
        fetchQueued.current = false;
        if (refreshMounted.current && !document.hidden) void fetchData(true);
      }
    }
  }

  async function verifySageStock(materialIds: string[], warehouseId: 18 | 19, transferRequestId?: string) {
    const ids = [...new Set(materialIds.filter(Boolean))].sort();
    const warehouse = warehouseId === 18 ? 'RM' : 'PD';
    const key = warehouse + ':' + ids.join(',');
    setStockCheckStatus('Requesting Sage ' + warehouse + ' stock verification...');
    let refreshLogId = pendingStockChecks.current[key];
    if (transferRequestId) {
      setStockCheckStatus('Requesting Sage ' + warehouse + ' stock verification...');
      const { data, error } = await withClientTimeout(
        supabase.rpc('start_material_transfer_request_check', { p_request_id: transferRequestId }),
        12_000, 'Could not start the saved request stock check. The request remains saved for administrator review.',
      );
      if (error) throw error;
      if (!data) throw new Error('No Sage stock-check reference was returned. The request remains saved for administrator review.');
      refreshLogId = data;
      pendingStockChecks.current[key] = refreshLogId;
    }
    if (!refreshLogId) {
      const { data, error } = await withClientTimeout(
        supabase.rpc(warehouseId === 18 ? 'request_material_transfer_sage_refresh' : 'request_material_transfer_reversal_sage_refresh',
          { p_material_ids: ids }),
        12_000, 'Could not request Sage stock verification. No new transfer was created.',
      );
      if (error) throw error;
      if (!data) throw new Error('No Sage stock-check reference was returned. No new transfer was created.');
      refreshLogId = data;
      pendingStockChecks.current[key] = refreshLogId;
    }

    const timeoutAt = Date.now() + 120_000;
    let completed = false;
    while (Date.now() < timeoutAt) {
      const { data: log, error } = await withClientTimeout(
        supabase.from('sync_log').select('status, message').eq('id', refreshLogId).maybeSingle(),
        6_000, 'Could not read the stock-check status. No new transfer was created. Retry will check the same request.',
      );
      if (error) throw error;
      if (log?.status === 'success') { completed = true; break; }
      if (['failed', 'error'].includes(log?.status || '')) {
        delete pendingStockChecks.current[key];
        throw new Error(log?.message || 'Sage stock verification failed. No new transfer was created.');
      }
      setStockCheckStatus(log?.status === 'processing'
        ? 'Reading Sage ' + warehouse + ' stock. Waiting for all selected materials...'
        : 'Sage stock check is queued. Waiting for the bridge...');
      await new Promise(resolve => window.setTimeout(resolve, 2_000));
    }
    if (!completed) throw new Error('Sage stock verification is still waiting after 2 minutes. No new transfer was created. Check bridge availability; retry will check the same request, not queue another.');

    // Database time is authoritative; a laptop clock must not invalidate fresh stock.
    delete pendingStockChecks.current[key];
    setStockCheckStatus('Validating all selected Sage balances...');
    const { data: rows, error } = await withClientTimeout(
      supabase.rpc('read_material_transfer_stock', { p_material_ids: ids, p_warehouse_id: warehouseId }),
      8_000, 'Could not read verified Sage balances. No new transfer was created.',
    );
    if (error) throw error;
    const balances = verifiedTransferBalances(ids, rows || [], warehouse);
    void fetchData(true);
    return balances;
  }

  async function requestFreshSageTransferStock(materialIds: string[], transferRequestId?: string) {
    setRefreshingTransferStock(true);
    try { return await verifySageStock(materialIds, 18, transferRequestId); }
    finally { setRefreshingTransferStock(false); setStockCheckStatus(''); }
  }

  async function requestFreshSageReturnStock(materialId: string) {
    setRefreshingReturnStock(true);
    try { return (await verifySageStock([materialId], 19)).get(materialId)!; }
    finally { setRefreshingReturnStock(false); setStockCheckStatus(''); }
  }

  async function createTransfers() {
    if (creatingTransfers.current || saving || refreshingTransferStock) return;
    creatingTransfers.current = true;
    setSaving(true);
    setTransferError(null);
    let savedRequestId: string | null = null;
    try {
      if (!isValidTransferDocumentDate(sharedForm.transfer_date)) {
        setTransferError(['Select a valid RM transfer date from the IST before creating this transfer.']);
        return;
      }
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.id) {
        setTransferError(['Your session has expired. Sign in again before creating a transfer.']);
        setSaving(false);
        return;
      }

      const rmWarehouse = warehouses.find((w) => w.code === 'RM');
      const fromWarehouseId = rmWarehouse?.id;

      if (!fromWarehouseId) {
        setTransferError(['The Raw Materials Warehouse could not be found. Please contact an administrator.']);
        setSaving(false);
        return;
      }

      // Validate all lines
      const validLines = transferLines.filter(line => line.raw_material_id && line.quantity > 0);
      if (validLines.length === 0) {
        setTransferError(['Add at least one material with a quantity greater than zero.']);
        setSaving(false);
        return;
      }

      if (!/^HFIST\d+$/i.test(sharedForm.purpose.trim())) {
        setTransferError(['Enter the IST number in the format HFIST followed by digits, for example HFIST11589.']);
        setSaving(false);
        return;
      }

      const istReference = sharedForm.purpose.trim().toUpperCase();
      const existingIst = transfers.find((transfer) =>
        transfer.purpose?.trim().toUpperCase() === istReference &&
        transfer.status !== 'rejected' &&
        !transfer.reversed_at &&
        !transfer.reversed_by
      );
      if (existingIst) {
        setTransferError([
          `IST ${istReference} already exists (${existingIst.transfer_number}). Open the existing IST or add an approved correction line; a second IST with the same reference cannot be raised.`,
        ]);
        setSaving(false);
        return;
      }

      const seenMaterials = new Set<string>();
      const duplicateLine = validLines.find((line) => {
        if (seenMaterials.has(line.raw_material_id)) return true;
        seenMaterials.add(line.raw_material_id);
        return false;
      });
      if (duplicateLine) {
        const material = rawMaterials.find((m) => m.id === duplicateLine.raw_material_id);
        setTransferError([`${material?.name || 'This raw material'} is already on another line. Combine the quantities on the existing line, then save.`]);
        setSaving(false);
        return;
      }

      const payload = {
        p_lines: validLines.map(line => ({
          raw_material_id: line.raw_material_id,
          quantity: line.quantity,
          unit: rawMaterials.find(material => material.id === line.raw_material_id)?.unit || 'kg',
        })).sort((a, b) => a.raw_material_id.localeCompare(b.raw_material_id)),
        p_from_warehouse_id: fromWarehouseId,
        p_transfer_date: sharedForm.transfer_date,
        p_purpose: istReference,
        p_notes: sharedForm.notes || null,
        p_production_order_id: sharedForm.production_order_id || null,
        p_requested_by: user.id,
      };
      transferSubmission.current = transferRequestIdentity(transferSubmission.current, payload, () => crypto.randomUUID());
      const { data: requestId, error: requestError } = await withClientTimeout(
        supabase.rpc('save_material_transfer_request', {
          p_transfer_batch_key: transferSubmission.current.key,
          p_lines: payload.p_lines,
          p_from_warehouse_id: payload.p_from_warehouse_id,
          p_transfer_date: payload.p_transfer_date,
          p_purpose: payload.p_purpose,
          p_notes: payload.p_notes,
          p_production_order_id: payload.p_production_order_id,
        }),
        15_000, 'Could not confirm that the request was saved. Check the IST request list before submitting again.',
      );
      if (requestError) throw requestError;
      if (!requestId) throw new Error('The request was not saved. No Sage or inventory action was started.');
      savedRequestId = requestId;

      const freshSageBalances = await requestFreshSageTransferStock(
        validLines.map((line) => line.raw_material_id), savedRequestId,
      );

      // Sage remains the stock authority; the database rechecks freshness and
      // available quantity when the atomic bundle is committed.
      for (const line of validLines) {
        const sageRmBalance = freshSageBalances.get(line.raw_material_id) || 0;
        const bufferBalance = bufferWarehouseBalances[line.raw_material_id] || 0;
        const rmBalance = Math.max(0, sageRmBalance - bufferBalance);
        const material = rawMaterials.find(m => m.id === line.raw_material_id);
        if (line.quantity > rmBalance) {
          throw new Error(`${material?.name || 'Material'} has insufficient Sage RM stock after Buffer allocation. Available: ${rmBalance.toLocaleString()} ${material?.unit || 'kg'}; requested: ${line.quantity.toLocaleString()} ${material?.unit || 'kg'}.`);
        }
      }

      const { data: createdIds, error } = await withClientTimeout(
        supabase.rpc('complete_material_transfer_request', { p_request_id: savedRequestId }),
        30_000,
        'Transfer save confirmation timed out. The IST may already exist. Check the register before retrying; do not use another IST number for the same movement.',
      );
      if (error) throw error;
      if (!Array.isArray(createdIds) || createdIds.length !== validLines.length) {
        throw new Error('The transfer save could not be confirmed. Check the existing IST before retrying; do not create a replacement IST.');
      }
      transferSubmission.current = null;

      setShowCreate(false);
      setTransferLines([{ id: crypto.randomUUID(), raw_material_id: '', quantity: 0, source_lot_id: '' }]);
      setSharedForm({
        transfer_date: '',
        purpose: '',
        production_order_id: '',
        notes: '',
      });
      setSuccessMessage(`${validLines.length} transfer(s) created successfully!`);
      setTimeout(() => setSuccessMessage(''), 3000);
      fetchData();
    } catch (err: any) {
      console.error('Unexpected error:', err);
      let message = err.message || 'Transfer verification did not complete.';
      if (savedRequestId) {
        try {
          const { error: recordError } = await supabase.rpc('record_material_transfer_request_failure', {
            p_request_id: savedRequestId,
            p_error: message,
          });
          if (recordError) console.error('Could not update the saved transfer request status:', recordError.message);
        } catch (recordError) {
          console.error('Could not update the saved transfer request status:', recordError);
        }
        message = `Request ${savedRequestId.slice(0, 8)} is saved for administrator review. Only a successful verified completion creates transfers. If this was a completion timeout, check the IST register before retrying. Details: ${message}`;
        void fetchData(true);
      }
      setTransferError([message]);
    } finally {
      creatingTransfers.current = false;
      setSaving(false);
    }
  }

  async function retrySavedTransferRequest(request: SavedTransferRequest) {
    if (profile?.role !== 'admin' || retryingTransferRequestId) return;
    setRetryingTransferRequestId(request.id);
    try {
      const materialIds = request.lines.map((line) => line.raw_material_id);
      const balances = await requestFreshSageTransferStock(materialIds, request.id);
      for (const line of request.lines) {
        const sageBalance = balances.get(line.raw_material_id) || 0;
        const available = Math.max(0, sageBalance - (bufferWarehouseBalances[line.raw_material_id] || 0));
        if (Number(line.quantity) > available) {
          const material = rawMaterials.find((item) => item.id === line.raw_material_id);
          throw new Error(`${material?.name || 'Material'} has insufficient verified RM stock. Available: ${available.toLocaleString()} ${line.unit}; requested: ${Number(line.quantity).toLocaleString()} ${line.unit}.`);
        }
      }
      const { error } = await withClientTimeout(
        supabase.rpc('complete_material_transfer_request', { p_request_id: request.id }),
        30_000, 'Transfer completion timed out. Check the IST register before retrying; the saved request prevents duplicate lines.',
      );
      if (error) throw error;
      await fetchData(true);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Administrator retry did not complete.';
      try {
        const { error: recordError } = await supabase.rpc('record_material_transfer_request_failure', {
          p_request_id: request.id,
          p_error: message,
        });
        if (recordError) console.error('Could not update the saved transfer request status:', recordError.message);
      } catch (recordError) {
        console.error('Could not update the saved transfer request status:', recordError);
      }
      await fetchData(true);
    } finally {
      setRetryingTransferRequestId(null);
    }
  }

  async function cancelSavedTransferRequest(request: SavedTransferRequest) {
    if (profile?.role !== 'admin' || !window.confirm(`Cancel saved request for ${request.purpose}? No inventory has been moved.`)) return;
    const { error } = await supabase.rpc('cancel_material_transfer_request', { p_request_id: request.id });
    if (error) {
      console.error('Failed to cancel transfer request:', error.message);
      return;
    }
    await fetchData(true);
  }

  const transferSearch = searchTerm.trim().toLowerCase();
  const filteredTransfers = transfers.filter((transfer) => {
    const matchesSearch = !transferSearch || [
      transfer.purpose,
      transfer.transfer_number,
      getLineSageReference(transfer.transfer_number, reversalsByTransferId[transfer.id], sageSyncLogs[transfer.id]),
      transfer.raw_materials?.name,
      transfer.raw_materials?.code,
      transfer.to_location,
    ].some((value) => value?.toLowerCase().includes(transferSearch));
    const matchesStatus = statusFilter === 'all' || transfer.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const transferGroups = Object.values(filteredTransfers.reduce<Record<string, {
    key: string;
    transfers: MaterialTransfer[];
  }>>((groups, transfer) => {
    const groupDate = transfer.transfer_date || transfer.created_at || 'undated';
    const groupKey = [
      groupDate.slice(0, 10),
      transfer.purpose || 'No purpose',
      transfer.requested_by || 'unknown',
      transfer.production_order_id || 'no-order',
    ].join('|');
    if (!groups[groupKey]) groups[groupKey] = { key: groupKey, transfers: [] };
    groups[groupKey].transfers.push(transfer);
    return groups;
  }, {}));

  const toggleTransferGroup = (groupKey: string) => {
    setExpandedGroups((current) => ({ ...current, [groupKey]: !current[groupKey] }));
  };

  const statusCounts = {
    all: transfers.length,
    in_buffer: transfers.filter(t => t.status === 'in_buffer').length,
    received: transfers.filter(t => t.status === 'received').length,
    rejected: transfers.filter(t => t.status === 'rejected').length,
  };
  const canReceiveInProduction = ['admin', 'production_manager', 'supervisor', 'operator', 'finance', 'accountant', 'production_receiver'].includes(profile?.role || '');
  const canCreateTransfer = canCreateMaterialTransfer(profile);
  const canReverseTransfer = ['admin', 'finance'].includes(profile?.role || '');
  const canReturnCompletedTransfer = ['admin', 'finance', 'accountant'].includes(profile?.role || '');
  const canAddIstLine = ['admin', 'finance'].includes(profile?.role || '');
  const canRetrySage = ['admin', 'finance', 'accountant', 'production_manager', 'warehouse_manager', 'raw_material_manager', 'rm_manager'].includes(profile?.role || '');

  async function addMaterialLineToIst(transfer: MaterialTransfer) {
    if (!canAddIstLine || transfer.status !== 'in_buffer') return;
    const materialCode = window.prompt('Enter the PlantControl or Sage material code to add:');
    if (materialCode === null) return;
    const material = rawMaterials.find((item) =>
      item.code.toLowerCase() === materialCode.trim().toLowerCase() ||
      (item.sage_code || '').toLowerCase() === materialCode.trim().toLowerCase()
    );
    if (!material) {
      setTransferError(['Material code not found. Enter the PlantControl or Sage code exactly as shown in the material list.']);
      return;
    }
    const quantityText = window.prompt(`Enter quantity in ${material.unit || 'kg'} for ${material.name}:`);
    if (quantityText === null) return;
    const quantity = Number(quantityText);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      setTransferError(['Enter a quantity greater than zero.']);
      return;
    }
    setSaving(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.id) throw new Error('Your session has expired. Sign in again.');
      const { error } = await supabase.rpc('add_material_transfer_line_to_ist', {
        p_existing_transfer_id: transfer.id,
        p_raw_material_id: material.id,
        p_quantity: quantity,
        p_requested_by: user.id,
      });
      if (error) throw error;
      setViewTransfer(null);
      setSuccessMessage(`${material.name} was added to ${transfer.purpose || 'the IST'} as a new audited transfer line.`);
      window.setTimeout(() => setSuccessMessage(''), 5000);
      await fetchData();
    } catch (error: any) {
      setTransferError([`Could not add material line: ${error.message}`]);
    } finally {
      setSaving(false);
    }
  }

  async function reverseTransfer(transfer: MaterialTransfer) {
    if (!canReverseTransfer) return;
    const reason = window.prompt(`Reason for reversing ${transfer.transfer_number}?`, 'Duplicate material transfer');
    if (reason === null) return;
    const { data: { user } } = await supabase.auth.getUser();
    if (!user?.id) { alert('User not authenticated'); return; }
    setSaving(true);
    try {
      const { error } = await supabase.rpc('reverse_material_transfer', {
        p_transfer_id: transfer.id,
        p_reversed_by: user.id,
        p_reason: reason,
      });
      if (error) throw error;
      setViewTransfer(null);
      setSuccessMessage(`${transfer.raw_materials?.name || 'Material transfer'} reversed and returned to RM Warehouse.`);
      window.setTimeout(() => setSuccessMessage(''), 4000);
      await fetchData();
    } catch (error: any) {
      alert(`Could not reverse transfer: ${error.message}`);
    } finally {
      setSaving(false);
    }
  }

  function openReturnToRmDialog(transfer: MaterialTransfer) {
    setReturnTransfer(transfer);
    setReturnReason('');
    setReturnDialogError(null);
    setReturnOutcome(null);
  }

  function closeReturnToRmDialog() {
    if (saving || refreshingReturnStock) return;
    setReturnTransfer(null);
    setReturnReason('');
    setReturnDialogError(null);
  }

  function showReturnOutcome(outcome: ReturnOutcome, dismissAfterMs?: number) {
    setReturnOutcome(outcome);
    if (dismissAfterMs) {
      window.setTimeout(() => {
        setReturnOutcome((current) => current?.transferId === outcome.transferId ? null : current);
      }, dismissAfterMs);
    }
  }

  async function returnCompletedTransferToRm(transfer: MaterialTransfer, reason: string) {
    if (!canReturnCompletedTransfer || transfer.status !== 'received') return;
    if (!reason.trim()) {
      setReturnDialogError('Enter a reason before returning this material.');
      return;
    }

    setSaving(true);
    setReturnDialogError(null);
    // Leave the reason dialog immediately; the audit is the live return-status view.
    setReturnTransfer(null);
    setReturnReason('');
    showReturnOutcome({
      transferId: transfer.id,
      tone: 'progress',
      title: 'Checking live Sage PD stock',
      message: 'Validating the Production balance before a return can be created.',
    });
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user?.id) throw new Error('Your session has expired. Sign in again.');

      const sagePdQuantity = await requestFreshSageReturnStock(transfer.raw_material_id);
      if (sagePdQuantity < Number(transfer.quantity || 0)) {
        throw new Error(`Insufficient Sage PD stock. Available: ${sagePdQuantity.toLocaleString()}; required: ${Number(transfer.quantity).toLocaleString()} ${transfer.unit || 'kg'}.`);
      }

      const { error } = await supabase.rpc('request_material_transfer_return_to_rm', {
        p_transfer_id: transfer.id,
        p_requested_by: user.id,
        p_reason: reason.trim(),
      });
      if (error) throw error;

      showReturnOutcome({
        transferId: transfer.id,
        tone: 'success',
        title: 'Return queued for Sage',
        message: `${transfer.raw_materials?.name || 'Material'} is queued from PD to RM. The audit status bar will advance when Sage confirms the transfer.`,
      }, 10_000);
      // Keep the audit open: it is the live status view for the queued return.
      await fetchData(true);
    } catch (error: any) {
      const message = error?.message || 'Could not queue the return to RM.';
      const timedOut = /did not complete within 30 seconds/i.test(message);
      showReturnOutcome({
        transferId: transfer.id,
        tone: 'error',
        title: 'Return not started',
        message: timedOut
          ? 'Live Sage PD stock could not be refreshed in time. No return was created and warehouse balances are unchanged. Check the Sage bridge, then retry.'
          : message,
      }, 14_000);
    } finally {
      setSaving(false);
    }
  }

  async function retryFailedSageLine(log?: SageTransferSyncLog) {
    if (!log || log.status !== 'failed') return;
    setRetryingSageId(log.id);
    try {
      const { error } = await supabase.rpc('request_sync_retry', { p_log_id: log.id });
      if (error) throw error;
      setSuccessMessage('Only this failed Sage line was queued. Lines already posted were left untouched.');
      window.setTimeout(() => setSuccessMessage(''), 5000);
      await fetchData(true);
    } catch (error: any) {
      setTransferError([`Could not queue Sage retry: ${error.message}`]);
    } finally {
      setRetryingSageId(null);
    }
  }
  const activeSagePosts = transfers.filter((transfer) => {
    const status = sageSyncLogs[transfer.id]?.status;
    return status === 'pending' || status === 'processing' || status === 'retry';
  });
  const thisMonthCount = transfers.filter((transfer) => {
    const transferDate = new Date(transfer.transfer_date || transfer.created_at);
    const now = new Date();
    return transferDate.getFullYear() === now.getFullYear() && transferDate.getMonth() === now.getMonth();
  }).length;

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="w-8 h-8 border-2 border-slate-200 border-t-teal-600 rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6">
      <StockTakeFrozenBanner />

      {/* Glossy Ocean-Teal Hero Header matching modern PlantControl standard */}
      <section className="relative overflow-hidden rounded-3xl border border-teal-400/20 bg-gradient-to-br from-[#061423] via-[#0b2339] to-[#083b46] text-white shadow-xl">
        <div className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full bg-teal-400/15 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-24 h-64 w-64 rounded-full bg-amber-400/10 blur-3xl" />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/40 to-transparent" />

        <div className="relative space-y-5 px-5 py-5 lg:px-7 lg:py-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[10.5px] font-extrabold uppercase tracking-widest text-amber-200">
                  <Truck className="h-3 w-3" /> Warehouse Movement
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[10.5px] font-bold text-emerald-200">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> Sage Transfer Status Live
                </span>
              </div>
              <h1 className="text-2xl sm:text-[26px] font-black tracking-tight text-white">Material Transfer</h1>
              <p className="text-xs sm:text-[13px] text-slate-200/85">
                Move approved raw materials and packaging from RM Warehouse (WH 18) through the Production Buffer into PD (WH 19).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => fetchData(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/10 px-3.5 py-2.5 text-xs font-bold text-white backdrop-blur-md transition hover:bg-white/20"
                title="Refresh transfer data"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </button>
              {canReceiveInProduction && statusCounts.in_buffer > 0 && (
                <Link
                  to="/incoming-materials"
                  className="inline-flex items-center gap-2 rounded-xl border border-cyan-300/40 bg-cyan-400/15 px-3.5 py-2.5 text-xs font-bold text-cyan-100 backdrop-blur-md transition hover:bg-cyan-400/25"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" /> Incoming Materials ({statusCounts.in_buffer})
                </Link>
              )}
              {canCreateTransfer && (
                <button
                  onClick={() => { setSharedForm(previous => ({ ...previous, transfer_date: '' })); setTransferError(null); setShowCreate(true); }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#f39200] to-[#ea580c] px-4 py-2.5 text-xs sm:text-sm font-extrabold text-white shadow-lg shadow-amber-950/35 transition hover:from-[#fb923c] hover:to-[#f39200]"
                >
                  <Plus className="h-4 w-4" /> New Transfer
                </button>
              )}
            </div>
          </div>

          {/* 5 Embedded Frosted-Glass Live Metric Cards */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-2.5">
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 text-left backdrop-blur-md transition hover:bg-white/[0.13]"
            >
              <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/80">Register</p>
              <p className="mt-1 font-mono text-2xl font-black text-white">{statusCounts.all}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">Transfer requests</p>
            </button>

            <button
              type="button"
              onClick={() => setStatusFilter('in_buffer')}
              className="rounded-2xl border border-amber-400/25 bg-amber-500/[0.10] p-3.5 text-left backdrop-blur-md transition hover:bg-amber-500/[0.18]"
            >
              <p className="text-[10px] font-bold uppercase tracking-wider text-amber-200/90">In Buffer</p>
              <p className="mt-1 font-mono text-2xl font-black text-amber-300">{statusCounts.in_buffer}</p>
              <p className="mt-0.5 text-[11px] text-amber-100/80">Awaiting production</p>
            </button>

            <button
              type="button"
              onClick={() => setStatusFilter('received')}
              className="rounded-2xl border border-emerald-400/25 bg-emerald-500/[0.09] p-3.5 text-left backdrop-blur-md transition hover:bg-emerald-500/[0.16]"
            >
              <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-200/90">Received</p>
              <p className="mt-1 font-mono text-2xl font-black text-emerald-300">{statusCounts.received}</p>
              <p className="mt-0.5 text-[11px] text-emerald-100/80">Production confirmed</p>
            </button>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/80">This Month</p>
              <p className="mt-1 font-mono text-2xl font-black text-cyan-300">{thisMonthCount}</p>
              <p className="mt-0.5 text-[11px] text-slate-300/80">Materials moved</p>
            </div>

            <div className="rounded-2xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md">
              <p className="text-[10px] font-bold uppercase tracking-wider text-cyan-200/80">Live Sage Activity</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-bold">
                <span className="inline-flex items-center gap-1 text-amber-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                  Queued {activeSagePosts.length}
                </span>
                <span className="inline-flex items-center gap-1 text-emerald-300">
                  <CheckCircle className="h-3 w-3" />
                  Confirmed {Object.values(sageSyncLogs).filter((log) => transferSyncStatus(log, syncClock).confirmed).length}
                </span>
              </div>
              <p className="mt-1 text-[10.5px] text-slate-300/75">Rejected: {statusCounts.rejected}</p>
            </div>
          </div>

          {/* Integrated Frosted-Glass Status Filter Dock */}
          <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/12 bg-slate-950/35 p-1.5 backdrop-blur-md">
            {([
              ['all', 'All Transfers', statusCounts.all],
              ['in_buffer', 'In Buffer', statusCounts.in_buffer],
              ['received', 'Received in PD', statusCounts.received],
              ['rejected', 'Rejected', statusCounts.rejected],
            ] as const).map(([key, label, count]) => {
              const active = statusFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`inline-flex shrink-0 items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-extrabold transition-all ${
                    active
                      ? 'bg-white text-[#061423] shadow-md'
                      : 'text-slate-200/90 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <span>{label}</span>
                  <span className={`rounded-full px-1.5 font-mono text-[10px] font-bold ${active ? 'bg-teal-100 text-teal-900' : 'bg-white/15 text-white'}`}>
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {activeSagePosts.length > 0 && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 flex items-center gap-3 text-blue-900">
          <div className="w-9 h-9 rounded-lg bg-blue-100 flex items-center justify-center shrink-0">
            <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
          </div>
          <div>
            <p className="text-sm font-bold">Sage transfer posting in progress</p>
            <p className="text-xs text-blue-700 mt-0.5">
              {activeSagePosts.length} transfer{activeSagePosts.length === 1 ? '' : 's'} queued or posting. The Sage status updates automatically when the bridge finishes.
            </p>
          </div>
        </div>
      )}

      {profile?.role === 'admin' && savedTransferRequests.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-amber-300 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-4">
            <div>
              <h2 className="text-sm font-bold text-amber-950">Transfer requests needing review</h2>
              <p className="mt-1 text-xs text-amber-800">These requests have not moved inventory. Retry checks live Sage RM stock before creating transfers.</p>
            </div>
            <span className="text-xs font-bold text-amber-900">{savedTransferRequests.length} open</span>
          </div>
          <div className="divide-y divide-slate-200">
            {savedTransferRequests.map((request) => (
              <div key={request.id} className="flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-900">{request.purpose}</span>
                    <span className={`border px-2 py-0.5 text-[11px] font-semibold ${request.status === 'verifying' ? 'border-blue-200 bg-blue-50 text-blue-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                      {request.status === 'verifying' ? 'Checking Sage' : 'Needs review'}
                    </span>
                    <span className="text-xs text-slate-500">{request.requester?.full_name || request.requester?.email || 'Requester not available'}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    {request.lines.map((line) => {
                      const material = rawMaterials.find((item) => item.id === line.raw_material_id);
                      return `${material?.name || material?.code || 'Material'} ${Number(line.quantity).toLocaleString()} ${line.unit}`;
                    }).join(' · ')}
                  </p>
                  {request.last_error && <p className="mt-2 break-words text-xs text-red-700">{request.last_error}</p>}
                  <p className="mt-1 text-[11px] text-slate-400">Saved {format(new Date(request.created_at), 'dd MMM yyyy, HH:mm')} · {request.attempt_count} stock check{request.attempt_count === 1 ? '' : 's'}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void retrySavedTransferRequest(request)}
                    disabled={retryingTransferRequestId !== null}
                    className="inline-flex items-center gap-2 border border-teal-700 bg-teal-700 px-3 py-2 text-xs font-bold text-white hover:bg-teal-800 disabled:cursor-wait disabled:opacity-60"
                  >
                    {retryingTransferRequestId === request.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                    {retryingTransferRequestId === request.id ? 'Checking Sage...' : 'Retry'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void cancelSavedTransferRequest(request)}
                    disabled={retryingTransferRequestId !== null}
                    className="border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Cancel request
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
        <div className="flex flex-col gap-3 border-b border-slate-200/80 bg-white px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Truck className="h-4 w-4 text-teal-600" />
              <h3 className="text-base font-extrabold tracking-tight text-slate-900">Material Transfers Register</h3>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10.5px] font-bold text-emerald-700">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {transferGroups.length} IST{transferGroups.length === 1 ? '' : 's'}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">Click any IST bundle to expand material lines, RM/Buffer balances, and Sage posting references.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-80">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Search IST #, material, code or Sage ref..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-xs font-medium outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-500/20"
              />
            </div>
            {(searchTerm || statusFilter !== 'all') && (
              <button
                type="button"
                onClick={() => { setSearchTerm(''); setStatusFilter('all'); }}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-teal-700 transition hover:bg-teal-50"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50/90">
              <tr>
                {['IST', 'Date', 'Transfer bundle', 'Lines', 'Total quantity', 'Initiated by', 'Status', 'Sage refs', 'Sage', 'Actions'].map((header) => (
                  <th key={header} className={`px-3 py-3 text-[10px] font-extrabold uppercase tracking-wider text-slate-500 ${['Lines', 'Total quantity'].includes(header) ? 'text-right' : 'text-left'}`}>
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {transferGroups.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-slate-400">
                    No material transfers found
                  </td>
                </tr>
              ) : (
                transferGroups.map((group) => {
                  const firstTransfer = group.transfers[0];
                  const expanded = expandedGroups[group.key] ?? false;
                  const totalQuantity = transferQuantitySummary(group.transfers.map(transfer => ({ ...transfer, quantity: Math.abs(transfer.quantity || 0) })));
                  const statuses = [...new Set(group.transfers.map((transfer) => transfer.status))];
                  const syncLogs = group.transfers.map((transfer) => sageSyncLogs[transfer.id]).filter(Boolean);
                  const hasFailedSync = syncLogs.some((log) => log.status === 'failed');
                  const postedCount = syncLogs.filter((log) => transferSyncStatus(log, syncClock).confirmed).length;
                  const allPosted = postedCount === group.transfers.length;
                  const unresolved = syncLogs.filter((log) => !transferSyncStatus(log, syncClock).confirmed)
                    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
                  const groupSyncStage = transferSyncStatus(unresolved.find((log) => log.status === 'failed') || unresolved[0], syncClock);
                  const postedReturns = group.transfers
                    .map((transfer) => reversalsByTransferId[transfer.id])
                    .filter((reversal) => reversal?.status === 'posted') as MaterialTransferReversal[];
                  const sageReferences = [...new Set(group.transfers.map((transfer) => getLineSageReference(
                    transfer.transfer_number,
                    reversalsByTransferId[transfer.id],
                    sageSyncLogs[transfer.id],
                  )))];
                  const transferDate = firstTransfer.transfer_date || firstTransfer.created_at;
                  const requester = (firstTransfer as any).requester?.full_name || (firstTransfer as any).requester?.email || '—';
                  return (
                    <Fragment key={group.key}>
                      <tr
                        className="cursor-pointer bg-white hover:bg-slate-50"
                        onClick={() => toggleTransferGroup(group.key)}
                      >
                        <td className="px-3 py-3 text-sm font-bold text-slate-700">{firstTransfer.purpose || '-'}</td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-1.5 text-sm text-slate-600">
                            {expanded ? <ChevronDown className="h-4 w-4 text-teal-600" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
                            <Calendar className="w-3.5 h-3.5 text-slate-400" />
                            {transferDate ? format(new Date(transferDate), 'dd MMM yyyy') : '-'}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <p className="text-sm font-bold text-slate-800">{firstTransfer.warehouses?.name || 'Raw Materials'} <span className="font-normal text-slate-400">to</span> Production</p>
                          <p className="text-xs text-slate-500">{group.transfers.length === 1 ? 'Single-material transfer' : 'Grouped material transfer bundle'}</p>
                        </td>
                        <td className="px-3 py-3 text-right text-sm font-bold text-slate-700">{group.transfers.length}</td>
                        <td className="px-3 py-3 text-right text-sm font-bold text-slate-700">{totalQuantity}</td>
                        <td className="px-3 py-3 text-xs font-medium text-slate-700">{requester}</td>
                        <td className="px-3 py-3">
                          {postedReturns.length === group.transfers.length && postedReturns.length > 0
                            ? <ReturnToRmBadge reversal={postedReturns[0]} />
                            : postedReturns.length > 0
                              ? <span className="inline-flex rounded-full border border-orange-200 bg-orange-50 px-2.5 py-1 text-[11px] font-bold text-orange-700">{postedReturns.length} returned to RM</span>
                              : statuses.length === 1
                                ? <MaterialTransferStatusBadge status={statuses[0] || 'pending'} />
                                : <span className="inline-flex rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-600">Mixed status</span>}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-slate-600">
                          <span title={sageReferences.join('\n')}>
                            {sageReferences.length === 1 ? sageReferences[0] : `${sageReferences.length} line refs`}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <span className={`text-xs font-semibold ${hasFailedSync || groupSyncStage.delayed ? 'text-rose-700' : allPosted ? 'text-emerald-700' : 'text-amber-800'}`}>
                            {allPosted ? 'Sage posting confirmed' : groupSyncStage.label}
                            <span className="mt-1 block">{postedCount}/{group.transfers.length} lines confirmed</span>
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <button
                            onClick={(e) => { e.stopPropagation(); toggleTransferGroup(group.key); }}
                            className="rounded-lg p-1.5 transition-colors hover:bg-slate-100"
                            title={expanded ? 'Hide materials' : 'Show materials'}
                            aria-label={expanded ? 'Hide materials' : 'Show materials'}
                          >
                            {expanded ? <ChevronDown className="h-4 w-4 text-teal-600" /> : <Eye className="h-4 w-4 text-slate-500" />}
                          </button>
                        </td>
                      </tr>
                      {expanded && (
                        <tr key={`${group.key}-details`} className="bg-slate-50/70">
                          <td colSpan={10} className="px-5 py-3">
                            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                              <table className="w-full text-xs">
                                <thead className="bg-slate-50 text-left text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                                  <tr>
                                    <th className="px-3 py-2">Material</th>
                                    <th className="px-3 py-2 text-right">Quantity</th>
                                    <th className="px-3 py-2 text-right">RM balance</th>
                                    <th className="px-3 py-2 text-right">Buffer balance</th>
                                    <th className="px-3 py-2">Status</th>
                                    <th className="px-3 py-2">Sage reference</th>
                                    <th className="px-3 py-2">Sage</th>
                                    <th className="px-3 py-2" />
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {group.transfers.map((transfer) => {
                                    const quantity = Math.abs(transfer.quantity || 0);
                                    const reversal = reversalsByTransferId[transfer.id];
                                    const sageReference = getLineSageReference(transfer.transfer_number, reversal, sageSyncLogs[transfer.id]);
                                    return (
                                      <tr key={transfer.id} className="hover:bg-slate-50">
                                        <td className="px-3 py-2 font-semibold text-slate-800">
                                          {transfer.raw_materials?.name || '-'} <span className="font-mono text-slate-400">{transfer.raw_materials?.code || ''}</span>
                                        </td>
                                        <td className="px-3 py-2 text-right font-mono font-bold text-slate-700">{quantity.toLocaleString()} {transfer.unit || 'kg'}</td>
                                        <td className="px-3 py-2 text-right font-mono text-slate-600">{(rmWarehouseBalances[transfer.raw_material_id] ?? 0).toLocaleString()} {transfer.unit || 'kg'}</td>
                                        <td className="px-3 py-2 text-right font-mono text-emerald-700">{(bufferWarehouseBalances[transfer.raw_material_id] ?? 0).toLocaleString()} {transfer.unit || 'kg'}</td>
                                        <td className="px-3 py-2">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <MaterialTransferStatusBadge status={transfer.status || 'pending'} reversal={reversal} />
                                          </div>
                                        </td>
                                        <td className="max-w-[190px] truncate px-3 py-2 font-mono text-[11px] text-slate-600" title={sageReference}>{sageReference}</td>
                                        <td className="px-3 py-2"><div className="flex items-center gap-2"><SageSyncBadge log={sageSyncLogs[transfer.id]} />{canRetrySage && sageSyncLogs[transfer.id]?.status === 'failed' && <button type="button" onClick={(event) => { event.stopPropagation(); retryFailedSageLine(sageSyncLogs[transfer.id]); }} disabled={retryingSageId === sageSyncLogs[transfer.id]?.id} className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2 py-1 text-[10px] font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-60" title="Retry only this failed Sage line"><RotateCcw className={`h-3 w-3 ${retryingSageId === sageSyncLogs[transfer.id]?.id ? 'animate-spin' : ''}`} />Retry line</button>}</div></td>
                                        <td className="px-3 py-2 text-right">
                                          <button onClick={() => setViewTransfer(transfer)} className="rounded-lg p-1.5 transition-colors hover:bg-slate-100" title="View transfer audit" aria-label="View transfer audit">
                                            <Eye className="h-4 w-4 text-slate-500" />
                                          </button>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Transfer Modal */}
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="w-[94vw] max-w-5xl p-0 max-h-[85vh] flex flex-col overflow-hidden bg-white rounded-2xl shadow-2xl border border-slate-200">
          <div className="shrink-0 border-b border-teal-400/25 bg-gradient-to-r from-[#061423] via-[#0b2339] to-[#083b46] text-white px-6 py-4 rounded-t-2xl flex items-center justify-between sticky top-0 z-30">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-teal-500/25 border border-teal-400/40 rounded-xl flex items-center justify-center shadow-md">
                <Truck className="w-5 h-5 text-teal-200" />
              </div>
              <div>
                <h2 className="text-lg font-extrabold tracking-tight">New Material Transfer Request</h2>
                <p className="text-slate-300 text-xs">Transfer raw materials and packaging from RM Warehouse into Production Buffer</p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs font-bold px-3 py-1 rounded-full bg-teal-500/20 text-teal-200 border border-teal-400/35">
                Draft Transfer
              </span>
              <button
                onClick={() => setShowCreate(false)}
                className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 border border-white/15 flex items-center justify-center transition-colors text-white"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {transferError && (
            <div role="alert" className="mx-6 mt-4 flex items-start gap-3 border border-red-200 bg-red-50 p-4 text-red-900 shadow-sm">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-extrabold">Transfer could not be completed</p>
                <p className="mt-1 text-xs text-red-800">If the connection was lost, check the IST register before retrying. An error response does not prove that nothing was saved.</p>
                <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-red-800">
                  {transferError.map((message, index) => <li key={`${message}-${index}`}>{message}</li>)}
                </ul>
              </div>
              <button type="button" onClick={() => setTransferError(null)} className="rounded p-1 text-red-700 hover:bg-red-100" aria-label="Dismiss transfer error">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-6 space-y-5 bg-slate-50">
            {/* Shared Header Fields */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-4 space-y-3 shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <div className="flex items-center gap-2">
                    <Calendar className="w-4 h-4 text-teal-600" />
                    <p className="text-xs font-extrabold text-slate-800 uppercase tracking-wider">Transfer Details & IST</p>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="transfer-document-date" className="text-xs font-semibold text-slate-600 mb-1 block">Transfer Date *</label>
                    <input
                      id="transfer-document-date"
                      type="date"
                      value={sharedForm.transfer_date}
                      onChange={(e) => setSharedForm({ ...sharedForm, transfer_date: e.target.value })}
                      className="w-full px-3.5 py-2 border border-slate-300 rounded-xl text-xs font-medium focus:ring-2 focus:ring-teal-500 outline-none bg-white"
                      required
                    />
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-slate-600 mb-1 block">IST reference *</label>
                    <div className="flex overflow-hidden rounded-xl border border-slate-300 bg-white focus-within:ring-2 focus-within:ring-teal-500">
                      <span className="flex items-center border-r border-slate-200 bg-slate-50 px-3.5 text-xs font-bold text-slate-600">HFIST</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={sharedForm.purpose.replace(/^HFIST/i, '')}
                        onChange={(e) => {
                          const digits = e.target.value.replace(/\D/g, '');
                          setSharedForm({ ...sharedForm, purpose: digits ? `HFIST${digits}` : '' });
                        }}
                        className="min-w-0 flex-1 px-3.5 py-2 text-xs font-medium outline-none"
                        placeholder="11589"
                        aria-label="IST number"
                        required
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-slate-600 mb-1 block">Production Order (Optional)</label>
                    <SearchableSelect
                      value={sharedForm.production_order_id}
                      onChange={(nextOrderId) => setSharedForm({ ...sharedForm, production_order_id: nextOrderId })}
                      options={[
                        { value: '', label: 'None (general RM transfer)', subtitle: 'Not tied to a specific production order' },
                        ...productionOrders.map((order) => ({
                          value: order.id,
                          label: order.batch_number,
                          subtitle: `Status: ${order.status}`,
                        })),
                      ]}
                      title="Link Production Order (Optional)"
                      placeholder="Select order (optional)"
                      searchPlaceholder="Search batch number or status..."
                      emptyMessage="No active production order matches."
                      ariaLabel="Production Order"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-slate-600 mb-1 block">Notes</label>
                    <input
                      type="text"
                      value={sharedForm.notes}
                      onChange={(e) => setSharedForm({ ...sharedForm, notes: e.target.value })}
                      className="w-full px-3.5 py-2 border border-slate-300 rounded-xl text-xs font-medium focus:ring-2 focus:ring-teal-500 outline-none bg-white"
                      placeholder="Additional notes..."
                    />
                  </div>
                </div>
              </div>

              {/* Transfer Route Visual Card */}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3 shadow-sm flex flex-col justify-between">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <div className="flex items-center gap-2">
                    <ArrowRight className="w-4 h-4 text-teal-600" />
                    <p className="text-xs font-extrabold text-slate-800 uppercase tracking-wider">Transfer Route</p>
                  </div>
                  <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700">Auto Route</span>
                </div>

                <div className="space-y-2 text-xs">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                    <p className="text-[10px] text-slate-500 uppercase font-bold">From Source</p>
                    <p className="text-xs font-bold text-slate-900 mt-0.5">Raw Materials Warehouse (RM - 18)</p>
                  </div>
                  <div className="flex justify-center">
                    <ArrowRight className="w-4 h-4 text-teal-600" />
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                    <p className="text-[10px] text-slate-500 uppercase font-bold">To Destination</p>
                    <p className="text-xs font-bold text-slate-900 mt-0.5">Production Floor (via Buffer)</p>
                  </div>
                </div>
              </div>
            </div>

            {/* Transfer Line Items */}
            <div className="rounded-2xl border border-teal-200/80 bg-white p-4 space-y-3 shadow-sm">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <div className="flex items-center gap-2">
                  <Package className="w-4 h-4 text-teal-600" />
                  <p className="text-xs font-extrabold text-slate-800 uppercase tracking-wider">Materials to Transfer</p>
                </div>
                    <span className="text-[11px] font-semibold text-slate-500">
                      {transferLines.length} line{transferLines.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-slate-500">A fresh read from Sage RM is required before these transfers can be created.</p>
                  {refreshingTransferStock && <p role="status" className="mt-2 flex items-center gap-2 text-sm font-semibold text-teal-800"><Loader2 className="h-4 w-4 animate-spin shrink-0" />{stockCheckStatus}</p>}

              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <div className="min-w-[700px]">
                  <div className="grid grid-cols-[44px_minmax(0,1.45fr)_minmax(180px,0.9fr)_44px] items-center gap-3 bg-slate-50 px-3 py-2.5 border-b border-slate-200">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">#</span>
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Raw material *</span>
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Transfer quantity *</span>
                    <span className="sr-only">Actions</span>
                  </div>

                  <div className="divide-y divide-slate-200 bg-white">
                    {transferLines.map((line, index) => {
                      const material = rawMaterials.find(m => m.id === line.raw_material_id);
                      const sageRmBalance = rmWarehouseBalances[line.raw_material_id] || 0;
                      const bufferBalance = bufferWarehouseBalances[line.raw_material_id] || 0;
                      const rmBalance = Math.max(0, sageRmBalance - bufferBalance);
                      const insufficient = line.quantity > rmBalance;
                      return (
                        <div key={line.id} className="grid grid-cols-[44px_minmax(0,1.45fr)_minmax(180px,0.9fr)_44px] items-start gap-3 px-3 py-3 hover:bg-slate-50/70 transition-colors">
                          <span className="pt-2 text-xs font-extrabold text-slate-400">{index + 1}</span>
                          <SageMaterialPicker
                            selectedMaterialId={line.raw_material_id}
                            materials={rawMaterials}
                            rmBalances={rmWarehouseBalances}
                            rmSyncedAt={rmWarehouseSyncedAt}
                            bufferBalances={bufferWarehouseBalances}
                            selectedMaterialIds={new Set(
                              transferLines
                                .filter((otherLine) => otherLine.id !== line.id && Boolean(otherLine.raw_material_id))
                                .map((otherLine) => otherLine.raw_material_id),
                            )}
                            open={openMaterialPickerId === line.id}
                            onOpenChange={(open) => setOpenMaterialPickerId(open ? line.id : null)}
                            onSelect={(materialId) => updateTransferLine(line.id, 'raw_material_id', materialId)}
                          />
                          <div>
                            <input
                              aria-label={`Transfer quantity for line ${index + 1}`}
                              type="number"
                              value={line.quantity || ''}
                              onChange={(e) => updateTransferLine(line.id, 'quantity', e.target.value ? parseFloat(e.target.value) : 0)}
                              className={`w-full px-3 py-2.5 border rounded-lg text-xs font-mono font-bold focus:ring-2 focus:ring-teal-500 outline-none bg-white ${
                                insufficient ? 'border-red-400 bg-red-50 text-red-900' : 'border-slate-300'
                              }`}
                              placeholder="0.00"
                              step="0.01"
                            />
                            {line.raw_material_id && insufficient && (
                              <p className="mt-1 text-[10px] font-bold text-red-600">Exceeds RM stock: {rmBalance.toLocaleString()} {material?.unit}</p>
                            )}
                            {line.raw_material_id && !insufficient && (
                              <p className="mt-1 text-[10px] font-semibold text-slate-500">
                                After transfer: {(rmBalance - Number(line.quantity || 0)).toLocaleString()} {material?.unit}
                              </p>
                            )}
                            {line.raw_material_id && rmWarehouseSyncedAt[line.raw_material_id] && (
                              <p className="mt-1 text-[10px] text-slate-400">Last Sage snapshot: {format(new Date(rmWarehouseSyncedAt[line.raw_material_id]!), 'dd MMM, HH:mm:ss')}</p>
                            )}
                          </div>
                          <button
                            onClick={() => removeTransferLine(line.id)}
                            disabled={transferLines.length === 1}
                            className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg text-red-600 transition-colors hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-30"
                            title="Remove line"
                            aria-label={`Remove material line ${index + 1}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  <div ref={linesBottomRef} />
                  <button
                    type="button"
                    onClick={addTransferLine}
                    className="flex w-full items-center justify-center gap-2 border-t border-slate-200 bg-white px-3 py-3 text-xs font-bold text-teal-700 transition-colors hover:bg-teal-50"
                  >
                    <Plus className="w-4 h-4 stroke-[3]" />
                    Add line
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="sticky bottom-0 z-30 bg-white border-t border-slate-200 px-6 py-3.5 flex items-center justify-between rounded-b-2xl shadow-lg">
            <span className="text-xs text-slate-500 font-medium">
              {transferLines.filter(l => l.raw_material_id && l.quantity > 0).length} Material Line(s) Ready
            </span>
            <div className="flex gap-3">
              <button
                onClick={() => setShowCreate(false)}
                className="px-5 py-2.5 border border-slate-300 rounded-xl text-slate-700 hover:bg-slate-50 text-xs font-bold transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={createTransfers}
                disabled={
                  saving ||
                  !isValidTransferDocumentDate(sharedForm.transfer_date) ||
                  !sharedForm.purpose ||
                  transferLines.filter(l => l.raw_material_id && l.quantity > 0).length === 0
                }
                className="px-6 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-bold text-xs transition-all shadow-md disabled:opacity-50"
              >
                {refreshingTransferStock
                  ? 'Checking live Sage stock...'
                  : saving
                    ? 'Creating Transfers...'
                    : `Create ${transferLines.filter(l => l.raw_material_id && l.quantity > 0).length} Transfer(s)`}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Success Message Banner */}
      {successMessage && (
        <div className="fixed top-4 right-4 bg-emerald-500 text-slate-950 font-bold border border-emerald-400 rounded-2xl p-4 flex items-center gap-3 shadow-2xl z-50">
          <CheckCircle className="w-5 h-5 text-slate-950" />
          <p className="text-xs">{successMessage}</p>
        </div>
      )}

      <Dialog open={returnTransfer !== null} onOpenChange={(open) => { if (!open) closeReturnToRmDialog(); }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-md overflow-hidden rounded-xl border border-slate-200 bg-white p-0 shadow-2xl">
          {returnTransfer && (
            <form onSubmit={(event) => { event.preventDefault(); void returnCompletedTransferToRm(returnTransfer, returnReason); }}>
              <div className="border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-orange-500 text-white">
                    <RotateCcw className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-base font-extrabold">Return to RM</h2>
                    <p className="mt-0.5 text-xs text-slate-300">Sage-confirmed warehouse return</p>
                  </div>
                </div>
              </div>

              <div className="space-y-5 px-5 py-5">
                <div className="grid grid-cols-[1fr_auto] gap-4 border-y border-slate-100 py-3 text-sm">
                  <div>
                    <p className="font-bold text-slate-900">{returnTransfer.raw_materials?.name || 'Material'}</p>
                    <p className="mt-0.5 font-mono text-xs font-semibold text-slate-500">{returnTransfer.raw_materials?.code || ''}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-mono text-lg font-extrabold text-slate-900">{Math.abs(returnTransfer.quantity || 0).toLocaleString()}</p>
                    <p className="text-xs font-semibold text-slate-500">{returnTransfer.unit || 'kg'} · PD to RM</p>
                  </div>
                </div>

                <div>
                  <label htmlFor="return-to-rm-reason" className="mb-2 block text-xs font-bold text-slate-700">Return reason</label>
                  <textarea
                    id="return-to-rm-reason"
                    value={returnReason}
                    onChange={(event) => { setReturnReason(event.target.value); setReturnDialogError(null); }}
                    placeholder="Why is this material being returned?"
                    rows={3}
                    autoFocus
                    className="w-full resize-none rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-orange-500 focus:ring-2 focus:ring-orange-100"
                  />
                  {returnDialogError && <p className="mt-2 text-xs font-semibold text-rose-700">{returnDialogError}</p>}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
                <button type="button" onClick={closeReturnToRmDialog} disabled={saving || refreshingReturnStock} className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-60">
                  Cancel
                </button>
                <button type="submit" disabled={saving || refreshingReturnStock || !returnReason.trim()} className="inline-flex items-center gap-2 rounded-lg bg-orange-600 px-3.5 py-2 text-xs font-bold text-white transition-colors hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-60">
                  {saving || refreshingReturnStock ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                  Confirm return
                </button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* View Transfer Details & Approval Modal */}
      <Dialog open={viewTransfer !== null} onOpenChange={() => setViewTransfer(null)}>
        <DialogContent className="w-[94vw] max-w-5xl p-0 max-h-[85vh] flex flex-col overflow-hidden bg-white rounded-2xl shadow-2xl border border-slate-200">
          <div className="shrink-0 border-b bg-slate-900 text-white px-6 py-4 rounded-t-2xl flex items-center justify-between sticky top-0 z-30">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-indigo-600 rounded-xl flex items-center justify-center shadow-md">
                <Eye className="w-5 h-5 text-white" />
              </div>
              <div>
                <h2 className="text-lg font-extrabold tracking-tight">Material Transfer Audit</h2>
                <p className="text-slate-400 text-xs">Verify transfer parameters, buffer status, and handover history</p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <MaterialTransferStatusBadge status={viewTransfer?.status || 'pending'} reversal={viewTransfer ? reversalsByTransferId[viewTransfer.id] : undefined} />
              {viewTransfer && canReverseTransfer && viewTransfer.status === 'in_buffer' && (
                <button
                  onClick={() => reverseTransfer(viewTransfer)}
                  disabled={saving}
                  className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-red-700 disabled:opacity-50"
                  title="Reverse this transfer and return the quantity to RM Warehouse"
                >
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  Reverse transfer
                </button>
              )}
              {viewTransfer && canReturnCompletedTransfer && viewTransfer.status === 'received' && sageSyncLogs[viewTransfer.id]?.status === 'success' && (!reversalsByTransferId[viewTransfer.id] || reversalsByTransferId[viewTransfer.id].status === 'failed') && (
                <button
                  onClick={() => openReturnToRmDialog(viewTransfer)}
                  disabled={saving || refreshingReturnStock}
                  className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 transition-colors hover:bg-amber-100 disabled:opacity-50"
                  title="Post a new Sage-confirmed return from Production to RM for this completed transfer"
                >
                  {saving || refreshingReturnStock ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                  {reversalsByTransferId[viewTransfer.id]?.status === 'failed' ? 'Retry return to RM' : 'Return to RM'}
                </button>
              )}
              {viewTransfer && canAddIstLine && viewTransfer.status === 'in_buffer' && (
                <button
                  type="button"
                  onClick={() => addMaterialLineToIst(viewTransfer)}
                  disabled={saving}
                  className="inline-flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 px-4 py-2 text-xs font-bold text-teal-800 hover:bg-teal-100 disabled:opacity-50"
                  title="Add a new audited material line to this IST"
                >
                  <Plus className="h-4 w-4" />
                  Add line to IST
                </button>
              )}
              <button
                onClick={() => setViewTransfer(null)}
                className="w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center justify-center transition-colors text-slate-400 hover:text-white"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-slate-50">
            {viewTransfer && (
              <>
                {returnOutcome?.transferId === viewTransfer.id && (() => {
                  const isProgress = returnOutcome.tone === 'progress';
                  const isSuccess = returnOutcome.tone === 'success';
                  const tone = isProgress
                    ? 'border-sky-200 bg-sky-50 text-sky-900'
                    : isSuccess
                      ? 'border-orange-200 bg-orange-50 text-orange-900'
                      : 'border-rose-200 bg-rose-50 text-rose-900';
                  const iconTone = isProgress
                    ? 'bg-sky-100 text-sky-700'
                    : isSuccess
                      ? 'bg-orange-100 text-orange-700'
                      : 'bg-rose-100 text-rose-700';
                  return (
                    <div className={`flex items-start justify-between gap-4 border px-4 py-3 shadow-sm ${tone}`} role="status">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${iconTone}`}>
                          {isProgress ? <Loader2 className="h-4 w-4 animate-spin" /> : isSuccess ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm font-black">{returnOutcome.title}</p>
                          <p className="mt-0.5 text-xs leading-5 text-current/80">{returnOutcome.message}</p>
                        </div>
                      </div>
                      {!isProgress && <button type="button" onClick={() => setReturnOutcome(null)} className="shrink-0 p-1 text-current/60 transition-colors hover:text-current" aria-label="Dismiss return notification"><X className="h-4 w-4" /></button>}
                    </div>
                  );
                })()}

                {/* Top Stat Cards */}
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Material Name</p>
                    <p className="mt-1 text-base font-black text-slate-900">{viewTransfer.raw_materials?.name || '-'}</p>
                    <p className="text-xs font-mono font-bold text-teal-700">{viewTransfer.raw_materials?.code || ''}</p>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Transfer Quantity</p>
                    <p className="mt-1 text-2xl font-black text-slate-900 font-mono">
                      {Math.abs(viewTransfer.quantity || 0).toLocaleString()} <span className="text-xs font-semibold text-slate-600">{viewTransfer.unit || 'kg'}</span>
                    </p>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Current Status</p>
                    <div className="mt-1.5">
                      <MaterialTransferStatusBadge status={viewTransfer.status || 'pending'} reversal={reversalsByTransferId[viewTransfer.id]} />
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Sage Posting</p>
                    <div className="mt-1.5">
                      <SageSyncBadge log={sageSyncLogs[viewTransfer.id]} />
                    </div>
                    <p className="mt-2 text-[11px] font-medium text-slate-500 leading-snug">
                      {sageSyncLogs[viewTransfer.id]?.message || getSageSyncText(sageSyncLogs[viewTransfer.id])}
                    </p>
                  </div>
                </div>

                <ReturnToRmProgress reversal={reversalsByTransferId[viewTransfer.id]} />

                {/* 2-Column Main Section */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {/* Left Column: Route & Info */}
                  <div className="space-y-4">
                    <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3.5 shadow-sm">
                      <div className="flex items-center gap-2 border-b border-slate-100 pb-2.5">
                        <ArrowRight className="w-4 h-4 text-teal-600" />
                        <h3 className="text-xs font-black text-slate-900 uppercase tracking-wider">Transfer Route</h3>
                      </div>
                      <div className="grid grid-cols-2 gap-3 text-xs">
                        <div>
                          <span className="text-slate-400 block font-medium">From Warehouse:</span>
                          <span className="font-bold text-slate-900">{viewTransfer.warehouses?.name || 'Raw Materials Warehouse'}</span>
                        </div>
                        <div>
                          <span className="text-slate-400 block font-medium">To Location:</span>
                          <span className="font-bold text-slate-900">{viewTransfer.to_location || 'Production Floor'}</span>
                        </div>
                        <div>
                          <span className="text-slate-400 block font-medium">Transfer Date:</span>
                          <span className="font-bold text-slate-900">
                            {viewTransfer.transfer_date || viewTransfer.created_at ? format(new Date(viewTransfer.transfer_date || viewTransfer.created_at), 'dd MMM yyyy') : '-'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400 block font-medium">IST reference:</span>
                          <span className="font-bold text-slate-900">{viewTransfer.purpose || '-'}</span>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3.5 shadow-sm">
                      <div className="flex items-center gap-2 border-b border-slate-100 pb-2.5">
                        <Factory className="w-4 h-4 text-indigo-600" />
                        <h3 className="text-xs font-black text-slate-900 uppercase tracking-wider">Notes & Remarks</h3>
                      </div>
                      <p className="text-xs text-slate-800 font-medium">{viewTransfer.notes || 'No additional notes recorded.'}</p>
                      {viewTransfer.rejection_reason && (
                        <div className="bg-red-50 border border-red-200 rounded-xl p-3.5 mt-2">
                          <p className="text-xs font-bold text-red-800 mb-1">Rejection Reason</p>
                          <p className="text-xs text-red-700 font-medium">{viewTransfer.rejection_reason}</p>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Approval history is visible to RM; Production receives the action in its own workspace. */}
                  <div className="space-y-4">
                    {viewTransfer.status === 'in_buffer' && canReceiveInProduction && (
                      <div className="rounded-xl border border-teal-200 bg-teal-50 p-5">
                        <p className="text-xs font-bold uppercase tracking-wide text-teal-800">Production receipt pending</p>
                        <p className="mt-1 text-sm text-slate-700">This transfer is ready in the Holding Bay. Receipt approval is performed in Incoming Materials.</p>
                        <Link to="/incoming-materials" onClick={() => setViewTransfer(null)} className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-teal-800 hover:text-teal-950">
                          Open Incoming Materials <ArrowRight className="h-4 w-4" />
                        </Link>
                      </div>
                    )}
                    {/* Approval Timeline Card */}
                    <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3 shadow-sm">
                      <div className="flex items-center gap-2 border-b border-slate-100 pb-2.5">
                        <Calendar className="w-4 h-4 text-slate-600" />
                        <h3 className="text-xs font-black text-slate-900 uppercase tracking-wider">Approval Audit History</h3>
                      </div>
                      <ApprovalHistory entityType="material_transfer" entityId={viewTransfer.id} />
                      <ReturnToRmTimeline
                        reversal={reversalsByTransferId[viewTransfer.id]}
                        originalSageLog={sageSyncLogs[viewTransfer.id]}
                      />
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="sticky bottom-0 z-30 bg-white border-t border-slate-200 px-6 py-3.5 flex justify-end rounded-b-2xl shadow-lg">
            <button
              onClick={() => setViewTransfer(null)}
              className="px-6 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl transition-colors"
            >
              Close Window
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
