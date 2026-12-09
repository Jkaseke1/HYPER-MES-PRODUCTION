import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileText, Link2, Lock, Printer, RefreshCw, Search, ShieldCheck, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { Formulation, FormulationIngredient } from '../types/database';
import ProductionNoticeModal, { printProductionNoticeWindow, type ProductionNoticeRecord } from '../components/formulations/ProductionNoticeModal';
import StatusBadge from '../components/ui/StatusBadge';

export default function ProductionNoticesPage() {
  const { profile } = useAuth();
  const [loading, setLoading] = useState(true);
  const [formulations, setFormulations] = useState<Formulation[]>([]);
  const [notices, setNotices] = useState<ProductionNoticeRecord[]>([]);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'issue' | 'register'>('issue');
  const [showAllFormulas, setShowAllFormulas] = useState(false);
  const [selectedFormula, setSelectedFormula] = useState<Formulation | null>(null);
  const [selectedIngs, setSelectedIngs] = useState<FormulationIngredient[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [orders, setOrders] = useState<{ id: string; order_number: string; status: string; formulation_id: string | null }[]>([]);
  const [linkingNotice, setLinkingNotice] = useState<ProductionNoticeRecord | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [manualMfpRef, setManualMfpRef] = useState('');
  const [savingLink, setSavingLink] = useState(false);

  const userRole = (profile?.role || '').toLowerCase();
  const userEmail = (profile?.email || '').toLowerCase();
  const isFinanceOrMd =
    userRole.includes('admin') ||
    userRole.includes('finance') ||
    userRole === 'finance_manager' ||
    userRole.includes('md') ||
    userRole.includes('managing_director') ||
    userRole.includes('director') ||
    userRole.includes('accountant') ||
    userEmail.includes('jonga') ||
    userRole === 'administrator';

  const loadAll = useCallback(async () => {
    setLoading(true);
    const [fRes, nRes, oRes] = await Promise.all([
      supabase.from('formulations').select('*').neq('status', 'archived').order('name'),
      supabase.from('formula_production_notices').select('*').order('issued_at', { ascending: false }).limit(200),
      supabase.from('production_orders').select('id, order_number, status, formulation_id').order('created_at', { ascending: false }).limit(150),
    ]);
    if (!fRes.error && fRes.data) setFormulations(fRes.data as Formulation[]);
    if (!nRes.error && nRes.data) setNotices(nRes.data as ProductionNoticeRecord[]);
    if (!oRes.error && oRes.data) setOrders(oRes.data as any);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openNoticeBuilder = async (f: Formulation) => {
    const { data, error } = await supabase
      .from('formulation_ingredients')
      .select('*, raw_materials(id, name, code, unit, category, cost_per_unit, current_stock)')
      .eq('formulation_id', f.id)
      .order('sort_order');
    if (error) {
      toast.error(`Failed loading ingredients: ${error.message}`);
      return;
    }
    setSelectedFormula(f);
    setSelectedIngs((data || []) as FormulationIngredient[]);
    setModalOpen(true);
  };

  const latestByCode = useMemo(() => {
    const map = new Map<string, Formulation>();
    for (const f of formulations) {
      const key = f.code || f.name;
      const cur = map.get(key);
      if (!cur || Number(f.version || 0) > Number(cur.version || 0)) {
        map.set(key, f);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [formulations]);

  const issuedFormulaCodes = useMemo(() => new Set(notices.map((n) => n.formulation_code)), [notices]);

  const isUpdatedFormula = useCallback(
    (f: Formulation) =>
      Number(f.version || 1) > 1 ||
      (f as any).is_daily_active === true ||
      (f.description || '').toLowerCase().includes('[imported from excel]') ||
      issuedFormulaCodes.has(f.code),
    [issuedFormulaCodes]
  );

  const filteredFormulas = useMemo(() => {
    const q = search.trim().toLowerCase();
    // Searching always searches ALL formulas so Finance/MD can fetch any formula to edit & print.
    if (q) {
      return latestByCode.filter((f) => f.name.toLowerCase().includes(q) || f.code.toLowerCase().includes(q));
    }
    if (showAllFormulas) return latestByCode;
    return latestByCode
      .filter(isUpdatedFormula)
      .sort((a, b) => new Date(b.updated_at || b.created_at).getTime() - new Date(a.updated_at || a.created_at).getTime());
  }, [latestByCode, search, showAllFormulas, isUpdatedFormula]);

  const filteredNotices = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return notices;
    return notices.filter(
      (n) =>
        n.serial_number.toLowerCase().includes(q) ||
        n.formulation_name.toLowerCase().includes(q) ||
        n.formulation_code.toLowerCase().includes(q)
    );
  }, [notices, search]);

  if (!isFinanceOrMd) {
    const orderById = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders]);

  const openLinkModal = (notice: ProductionNoticeRecord) => {
    setLinkingNotice(notice);
    setSelectedOrderId(notice.production_order_id || '');
    setManualMfpRef(notice.verification_notes ? notice.verification_notes.replace(/^Completed on\s+/i, '') : '');
  };

  const handleLinkMfp = async () => {
    if (!linkingNotice) return;
    setSavingLink(true);
    try {
      const picked = selectedOrderId ? orderById.get(selectedOrderId) : null;
      const mfpLabel = picked?.order_number || manualMfpRef.trim();
      const { error } = await supabase
        .from('formula_production_notices')
        .update({
          production_order_id: selectedOrderId || null,
          status: 'verified',
          verified_by: profile?.id || null,
          verified_at: new Date().toISOString(),
          verification_notes: mfpLabel ? `Completed on ${mfpLabel}` : 'Marked completed',
        })
        .eq('id', linkingNotice.id);

      if (error) throw error;
      toast.success(`Marked ${linkingNotice.serial_number} completed${mfpLabel ? ` (${mfpLabel})` : ''}`);
      setLinkingNotice(null);
      await loadAll();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update Production Notice');
    } finally {
      setSavingLink(false);
    }
  };

  return (
      <div className="p-6 max-w-2xl mx-auto">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center">
          <Lock className="h-8 w-8 text-amber-600 mx-auto" />
          <h2 className="mt-3 text-lg font-extrabold text-slate-900">Finance &amp; MD Access Only</h2>
          <p className="mt-1 text-sm text-slate-600">
            Production Notice issuance, formula scaling, and serial control are restricted to Finance and Managing Director roles.
          </p>
        </div>
      </div>
    );
  }

  const orderById = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders]);

  const openLinkModal = (notice: ProductionNoticeRecord) => {
    setLinkingNotice(notice);
    setSelectedOrderId(notice.production_order_id || '');
    setManualMfpRef(notice.verification_notes ? notice.verification_notes.replace(/^Completed on\s+/i, '') : '');
  };

  const handleLinkMfp = async () => {
    if (!linkingNotice) return;
    setSavingLink(true);
    try {
      const picked = selectedOrderId ? orderById.get(selectedOrderId) : null;
      const mfpLabel = picked?.order_number || manualMfpRef.trim();
      const { error } = await supabase
        .from('formula_production_notices')
        .update({
          production_order_id: selectedOrderId || null,
          status: 'verified',
          verified_by: profile?.id || null,
          verified_at: new Date().toISOString(),
          verification_notes: mfpLabel ? `Completed on ${mfpLabel}` : 'Marked completed',
        })
        .eq('id', linkingNotice.id);

      if (error) throw error;
      toast.success(`Marked ${linkingNotice.serial_number} completed${mfpLabel ? ` (${mfpLabel})` : ''}`);
      setLinkingNotice(null);
      await loadAll();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update Production Notice');
    } finally {
      setSavingLink(false);
    }
  };

  return (
    <div className="space-y-5 p-1 sm:p-4 lg:p-6 max-w-[1600px] mx-auto">
      <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] text-white shadow-xl shadow-slate-950/15">
        <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-500/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4 px-5 py-5 lg:px-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="border border-amber-400/50 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-amber-200">
                Finance &amp; MD Controlled
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                <ShieldCheck className="h-3 w-3" /> Incremental Serials (PN-YYYY-XXXX)
              </span>
            </div>
            <h1 className="mt-2 text-2xl font-extrabold tracking-tight text-white">Production Notices</h1>
            <p className="mt-1 max-w-2xl text-xs sm:text-sm text-slate-300">
              Scale batch quantities, highlight formula changes, and print serialized mill-floor specification sheets (Mix 1–15).
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-white/10 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-2 rounded-xl border border-slate-200/80 bg-slate-100/80 p-1.5">
            <button
              type="button"
              onClick={() => setTab('issue')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs sm:text-sm font-semibold transition-colors ${tab === 'issue' ? 'bg-[#0c1b2a] text-white shadow-2xs' : 'text-slate-600 hover:bg-white'}`}
            >
              <Printer className="h-4 w-4" />
              <span>{search.trim() ? `Search Results (${filteredFormulas.length})` : showAllFormulas ? `All Formulas (${filteredFormulas.length})` : `Updated / Active (${filteredFormulas.length})`}</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('register')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs sm:text-sm font-semibold transition-colors ${tab === 'register' ? 'bg-[#0c1b2a] text-white shadow-2xs' : 'text-slate-600 hover:bg-white'}`}
            >
              <FileText className="h-4 w-4" />
              <span>Issued Serial Log ({notices.length})</span>
            </button>
          </div>
          {tab === 'issue' && !search.trim() && (
            <button
              type="button"
              onClick={() => setShowAllFormulas((v) => !v)}
              className={`rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${showAllFormulas ? 'border-teal-600 bg-teal-50 text-teal-800' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
            >
              {showAllFormulas ? 'Show Updated Only' : `Fetch Any Formula (${latestByCode.length})`}
            </button>
          )}
        </div>

        <div className="relative w-full sm:w-80">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search any formula to fetch & edit, or PN serial..."
            className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-teal-600"
          />
        </div>
      </div>

      {tab === 'issue' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-left">Formula</th>
                  <th className="px-4 py-3 text-left">Code</th>
                  <th className="px-4 py-3 text-center">Ver</th>
                  <th className="px-4 py-3 text-right">Base Mix</th>
                  <th className="px-4 py-3 text-center">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredFormulas.map((f) => (
                  <tr key={f.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-semibold text-slate-900">
                      {f.name}
                      {(f.description || '').toLowerCase().includes('[imported from excel]') && (
                        <span className="ml-2 rounded bg-teal-50 border border-teal-200 px-1.5 py-0.5 text-[10px] font-bold text-teal-700">Excel Imported</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">{f.code}</td>
                    <td className="px-4 py-3 text-center font-mono text-xs">v{f.version}</td>
                    <td className="px-4 py-3 text-right font-mono">{Number(f.batch_size).toLocaleString()} {f.batch_unit}</td>
                    <td className="px-4 py-3 text-center"><StatusBadge status={f.status} /></td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => void openNoticeBuilder(f)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#f39200] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#d98100]"
                      >
                        <Printer className="h-3.5 w-3.5" /> Scale &amp; Print Notice
                      </button>
                    </td>
                  </tr>
                ))}
                {!filteredFormulas.length && (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-sm text-slate-500">No formulas match your search.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'register' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
          {filteredNotices.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">No Production Notices issued yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-left">Serial #</th>
                    <th className="px-4 py-3 text-left">Formula</th>
                    <th className="px-4 py-3 text-center">Ver</th>
                    <th className="px-4 py-3 text-right">Batch Qty</th>
                    <th className="px-4 py-3 text-left">Formula Status</th>
                    <th className="px-4 py-3 text-left">Floor Status</th>
                    <th className="px-4 py-3 text-left">Issued By</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredNotices.map((n) => {
                    const linkedOrder = n.production_order_id ? orderById.get(n.production_order_id) : null;
                    const isDone = n.status === 'verified' || Boolean(n.production_order_id);
                    const doneRef = linkedOrder?.order_number || (n.verification_notes ? n.verification_notes.replace(/^Completed on\s+/i, '') : '');
                    return (
                    <tr key={n.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono font-bold text-slate-900">{n.serial_number}</td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-800">{n.formulation_name}</div>
                        <div className="font-mono text-[11px] text-slate-400">{n.formulation_code}</div>
                      </td>
                      <td className="px-4 py-3 text-center font-mono text-xs">v{n.version}</td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-slate-900">{Number(n.target_batch_qty).toLocaleString()} {n.batch_unit}</td>
                      <td className="px-4 py-3 text-xs">
                        {n.is_formula_changed ? (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 font-bold text-amber-800">
                            <AlertTriangle className="h-3 w-3" /> Changed
                          </span>
                        ) : (
                          <span className="text-slate-400">Standard</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {isDone ? (
                          <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 font-bold text-emerald-800">
                            <CheckCircle2 className="h-3 w-3" /> Done{doneRef ? ` · ${doneRef}` : ''}
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-600">
                            Open on Floor
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        <div>{n.issued_by_name || 'Finance / MD'}</div>
                        <div className="text-[11px] text-slate-400">{new Date(n.issued_at).toLocaleString()}</div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openLinkModal(n)}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                              isDone
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                : 'border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100'
                            }`}
                          >
                            <Link2 className="h-3.5 w-3.5" /> {isDone ? 'Edit MFP' : 'Link MFP / Done'}
                          </button>
                          <button
                            type="button"
                            onClick={() => printProductionNoticeWindow(n)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            <Printer className="h-3.5 w-3.5" /> Reprint
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {selectedFormula && (
        <ProductionNoticeModal
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          formulation={selectedFormula}
          ingredients={selectedIngs}
          previousVersion={
            formulations
              .filter((v) => v.code === selectedFormula.code && v.id !== selectedFormula.id && Number(v.version) < Number(selectedFormula.version))
              .sort((a, b) => Number(b.version) - Number(a.version))[0] || null
          }
          issuedById={profile?.id || null}
          issuedByName={profile?.full_name || profile?.email?.split('@')[0] || 'Finance / MD'}
          onNoticeIssued={() => void loadAll()}
        />
      )}

      {linkingNotice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onClick={() => setLinkingNotice(null)}>
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Link MFP &amp; Mark Completed</h3>
                <p className="font-mono text-xs text-slate-500">{linkingNotice.serial_number} · {linkingNotice.formulation_name}</p>
              </div>
              <button type="button" onClick={() => setLinkingNotice(null)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-sm">
              <div>
                <label className="mb-1 block text-xs font-bold uppercase text-slate-500">Select Production Order (MFP)</label>
                <select
                  value={selectedOrderId}
                  onChange={(e) => setSelectedOrderId(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-600"
                >
                  <option value="">— None / Enter MFP manually —</option>
                  {orders
                    .filter((o) => !linkingNotice.formulation_id || o.formulation_id === linkingNotice.formulation_id)
                    .map((o) => (
                      <option key={o.id} value={o.id}>{o.order_number} ({o.status})</option>
                    ))}
                </select>
              </div>
              {!selectedOrderId && (
                <div>
                  <label className="mb-1 block text-xs font-bold uppercase text-slate-500">Or Type MFP / Batch Ref</label>
                  <input
                    value={manualMfpRef}
                    onChange={(e) => setManualMfpRef(e.target.value)}
                    placeholder="e.g. MFP011114"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-600"
                  />
                </div>
              )}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setLinkingNotice(null)} className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50">
                Cancel
              </button>
              <button
                type="button"
                disabled={savingLink}
                onClick={() => void handleLinkMfp()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-4 py-2 text-xs font-bold text-white hover:bg-teal-800 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> {savingLink ? 'Saving...' : 'Mark Completed'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
