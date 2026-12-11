import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { Package, ArrowRightLeft, RefreshCw, Search, ShieldCheck, ArrowRight, CheckCircle2, Loader2, Filter, Plus, X, ChevronDown } from 'lucide-react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { bagSizeKg, bagsFromKg } from '../lib/bagUnits';
import { useAuth } from '../context/AuthContext';

const WHSE_NAMES: Record<number, string> = {
  18: 'Raw Materials',
  19: 'Production',
  20: 'Finished Goods',
  21: 'Mutare Warehouse',
  17: 'DEB',
};

const EVENT_LABELS: Record<string, string> = {
  production_completed: 'Batch Complete',
  dispatch_delivered: 'Dispatch',
  materials_issued: 'Material Issue',
  grn_confirmed: 'GRN',
  rm_cost_updated: 'RM Cost',
  macropack_manufactured: 'Macropack',
  reconciliation_variance_approved: 'Reconciliation',
};

function fmt(n: number) {
  if (n === 0) return '0';
  return n.toLocaleString('en-GB', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
}

function whseName(id: number, fallback?: string) {
  return WHSE_NAMES[id] || fallback || `Whse ${id}`;
}

function categorizeFgProduct(name: string, code: string): string {
  const text = `${name} ${code}`.toLowerCase();
  if (/macro\s*pack|gmp|pmx|concentrate|con\d/i.test(text)) return 'Concentrates & Macro Packs';
  if (/broiler|bsc|bgp|bfp|bgf|bsg|road\s*runner|rrs|rrf/i.test(text)) return 'Broiler & Poultry';
  if (/layer|lyr|lsm|ldm|lpm/i.test(text)) return 'Layer Feed';
  if (/beef|dairy|cow|calf|bfam|bsum|dcm|calgro/i.test(text)) return 'Beef & Dairy';
  if (/pig|sow|boar|pgm|pbsm|pdbs|pbls/i.test(text)) return 'Pig Feed';
  if (/dog|rabbit|pet|hdc|rbp/i.test(text)) return 'Dog, Rabbit & Specialty';
  return 'Other Finished Goods';
}

type StockRow = any;
type MovementRow = any;

export default function FinishedGoodsPage() {
  const { user } = useAuth();
  const [stock, setStock] = useState<StockRow[]>([]);
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [readyForTransfer, setReadyForTransfer] = useState<any[]>([]);
  const [transferringId, setTransferringId] = useState<string | null>(null);
  const [batchIbtOrder, setBatchIbtOrder] = useState<any | null>(null);
  const [batchIbtNotes, setBatchIbtNotes] = useState('');
  const [standaloneOpen, setStandaloneOpen] = useState(false);
  const [standaloneFormulationId, setStandaloneFormulationId] = useState('');
  const [standaloneBags, setStandaloneBags] = useState('');
  const [standaloneKg, setStandaloneKg] = useState('');
  const [standaloneNotes, setStandaloneNotes] = useState('');
  const [savingStandalone, setSavingStandalone] = useState(false);
  const [fgDropdownOpen, setFgDropdownOpen] = useState(false);
  const [fgSearch, setFgSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [selectedCode, setSelectedCode] = useState<string>('all');
  const [whseFilter, setWhseFilter] = useState<'all' | '17' | '19'>('all');
  const [eventFilter, setEventFilter] = useState<string>('all');
  const [search, setSearch] = useState('');

  const fetchData = async (silent = false) => {
    if (!silent) setLoading(true);
    const [stockRes, moveRes, prodRes, completedOrdersRes, fgTransfersRes] = await Promise.all([
      supabase
        .from('sage_stock_balances')
        .select('sage_code, warehouse_id, quantity, last_synced_at, formulation_id, formulations(name, code, batch_unit)')
        .not('formulation_id', 'is', null)
        .in('warehouse_id', [17, 19, 20])
        .order('sage_code'),
      supabase
        .from('sage_posting_reviews')
        .select('*')
        .not('posted_at', 'is', null)
        .order('posted_at', { ascending: false })
        .limit(200),
      supabase
        .from('production_orders')
        .select('id, batch_number, actual_qty, rejected_qty, sage_mfp_posting_status, sage_mfp_posted_at, sage_mfp_description, updated_at, formulations(name, sage_code)')
        .eq('sage_mfp_posting_status', 'posted')
        .order('sage_mfp_posted_at', { ascending: false })
        .limit(100),
      supabase
        .from('production_orders')
        .select('id, batch_number, actual_qty, actual_bags, unit, unit_size, formulation_id, actual_end, formulations(id, name, code, sage_code)')
        .eq('status', 'completed')
        .order('actual_end', { ascending: false })
        .limit(50),
      supabase
        .from('finished_goods_transfers')
        .select('id, production_order_id, transfer_number, status, quantity')
        .order('created_at', { ascending: false })
        .limit(100),
    ]);

    const transferByOrder = new Map<string, any>();
    for (const t of fgTransfersRes.data || []) {
      if ((t as any).production_order_id && !transferByOrder.has((t as any).production_order_id)) {
        transferByOrder.set((t as any).production_order_id, t);
      }
    }
    setReadyForTransfer(
      (completedOrdersRes.data || []).map((o: any) => ({
        ...o,
        transfer: transferByOrder.get(o.id) || null,
      }))
    );

    const mappedStock = (stockRes.data || []).map((row: any) => {
      const formulation = Array.isArray(row.formulations) ? row.formulations[0] : row.formulations;
      const productName = formulation?.name || row.sage_code;
      const match = String(productName || '').match(/(\d+)\s*kg/i) || String(row.sage_code || '').match(/(\d+)$/);
      const bagKg = match ? bagSizeKg(match[1], 50) : 50;
      const totalKg = Number(row.quantity || 0);
      return {
        ...row,
        raw_material_name: productName,
        sage_units: bagsFromKg(totalKg, bagKg),
        bag_size_kg: bagKg,
        sage_quantity: totalKg,
        warehouse_name: whseName(row.warehouse_id),
      };
    });

    const reviewMoves = moveRes.data || [];
    const fallbackMoves = reviewMoves.length > 0
      ? reviewMoves
      : (prodRes.data || []).map((order: any) => {
          const formulation = Array.isArray(order.formulations) ? order.formulations[0] : order.formulations;
          const netKg = Math.max(0, Number(order.actual_qty || 0) - Number(order.rejected_qty || 0));
          return {
            id: `po-${order.id}`,
            posted_at: order.sage_mfp_posted_at || order.updated_at,
            event_type: 'production_completed',
            sage_code: formulation?.sage_code || '—',
            sage_tx_code: 'MFMF',
            quantity: netKg,
            warehouse_id: 19,
            warehouse_code: 'PD',
            reference: order.batch_number,
            description: order.sage_mfp_description || formulation?.name || 'Native Sage manufacture',
          };
        });

    setStock(mappedStock);
    setMovements(fallbackMoves);
    setLoading(false);
  };

  useEffect(() => {
    fetchData();

    const channel = supabase
      .channel('finished-goods-live-transfers')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'finished_goods_transfers' }, (payload) => {
        const updated = payload.new as any;
        if (updated?.status === 'posted') {
          toast.success(`Sage confirmed ${updated.transfer_number} — stock moved to DEB!`);
        } else if (updated?.status === 'failed') {
          toast.error(`Transfer ${updated.transfer_number || ''} failed in Sage — check Sync Log.`);
        }
        void fetchData(true);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sage_stock_balances' }, (payload) => {
        const row = payload.new as any;
        if (row && [17, 19].includes(Number(row.warehouse_id))) {
          void fetchData(true);
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  const hasInFlightTransfer = useMemo(
    () => readyForTransfer.some((o) => o.transfer && ['pending', 'processing'].includes(o.transfer.status)),
    [readyForTransfer]
  );

  useEffect(() => {
    if (!hasInFlightTransfer) return;
    const timer = window.setInterval(() => {
      void fetchData(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasInFlightTransfer]);

  async function nextFinishedGoodsTransferNumber(): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `FGT-${year}-`;
    const { data } = await supabase
      .from('finished_goods_transfers')
      .select('transfer_number')
      .ilike('transfer_number', `${prefix}%`)
      .order('transfer_number', { ascending: false })
      .limit(1);
    const last = data?.[0]?.transfer_number || '';
    const match = String(last).match(/(\d+)$/);
    const nextSeq = (match ? parseInt(match[1], 10) : 0) + 1;
    return `${prefix}${String(nextSeq).padStart(6, '0')}`;
  }

  function openBatchIbtModal(order: any) {
    setBatchIbtOrder(order);
    setBatchIbtNotes(`PD -> DEB transfer for ${order.batch_number}`);
  }

  async function queuePdToDebTransfer(order: any, customNotes?: string) {
    const qty = Number(order.actual_qty || 0);
    if (!(qty > 0)) return toast.error('Batch has no actual output kg to transfer');
    setTransferringId(order.id);
    try {
      const transferNumber = await nextFinishedGoodsTransferNumber();
      const bags = Number(order.actual_bags || bagsFromKg(qty, order.unit_size || 50));
      const { error } = await supabase.from('finished_goods_transfers').insert({
        transfer_number: transferNumber,
        production_order_id: order.id,
        formulation_id: order.formulation_id,
        quantity: qty,
        verified_quantity: qty,
        verified_bags: bags,
        unit: order.unit || 'kg',
        transfer_date: new Date().toISOString().split('T')[0],
        status: 'pending',
        initiated_by: user?.id || null,
        notes: (customNotes || '').trim() || `PD -> DEB transfer for ${order.batch_number}`,
      });
      if (error) throw error;
      toast.success(`Approved & queued ${transferNumber} — posting ${bags.toLocaleString()} bags to Sage DEB...`);
      setBatchIbtOrder(null);
      await fetchData(true);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to queue PD -> DEB transfer');
    } finally {
      setTransferringId(null);
    }
  }

  const pdAvailableStock = useMemo(
    () => stock.filter((r) => r.warehouse_id === 19 && Number(r.sage_quantity || 0) > 0 && r.formulation_id),
    [stock]
  );

  const selectedPdItem = useMemo(
    () => pdAvailableStock.find((r) => r.formulation_id === standaloneFormulationId) || null,
    [pdAvailableStock, standaloneFormulationId]
  );

  const categorizedPdStock = useMemo(() => {
    const q = fgSearch.trim().toLowerCase();
    const filtered = pdAvailableStock.filter((item) =>
      !q ||
      String(item.raw_material_name || '').toLowerCase().includes(q) ||
      String(item.sage_code || '').toLowerCase().includes(q)
    );
    const groups = new Map<string, any[]>();
    for (const item of filtered) {
      const cat = categorizeFgProduct(item.raw_material_name || '', item.sage_code || '');
      groups.set(cat, [...(groups.get(cat) || []), item]);
    }
    return Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [pdAvailableStock, fgSearch]);

  function openStandaloneTransfer() {
    setStandaloneFormulationId('');
    setFgSearch('');
    setFgDropdownOpen(false);
    setStandaloneBags('');
    setStandaloneKg('');
    setStandaloneNotes('');
    setStandaloneOpen(true);
  }

  async function submitStandaloneTransfer() {
    if (!selectedPdItem) return toast.error('Select a finished good in PD');
    const qtyKg = Number(standaloneKg || 0);
    if (!(qtyKg > 0)) return toast.error('Enter a valid quantity in bags or kg');
    if (qtyKg > Number(selectedPdItem.sage_quantity || 0) + 0.001) {
      return toast.error(`Cannot exceed available PD stock (${Number(selectedPdItem.sage_quantity).toLocaleString()} kg)`);
    }
    setSavingStandalone(true);
    try {
      const transferNumber = await nextFinishedGoodsTransferNumber();
      const bags = Number(standaloneBags || bagsFromKg(qtyKg, selectedPdItem.bag_size_kg || 50));
      const { error } = await supabase.from('finished_goods_transfers').insert({
        transfer_number: transferNumber,
        production_order_id: null,
        formulation_id: selectedPdItem.formulation_id,
        quantity: qtyKg,
        verified_quantity: qtyKg,
        verified_bags: bags,
        unit: 'kg',
        transfer_date: new Date().toISOString().split('T')[0],
        status: 'pending',
        initiated_by: user?.id || null,
        notes: standaloneNotes.trim() || `Standalone PD -> DEB transfer (${selectedPdItem.sage_code})`,
      });
      if (error) throw error;
      toast.success(`Queued ${transferNumber} — standalone PD → DEB for ${selectedPdItem.raw_material_name} (${bags.toLocaleString()} bags · ${qtyKg.toLocaleString()} kg)`);
      setStandaloneOpen(false);
      await fetchData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to queue standalone PD -> DEB transfer');
    } finally {
      setSavingStandalone(false);
    }
  }

  const codes = useMemo(() => {
    const s = new Set<string>();
    stock.forEach((r) => s.add(r.sage_code));
    movements.forEach((m) => s.add(m.sage_code));
    return Array.from(s).sort();
  }, [stock, movements]);

  const eventTypes = useMemo(() => {
    return Array.from(new Set(movements.map((m) => m.event_type))).sort();
  }, [movements]);

  const filteredStock = useMemo(() => {
    const term = search.trim().toLowerCase();
    return stock.filter((r) => {
      if (whseFilter !== 'all' && String(r.warehouse_id) !== whseFilter) return false;
      if (!term) return true;
      return (
        (r.raw_material_name || '').toLowerCase().includes(term) ||
        (r.sage_code || '').toLowerCase().includes(term) ||
        whseName(r.warehouse_id, r.warehouse_name).toLowerCase().includes(term)
      );
    });
  }, [stock, search, whseFilter]);

  const filteredMovements = useMemo(() => {
    const term = search.trim().toLowerCase();
    return movements.filter((m) => {
      if (selectedCode !== 'all' && m.sage_code !== selectedCode) return false;
      if (eventFilter !== 'all' && m.event_type !== eventFilter) return false;
      if (!term) return true;
      const label = EVENT_LABELS[m.event_type] || m.event_type || '';
      return (
        (m.sage_code || '').toLowerCase().includes(term) ||
        (m.reference || '').toLowerCase().includes(term) ||
        (m.description || '').toLowerCase().includes(term) ||
        label.toLowerCase().includes(term)
      );
    });
  }, [movements, selectedCode, eventFilter, search]);

  const stats = useMemo(() => {
    const total = filteredStock.reduce((sum, r) => sum + Number(r.sage_quantity || 0), 0);
    const pd = filteredStock.filter((r) => r.warehouse_id === 19).reduce((sum, r) => sum + Number(r.sage_quantity || 0), 0);
    const deb = filteredStock.filter((r) => r.warehouse_id === 17).reduce((sum, r) => sum + Number(r.sage_quantity || 0), 0);
    const products = new Set(filteredStock.map((r) => r.sage_code)).size;
    return { total, pd, deb, products };
  }, [filteredStock]);

  return (
    <div className="space-y-5 p-1 sm:p-4 lg:p-6 max-w-[1600px] mx-auto">
      <section className="relative overflow-hidden rounded-2xl border border-slate-800 bg-gradient-to-br from-[#0a1829] via-[#0d2137] to-[#0b2336] text-white shadow-xl shadow-slate-950/15">
        <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-500/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4 px-5 py-5 lg:px-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="border border-teal-400/50 bg-teal-500/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-teal-300">
                Finished Goods Only
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                <ShieldCheck className="h-3 w-3" /> Live Sage PD &amp; DEB Balances
              </span>
            </div>
            <h1 className="mt-2 text-2xl font-extrabold tracking-tight text-white">Finished Goods Warehouse</h1>
            <p className="mt-1 max-w-2xl text-xs sm:text-sm text-slate-300">
              Verified finished-feed balances across Production (PD) and Dispatch (DEB), converted from Sage bag units to kg.
            </p>
          </div>
          <button
            onClick={fetchData}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-white/10 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 border-t border-white/10 bg-white/[0.03]">
          <div className="px-5 py-3.5 border-r border-b lg:border-b-0 border-white/10">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Total FG Stock</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-white">{fmt(stats.total)} <span className="text-xs font-semibold text-teal-300">kg</span></p>
          </div>
          <div className="px-5 py-3.5 lg:border-r border-b lg:border-b-0 border-white/10">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">DEB Dispatch Ready</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-emerald-300">{fmt(stats.deb)} <span className="text-xs font-semibold">kg</span></p>
          </div>
          <div className="px-5 py-3.5 border-r border-white/10">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">PD Floor Stock</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-amber-300">{fmt(stats.pd)} <span className="text-xs font-semibold">kg</span></p>
          </div>
          <div className="px-5 py-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Active FG SKUs</p>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-teal-300">{stats.products}</p>
          </div>
        </div>
      </section>

        {/* Standalone PD -> DEB Transfers */}
        <section className="bg-white rounded-xl shadow-2xs border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between flex-wrap gap-2">
            <div>
              <h2 className="font-extrabold text-slate-900 flex items-center gap-2">
                <ArrowRight className="w-4 h-4 text-teal-600" />
                Transfer PD → DEB (Completed Manufactures)
              </h2>
              <p className="text-xs text-slate-500">Pick completed batches sitting in Production (PD) and transfer finished goods to Dispatch (DEB).</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-600">
                {readyForTransfer.filter((o) => !o.transfer || o.transfer.status !== 'posted').length} pending transfer
              </span>
              <button
                type="button"
                onClick={openStandaloneTransfer}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
              >
                <Plus className="h-3.5 w-3.5" /> New PD → DEB Transfer
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-xs uppercase">
                <tr>
                  <th className="text-left px-4 py-2.5 font-semibold">Batch</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Product</th>
                  <th className="text-right px-4 py-2.5 font-semibold">Bags (Units)</th>
                  <th className="text-right px-4 py-2.5 font-semibold">Actual Weight</th>
                  <th className="text-center px-4 py-2.5 font-semibold">DEB Status</th>
                  <th className="text-right px-4 py-2.5 font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {readyForTransfer.slice(0, 15).map((o) => {
                  const f = Array.isArray(o.formulations) ? o.formulations[0] : o.formulations;
                  const match = String(f?.name || '').match(/(\d+)\s*kg/i) || String(f?.sage_code || f?.code || '').match(/(\d+)$/);
                  const bagKg = match ? bagSizeKg(match[1], 50) : 50;
                  const bags = o.actual_bags || bagsFromKg(o.actual_qty || 0, bagKg);
                  const tr = o.transfer;
                  return (
                    <tr key={o.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono font-bold text-slate-900">{o.batch_number}</td>
                      <td className="px-4 py-2.5">
                        <span className="font-semibold text-slate-800">{f?.name || 'Finished Feed'}</span>
                        <span className="ml-2 font-mono text-xs text-slate-400">{f?.sage_code || f?.code}</span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-800">{bags.toLocaleString()} bags</td>
                      <td className="px-4 py-2.5 text-right font-mono text-teal-700 font-bold">{Number(o.actual_qty || 0).toLocaleString()} kg</td>
                      <td className="px-4 py-2.5 text-center">
                        {tr?.status === 'posted' ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Transferred ({tr.transfer_number})
                          </span>
                        ) : tr?.status === 'pending' || tr?.status === 'processing' ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            Posting to Sage ({tr.transfer_number})
                          </span>
                        ) : tr?.status === 'failed' ? (
                          <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-bold text-rose-700">Failed</span>
                        ) : (
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-600">Sitting in PD</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {(!tr || tr.status === 'failed') && (
                          <button
                            type="button"
                            disabled={transferringId === o.id}
                            onClick={() => openBatchIbtModal(o)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#f39200] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#d98100] disabled:opacity-60"
                          >
                            {transferringId === o.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
                            Review & Transfer
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Stock summary */}
        <section className="bg-white rounded-xl shadow-2xs border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <Package className="w-4 h-4 text-teal-600" />
                <h2 className="font-extrabold text-slate-900">Finished Goods Stock</h2>
                <span className="text-xs font-bold text-slate-500 bg-slate-100 rounded-full px-2 py-0.5">{filteredStock.length} rows</span>
              </div>
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
                {[{ k: 'all', l: 'All' }, { k: '17', l: 'DEB Dispatch' }, { k: '19', l: 'PD Production' }].map((w) => (
                  <button
                    key={w.k}
                    type="button"
                    onClick={() => setWhseFilter(w.k as any)}
                    className={`rounded-md px-2.5 py-1 ${whseFilter === w.k ? 'bg-slate-900 text-white' : 'text-slate-600'}`}
                  >
                    {w.l}
                  </button>
                ))}
              </div>
            </div>
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search FG product, code or warehouse..."
                className="pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500 w-64"
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-xs uppercase">
                <tr>
                  <th className="text-left px-4 py-2.5 font-semibold">Product</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Sage Code</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Warehouse</th>
                  <th className="text-right px-4 py-2.5 font-semibold">Bags / Units</th>
                  <th className="text-right px-4 py-2.5 font-semibold">Total Weight (kg)</th>
                  <th className="text-left px-4 py-2 font-medium">Last Synced</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredStock.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      {loading ? 'Loading…' : 'No finished goods stock found.'}
                    </td>
                  </tr>
                ) : (
                  filteredStock.map((row, idx) => (
                    <tr key={`${row.sage_code}-${row.warehouse_id}-${idx}`} className="hover:bg-slate-50 cursor-pointer" onClick={() => setSelectedCode(row.sage_code)}>
                      <td className="px-4 py-2.5 font-semibold text-slate-900">{row.raw_material_name || '—'}</td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{row.sage_code}</td>
                      <td className="px-4 py-2.5 text-slate-700">
                        <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold ${row.warehouse_id === 17 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-800 border border-amber-200'}`}>
                          {whseName(row.warehouse_id, row.warehouse_name)}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-800">
                        {Number(row.sage_units || 0).toLocaleString()} <span className="text-[11px] font-normal text-slate-400">× {row.bag_size_kg}kg</span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-extrabold text-teal-700">{fmt(Number(row.sage_quantity || 0))}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-500">
                        {row.last_synced_at ? format(new Date(row.last_synced_at), 'yyyy-MM-dd HH:mm') : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Movements */}
        <section className="bg-white rounded-lg shadow-sm border border-slate-200 overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-2">
              <ArrowRightLeft className="w-4 h-4 text-teal-600" />
              <h2 className="font-semibold text-slate-800">Sage Movements / Transfers</h2>
              <span className="ml-2 text-xs font-medium text-slate-500 bg-slate-100 rounded-full px-2 py-0.5">
                {filteredMovements.length} rows
              </span>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative hidden sm:block">
                <Filter className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search movements..."
                  className="pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500 w-64"
                />
              </div>
              <select
                value={selectedCode}
                onChange={(e) => setSelectedCode(e.target.value)}
                className="text-sm border border-slate-300 rounded-md px-2 py-1.5 bg-white focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500"
              >
                <option value="all">All sage codes</option>
                {codes.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                value={eventFilter}
                onChange={(e) => setEventFilter(e.target.value)}
                className="text-sm border border-slate-300 rounded-md px-2 py-1.5 bg-white focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500"
              >
                <option value="all">All events</option>
                {eventTypes.map((t) => (
                  <option key={t} value={t}>
                    {EVENT_LABELS[t] || t}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-100 text-slate-600">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">Posted</th>
                  <th className="text-left px-4 py-2 font-medium">Event</th>
                  <th className="text-left px-4 py-2 font-medium">Sage Code</th>
                  <th className="text-left px-4 py-2 font-medium">Tx</th>
                  <th className="text-right px-4 py-2 font-medium">Qty (kg)</th>
                  <th className="text-left px-4 py-2 font-medium">Warehouse</th>
                  <th className="text-left px-4 py-2 font-medium">Reference</th>
                  <th className="text-left px-4 py-2 font-medium">Description</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredMovements.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                      {loading ? 'Loading…' : 'No posted movements match the filter.'}
                    </td>
                  </tr>
                ) : (
                  filteredMovements.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2 text-slate-600 whitespace-nowrap">
                        {m.posted_at ? format(new Date(m.posted_at), 'yyyy-MM-dd HH:mm') : '—'}
                      </td>
                      <td className="px-4 py-2">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
                            m.event_type === 'production_completed'
                              ? 'bg-emerald-100 text-emerald-700'
                              : m.event_type === 'dispatch_delivered'
                              ? 'bg-blue-100 text-blue-700'
                              : m.event_type === 'materials_issued'
                              ? 'bg-amber-100 text-amber-700'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {EVENT_LABELS[m.event_type] || m.event_type}
                        </span>
                      </td>
                      <td className="px-4 py-2 font-mono text-slate-600">{m.sage_code}</td>
                      <td className="px-4 py-2 font-mono text-slate-700">{m.sage_tx_code}</td>
                      <td className="px-4 py-2 text-right font-mono">
                        <span
                          className={`inline-flex items-center gap-1 ${
                            m.sage_tx_code === 'MFDR' ? 'text-rose-700' : 'text-emerald-700'
                          }`}
                        >
                          {m.sage_tx_code === 'MFDR' ? (
                            <TrendingDown className="w-3.5 h-3.5" />
                          ) : (
                            <TrendingUp className="w-3.5 h-3.5" />
                          )}
                          {m.sage_tx_code === 'MFDR' ? fmt(-Number(m.quantity)) : `+${fmt(Number(m.quantity))}`}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-slate-700">{whseName(m.warehouse_id, m.warehouse_code)}</td>
                      <td className="px-4 py-2 font-mono text-slate-500">{m.reference || '—'}</td>
                      <td className="px-4 py-2 text-slate-700 max-w-xs truncate" title={m.description || ''}>
                        {m.description || '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {standaloneOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs" onClick={() => setStandaloneOpen(false)}>
            <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
              {/* Dark Navy Header */}
              <div className="relative bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white">
                <button
                  type="button"
                  onClick={() => setStandaloneOpen(false)}
                  className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/80 transition-colors hover:bg-white/20 hover:text-white"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-teal-400/30 bg-teal-500/15 text-teal-300">
                    <ArrowRightLeft className="h-5 w-5" />
                  </div>
                  <div>
                    <span className="inline-block rounded bg-teal-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-teal-300">
                      Sage Warehouse Transfer · WH 19 → WH 17
                    </span>
                    <h3 className="mt-1 text-base font-extrabold tracking-tight text-white">Standalone PD → DEB Transfer</h3>
                  </div>
                </div>
              </div>

              {/* Body */}
              <div className="space-y-4 p-6 text-sm">
                {/* Route Summary Strip */}
                <div className="grid grid-cols-3 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/90 p-3">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">From</p>
                    <p className="text-xs font-extrabold text-slate-900">PD · Production (19)</p>
                  </div>
                  <div className="flex justify-center">
                    <span className="inline-flex items-center gap-1 rounded-full bg-teal-100 px-2.5 py-0.5 text-[10px] font-bold text-teal-800">
                      <ArrowRight className="h-3 w-3" /> WHT Sync
                    </span>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">To</p>
                    <p className="text-xs font-extrabold text-emerald-700">DEB · Dispatch (17)</p>
                  </div>
                </div>

                {/* Finished Good Selector (Searchable & Categorized) */}
                <div className="relative">
                  <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Finished Good Sitting in PD (19)
                  </label>
                  <button
                    type="button"
                    onClick={() => setFgDropdownOpen((prev) => !prev)}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl border bg-white px-3.5 py-2.5 text-left text-sm shadow-2xs transition-colors ${
                      fgDropdownOpen ? 'border-teal-600 ring-2 ring-teal-500/20' : 'border-slate-300 hover:border-slate-400'
                    }`}
                  >
                    {selectedPdItem ? (
                      <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="truncate font-bold text-slate-900">{selectedPdItem.raw_material_name}</span>
                          <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-600">
                            {selectedPdItem.sage_code}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-xs font-bold text-teal-700">
                          {Number(selectedPdItem.sage_units).toLocaleString()} bags
                        </span>
                      </div>
                    ) : (
                      <span className="text-slate-400">Select a finished good in PD (19)...</span>
                    )}
                    <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${fgDropdownOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {fgDropdownOpen && (
                    <div className="absolute left-0 right-0 z-30 mt-1.5 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
                      <div className="border-b border-slate-100 bg-slate-50 p-2">
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                          <input
                            type="text"
                            autoFocus
                            value={fgSearch}
                            onChange={(e) => setFgSearch(e.target.value)}
                            placeholder="Search by product name or Sage code..."
                            className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-8 text-xs font-medium text-slate-800 outline-none focus:border-teal-600"
                          />
                          {fgSearch && (
                            <button
                              type="button"
                              onClick={() => setFgSearch('')}
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
                        {categorizedPdStock.length === 0 ? (
                          <div className="px-4 py-6 text-center text-xs text-slate-500">
                            No finished goods in PD match "{fgSearch}"
                          </div>
                        ) : (
                          categorizedPdStock.map(([category, items]) => (
                            <div key={category}>
                              <div className="sticky top-0 z-10 flex items-center justify-between bg-slate-100/95 px-3.5 py-1.5 text-[10px] font-extrabold uppercase tracking-wider text-slate-500 backdrop-blur-xs">
                                <span>{category}</span>
                                <span>{items.length}</span>
                              </div>
                              <div className="divide-y divide-slate-50">
                                {items.map((item) => {
                                  const isSelected = item.formulation_id === standaloneFormulationId;
                                  return (
                                    <button
                                      key={item.formulation_id}
                                      type="button"
                                      onClick={() => {
                                        setStandaloneFormulationId(item.formulation_id);
                                        setStandaloneBags('');
                                        setStandaloneKg('');
                                        setFgDropdownOpen(false);
                                      }}
                                      className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors ${
                                        isSelected ? 'bg-teal-50/90' : 'hover:bg-slate-50'
                                      }`}
                                    >
                                      <div className="min-w-0">
                                        <p className={`truncate text-xs font-bold ${isSelected ? 'text-teal-900' : 'text-slate-900'}`}>
                                          {item.raw_material_name}
                                        </p>
                                        <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                                          {item.sage_code} · {item.bag_size_kg} kg/bag
                                        </p>
                                      </div>
                                      <div className="shrink-0 text-right">
                                        <p className="font-mono text-xs font-extrabold text-teal-700">
                                          {Number(item.sage_units).toLocaleString()} bags
                                        </p>
                                        <p className="font-mono text-[10px] text-slate-500">
                                          {Number(item.sage_quantity).toLocaleString()} kg
                                        </p>
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Live Balance & Remaining Preview */}
                {selectedPdItem && (
                  <div className="grid grid-cols-3 gap-2 rounded-xl border border-teal-200/80 bg-teal-50/60 p-3">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-teal-700">Available in PD</p>
                      <p className="mt-0.5 font-mono text-sm font-extrabold text-slate-900">
                        {Number(selectedPdItem.sage_units).toLocaleString()} <span className="text-[11px] font-semibold text-slate-500">bags</span>
                      </p>
                      <p className="font-mono text-[11px] text-teal-700">{Number(selectedPdItem.sage_quantity).toLocaleString()} kg</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-teal-700">Pack Size</p>
                      <p className="mt-0.5 font-mono text-sm font-extrabold text-slate-900">{selectedPdItem.bag_size_kg} kg</p>
                      <p className="text-[11px] text-slate-500">per bag / unit</p>
                    </div>
                    <div className="text-right">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-teal-700">Remaining in PD</p>
                      <p className="mt-0.5 font-mono text-sm font-extrabold text-slate-900">
                        {Math.max(0, Math.round((Number(selectedPdItem.sage_quantity) - Number(standaloneKg || 0)) * 1000) / 1000).toLocaleString()}{' '}
                        <span className="text-[11px] font-semibold text-slate-500">kg</span>
                      </p>
                      <p className="text-[11px] text-slate-500">after transfer</p>
                    </div>
                  </div>
                )}

                {/* Quantity + Quick Presets */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Transfer Quantity</span>
                    {selectedPdItem && (
                      <div className="flex items-center gap-1">
                        {[
                          { label: '25%', factor: 0.25 },
                          { label: '50%', factor: 0.5 },
                          { label: 'Max (100%)', factor: 1 },
                        ].map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => {
                              const totalBags = Number(selectedPdItem.sage_units || 0);
                              const bagKg = selectedPdItem.bag_size_kg || 50;
                              const bags = preset.factor === 1 ? totalBags : Math.max(1, Math.floor(totalBags * preset.factor));
                              const kg = preset.factor === 1 ? Number(selectedPdItem.sage_quantity || 0) : Math.round(bags * bagKg * 1000) / 1000;
                              setStandaloneBags(String(bags));
                              setStandaloneKg(String(kg));
                            }}
                            className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700 transition-colors hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-500">Bags (Units)</label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={standaloneBags}
                        onChange={(e) => {
                          const bagsVal = e.target.value;
                          setStandaloneBags(bagsVal);
                          const bagKg = selectedPdItem?.bag_size_kg || 50;
                          const num = Number(bagsVal);
                          setStandaloneKg(bagsVal === '' || !Number.isFinite(num) ? '' : String(Math.round(num * bagKg * 1000) / 1000));
                        }}
                        placeholder="e.g. 45"
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-mono font-bold text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-500">Weight (kg)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.001"
                        value={standaloneKg}
                        onChange={(e) => {
                          const kgVal = e.target.value;
                          setStandaloneKg(kgVal);
                          const bagKg = selectedPdItem?.bag_size_kg || 50;
                          const num = Number(kgVal);
                          setStandaloneBags(kgVal === '' || !Number.isFinite(num) ? '' : String(bagsFromKg(num, bagKg)));
                        }}
                        placeholder="e.g. 1125"
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-mono font-bold text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
                      />
                    </div>
                  </div>
                </div>

                {/* Notes */}
                <div>
                  <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">Notes / Reference (Optional)</label>
                  <input
                    value={standaloneNotes}
                    onChange={(e) => setStandaloneNotes(e.target.value)}
                    placeholder="e.g. Dispatch allocation or floor clearance..."
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-4">
                <p className="text-[11px] text-slate-500">Posts `WHT` from PD (19) → DEB (17) in Sage</p>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setStandaloneOpen(false)}
                    className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={savingStandalone || !selectedPdItem}
                    onClick={() => void submitStandaloneTransfer()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#f39200] px-5 py-2.5 text-xs font-bold text-white shadow-sm transition-colors hover:bg-[#d98100] disabled:opacity-50"
                  >
                    {savingStandalone ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
                    {savingStandalone ? 'Posting...' : 'Approve & Transfer to DEB'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Batch IBT (Inter-Warehouse Transfer) Approval Modal */}
        {batchIbtOrder && (() => {
          const f = Array.isArray(batchIbtOrder.formulations) ? batchIbtOrder.formulations[0] : batchIbtOrder.formulations;
          const match = String(f?.name || '').match(/(\d+)\s*kg/i) || String(f?.sage_code || f?.code || '').match(/(\d+)$/);
          const bagKg = match ? bagSizeKg(match[1], 50) : 50;
          const qtyKg = Number(batchIbtOrder.actual_qty || 0);
          const bags = Number(batchIbtOrder.actual_bags || bagsFromKg(qtyKg, bagKg));
          const pdRow = stock.find((r) => r.warehouse_id === 19 && r.formulation_id === batchIbtOrder.formulation_id);
          const availablePdKg = Number(pdRow?.sage_quantity || 0);
          const remainingPdKg = Math.max(0, Math.round((availablePdKg - qtyKg) * 1000) / 1000);
          const isSubmitting = transferringId === batchIbtOrder.id;

          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
              <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
                {/* Dark Navy IBT Header */}
                <div className="relative bg-gradient-to-r from-[#0a1829] via-[#0d2137] to-[#0b2336] px-6 py-4 text-white">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                        <ArrowRightLeft className="h-3 w-3" /> Inter-Warehouse Transfer (IBT)
                      </span>
                      <h3 className="mt-1.5 text-lg font-extrabold tracking-tight">Approve PD → DEB Transfer</h3>
                      <p className="text-xs text-slate-300">Verify finished-goods batch details before posting to Sage DEB.</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setBatchIbtOrder(null)}
                      className="rounded-lg p-1.5 text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {/* Route Strip */}
                  <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 text-xs">
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">From Warehouse</p>
                      <p className="font-bold text-amber-300">Production (PD · 19)</p>
                    </div>
                    <div className="flex h-7 w-7 items-center justify-center rounded-full bg-teal-500/20 text-teal-300">
                      <ArrowRight className="h-4 w-4" />
                    </div>
                    <div className="text-right">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">To Warehouse</p>
                      <p className="font-bold text-emerald-300">Dispatch (DEB · 17)</p>
                    </div>
                  </div>
                </div>

                {/* IBT Body */}
                <div className="space-y-4 p-6">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Finished Product</p>
                        <p className="mt-0.5 text-sm font-extrabold text-slate-900">{f?.name || 'Finished Feed'}</p>
                        <p className="font-mono text-xs text-slate-500">{f?.sage_code || f?.code} · {bagKg} kg/bag</p>
                      </div>
                      <div className="text-right">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Source Batch</p>
                        <p className="mt-0.5 font-mono text-sm font-extrabold text-teal-800">{batchIbtOrder.batch_number}</p>
                        <p className="text-[11px] text-slate-500">{format(new Date(), 'dd MMM yyyy')}</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-lg border border-teal-200 bg-teal-50/70 p-2.5">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-teal-700">Transfer Qty</p>
                        <p className="mt-0.5 font-mono text-base font-extrabold text-slate-900">{bags.toLocaleString()} <span className="text-xs font-semibold text-slate-500">bags</span></p>
                        <p className="font-mono text-xs font-bold text-teal-700">{qtyKg.toLocaleString()} kg</p>
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Current PD Stock</p>
                        <p className="mt-0.5 font-mono text-sm font-extrabold text-slate-900">{bagsFromKg(availablePdKg, bagKg).toLocaleString()} <span className="text-[11px] font-semibold text-slate-500">bags</span></p>
                        <p className="font-mono text-[11px] text-slate-500">{availablePdKg.toLocaleString()} kg</p>
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-white p-2.5 text-right">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Remaining in PD</p>
                        <p className="mt-0.5 font-mono text-sm font-extrabold text-slate-900">{bagsFromKg(remainingPdKg, bagKg).toLocaleString()} <span className="text-[11px] font-semibold text-slate-500">bags</span></p>
                        <p className="font-mono text-[11px] text-slate-500">{remainingPdKg.toLocaleString()} kg</p>
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">IBT Notes / Reference</label>
                    <input
                      value={batchIbtNotes}
                      onChange={(e) => setBatchIbtNotes(e.target.value)}
                      placeholder="e.g. Handover to Dispatch supervisor..."
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-4">
                  <p className="text-[11px] text-slate-500">Posts `WHT` ({bags.toLocaleString()} bags) from PD → DEB in Sage</p>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => setBatchIbtOrder(null)}
                      className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => void queuePdToDebTransfer(batchIbtOrder, batchIbtNotes)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#f39200] px-5 py-2.5 text-xs font-bold text-white shadow-sm transition-colors hover:bg-[#d98100] disabled:opacity-50"
                    >
                      {isSubmitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                      {isSubmitting ? 'Approving...' : 'Approve & Transfer to DEB'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
      </div>
  );
}
