import { useCallback, useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import {
  ArrowRightLeft,
  Boxes,
  CheckCircle2,
  Download,
  Loader2,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  Send,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import { supabase } from '../../lib/supabase';

export interface MacroPackBomLite {
  id: string;
  macropack_code: string;
  macropack_name: string;
  is_active: boolean;
}

interface ReceiptRow {
  id: string;
  receipt_number: string;
  source_type: 'manufacture' | 'opening_stock' | 'adjustment';
  macropack_bom_id: string | null;
  macropack_code: string;
  macropack_name: string;
  quantity_kg: number;
  received_date: string;
  notes: string;
  created_at: string;
}

interface IssueRow {
  id: string;
  issue_number: string;
  macropack_bom_id: string | null;
  macropack_code: string;
  macropack_name: string;
  quantity_kg: number;
  issue_date: string;
  received_by_name: string;
  reference: string;
  notes: string;
  sage_status: string;
  created_at: string;
}

interface Props {
  boms: MacroPackBomLite[];
  userId?: string | null;
  userName?: string | null;
}

const fmtKg = (v: number) =>
  `${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg`;

export default function MacroPacksWarehousePanel({ boms, userId, userName }: Props) {
  const [receipts, setReceipts] = useState<ReceiptRow[]>([]);
  const [issues, setIssues] = useState<IssueRow[]>([]);
  const [sageMpByCode, setSageMpByCode] = useState<Record<string, { qty: number; syncedAt: string | null }>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [subTab, setSubTab] = useState<'balances' | 'issues' | 'receipts'>('balances');

  // Receive / Opening Stock Modal
  const [showReceiveModal, setShowReceiveModal] = useState(false);
  const [receiveForm, setReceiveForm] = useState({
    macropack_bom_id: '',
    source_type: 'opening_stock' as 'opening_stock' | 'manufacture' | 'adjustment',
    quantity_kg: '',
    received_date: format(new Date(), 'yyyy-MM-dd'),
    notes: '',
  });

  // Issue to Production (PD / WH 19) Modal
  const [showIssueModal, setShowIssueModal] = useState(false);
  const [issueForm, setIssueForm] = useState({
    macropack_bom_id: '',
    macropack_code: '',
    macropack_name: '',
    available_kg: 0,
    quantity_kg: '',
    issue_date: format(new Date(), 'yyyy-MM-dd'),
    received_by_name: '',
    reference: '',
    notes: '',
  });

  const loadWarehouseData = useCallback(async () => {
    setLoading(true);
    try {
      const [recRes, issRes, sageRes] = await Promise.all([
        supabase
          .from('macropack_warehouse_receipts')
          .select('*')
          .order('received_date', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(300),
        supabase
          .from('macropack_warehouse_issues')
          .select('*')
          .order('issue_date', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(300),
        supabase
          .from('sage_stock_balances')
          .select('sage_code, quantity, last_synced_at')
          .eq('warehouse_id', 47),
      ]);

      if (!recRes.error && recRes.data) setReceipts(recRes.data as ReceiptRow[]);
      if (!issRes.error && issRes.data) setIssues(issRes.data as IssueRow[]);
      if (!sageRes.error && sageRes.data) {
        const map: Record<string, { qty: number; syncedAt: string | null }> = {};
        for (const r of sageRes.data as any[]) {
          const code = String(r.sage_code || '').trim().toUpperCase();
          if (!code) continue;
          map[code] = {
            qty: (map[code]?.qty || 0) + Number(r.quantity || 0),
            syncedAt: r.last_synced_at || map[code]?.syncedAt || null,
          };
        }
        setSageMpByCode(map);
      }
    } catch (err) {
      console.warn('Macro Packs Warehouse load warning:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWarehouseData();
  }, [loadWarehouseData]);

  // Aggregate balances per Macro Pack SKU (in kg)
  const stockRows = useMemo(() => {
    const map = new Map<
      string,
      {
        bom_id: string | null;
        code: string;
        name: string;
        received_kg: number;
        issued_kg: number;
        balance_kg: number;
        sage_mp_kg: number | null;
      }
    >();

    for (const b of boms) {
      const code = String(b.macropack_code || '').trim().toUpperCase();
      if (!code) continue;
      map.set(code, {
        bom_id: b.id,
        code,
        name: b.macropack_name,
        received_kg: 0,
        issued_kg: 0,
        balance_kg: 0,
        sage_mp_kg: sageMpByCode[code]?.qty ?? null,
      });
    }

    for (const r of receipts) {
      const code = String(r.macropack_code || '').trim().toUpperCase();
      if (!code) continue;
      const cur = map.get(code) || {
        bom_id: r.macropack_bom_id,
        code,
        name: r.macropack_name,
        received_kg: 0,
        issued_kg: 0,
        balance_kg: 0,
        sage_mp_kg: sageMpByCode[code]?.qty ?? null,
      };
      cur.received_kg += Number(r.quantity_kg || 0);
      cur.balance_kg = Math.max(0, cur.received_kg - cur.issued_kg);
      map.set(code, cur);
    }

    for (const i of issues) {
      const code = String(i.macropack_code || '').trim().toUpperCase();
      if (!code) continue;
      const cur = map.get(code) || {
        bom_id: i.macropack_bom_id,
        code,
        name: i.macropack_name,
        received_kg: 0,
        issued_kg: 0,
        balance_kg: 0,
        sage_mp_kg: sageMpByCode[code]?.qty ?? null,
      };
      cur.issued_kg += Number(i.quantity_kg || 0);
      cur.balance_kg = cur.received_kg - cur.issued_kg;
      map.set(code, cur);
    }

    // Include any Sage WH 47 items not yet in BOMs
    for (const [code, s] of Object.entries(sageMpByCode)) {
      if (!map.has(code)) {
        map.set(code, {
          bom_id: null,
          code,
          name: code,
          received_kg: 0,
          issued_kg: 0,
          balance_kg: 0,
          sage_mp_kg: s.qty,
        });
      }
    }

    const q = search.trim().toLowerCase();
    return Array.from(map.values())
      .filter((r) => !q || r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))
      .sort((a, b) => b.balance_kg - a.balance_kg || a.name.localeCompare(b.name));
  }, [boms, receipts, issues, sageMpByCode, search]);

  const totals = useMemo(() => {
    const pcBalance = stockRows.reduce((s, r) => s + Math.max(0, r.balance_kg), 0);
    const totalReceived = stockRows.reduce((s, r) => s + r.received_kg, 0);
    const totalIssued = stockRows.reduce((s, r) => s + r.issued_kg, 0);
    const sageTotal = stockRows.reduce((s, r) => s + (r.sage_mp_kg ?? 0), 0);
    return { pcBalance, totalReceived, totalIssued, sageTotal };
  }, [stockRows]);

  const openIssueForSku = (row: (typeof stockRows)[number]) => {
    setIssueForm({
      macropack_bom_id: row.bom_id || '',
      macropack_code: row.code,
      macropack_name: row.name,
      available_kg: Math.max(0, row.balance_kg),
      quantity_kg: '',
      issue_date: format(new Date(), 'yyyy-MM-dd'),
      received_by_name: '',
      reference: `MPI-${format(new Date(), 'yyyyMMdd')}`,
      notes: '',
    });
    setShowIssueModal(true);
  };

  async function handleReceiveSubmit(e: React.FormEvent) {
    e.preventDefault();
    const bom = boms.find((b) => b.id === receiveForm.macropack_bom_id);
    const qtyKg = Number(receiveForm.quantity_kg);
    if (!bom) {
      toast.error('Please select a Macro Pack');
      return;
    }
    if (!Number.isFinite(qtyKg) || qtyKg <= 0) {
      toast.error('Enter a valid quantity in kg');
      return;
    }

    setSaving(true);
    try {
      const receiptNumber = `MPR-${format(new Date(), 'yyyyMMdd-HHmmss')}`;
      const { error } = await supabase.from('macropack_warehouse_receipts').insert({
        receipt_number: receiptNumber,
        source_type: receiveForm.source_type,
        macropack_bom_id: bom.id,
        macropack_code: bom.macropack_code,
        macropack_name: bom.macropack_name,
        quantity_kg: qtyKg,
        unit: 'kg',
        warehouse_code: 'MP',
        sage_warehouse_id: 47,
        received_date: receiveForm.received_date,
        received_by: userId || null,
        notes: receiveForm.notes.trim(),
      });
      if (error) throw error;
      toast.success(`Received ${fmtKg(qtyKg)} of ${bom.macropack_name} into Macro Packs Warehouse (MP)`);
      setShowReceiveModal(false);
      setReceiveForm({
        macropack_bom_id: '',
        source_type: 'opening_stock',
        quantity_kg: '',
        received_date: format(new Date(), 'yyyy-MM-dd'),
        notes: '',
      });
      await loadWarehouseData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to record Macro Pack receipt (run the Macro Packs Warehouse SQL migration first)');
    } finally {
      setSaving(false);
    }
  }

  async function handleIssueSubmit(e: React.FormEvent) {
    e.preventDefault();
    const qtyKg = Number(issueForm.quantity_kg);
    if (!issueForm.macropack_code) {
      toast.error('Please select a Macro Pack to issue');
      return;
    }
    if (!Number.isFinite(qtyKg) || qtyKg <= 0) {
      toast.error('Enter a valid issue quantity in kg');
      return;
    }
    if (issueForm.available_kg > 0 && qtyKg > issueForm.available_kg + 0.0001) {
      toast.error(`Cannot issue ${fmtKg(qtyKg)} — only ${fmtKg(issueForm.available_kg)} available in MP Warehouse`);
      return;
    }

    setSaving(true);
    try {
      const issueNumber = `MPI-${format(new Date(), 'yyyyMMdd-HHmmss')}`;
      const { data: inserted, error } = await supabase
        .from('macropack_warehouse_issues')
        .insert({
          issue_number: issueNumber,
          macropack_bom_id: issueForm.macropack_bom_id || null,
          macropack_code: issueForm.macropack_code,
          macropack_name: issueForm.macropack_name,
          quantity_kg: qtyKg,
          unit: 'kg',
          from_warehouse_code: 'MP',
          from_sage_warehouse_id: 47,
          to_warehouse_code: 'PD',
          to_sage_warehouse_id: 19,
          issue_date: issueForm.issue_date,
          issued_by: userId || null,
          received_by_name: issueForm.received_by_name.trim(),
          reference: issueForm.reference.trim() || issueNumber,
          notes: issueForm.notes.trim(),
          sage_status: 'pending',
        })
        .select('id')
        .single();

      if (error) throw error;

      // Queue Sage posting review for MP (WH 47) -> PD (WH 19)
      try {
        await supabase.from('sage_posting_reviews').insert([
          {
            sync_event_id: inserted?.id || null,
            event_type: 'macropack_issue_to_pd',
            event_description: `Macro Pack issue MP (47) -> PD (19): ${issueForm.macropack_name} (${qtyKg} kg)`,
            sage_code: issueForm.macropack_code,
            transaction_type: 'transfer',
            sage_tx_code: 'WHTR',
            quantity: qtyKg,
            unit_cost: 0,
            total_value: 0,
            warehouse_id: 47,
            warehouse_code: 'MP',
            reference: (issueForm.reference.trim() || issueNumber).slice(0, 20),
            description: `MP->PD ${issueForm.macropack_name} (${userName || 'Store'})`.slice(0, 40),
            transaction_date: issueForm.issue_date,
            status: 'pending',
          },
        ]);
      } catch {
        // Non-blocking review log
      }

      toast.success(`Issued ${fmtKg(qtyKg)} of ${issueForm.macropack_name} from MP (47) to Production PD (19)`);
      setShowIssueModal(false);
      await loadWarehouseData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to issue Macro Pack to Production');
    } finally {
      setSaving(false);
    }
  }

  function handleExportExcel() {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        stockRows.map((r) => ({
          'Macro Pack Code': r.code,
          'Macro Pack Name': r.name,
          'Received into MP (kg)': Number(r.received_kg.toFixed(2)),
          'Issued to PD (kg)': Number(r.issued_kg.toFixed(2)),
          'PlantControl MP Balance (kg)': Number(r.balance_kg.toFixed(2)),
          'Sage MP (WH 47) Balance (kg)': r.sage_mp_kg !== null ? Number(r.sage_mp_kg.toFixed(2)) : 'Not synced',
        }))
      ),
      'MP Stock Balances'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        issues.map((i) => ({
          'Issue #': i.issue_number,
          Date: i.issue_date,
          Code: i.macropack_code,
          Name: i.macropack_name,
          'Issued to PD (kg)': Number(i.quantity_kg),
          'Received By': i.received_by_name,
          Reference: i.reference,
          'Sage Status': i.sage_status,
          Notes: i.notes,
        }))
      ),
      'Issues to PD'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        receipts.map((r) => ({
          'Receipt #': r.receipt_number,
          Date: r.received_date,
          Source: r.source_type,
          Code: r.macropack_code,
          Name: r.macropack_name,
          'Received into MP (kg)': Number(r.quantity_kg),
          Notes: r.notes,
        }))
      ),
      'Receipts into MP'
    );
    XLSX.writeFile(wb, `Hyperfeeds_Macro_Packs_Warehouse_MP_${format(new Date(), 'yyyy-MM-dd')}.xlsx`);
    toast.success('Exported Macro Packs Warehouse (MP) report to Excel');
  }

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="rounded-2xl border border-slate-200 bg-gradient-to-r from-[#0a1829] via-[#0e223a] to-[#0a1d30] p-5 text-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-400/30 bg-teal-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-teal-200">
                <Boxes className="h-3 w-3" /> Sage Warehouse ID 47 · Code: MP
              </span>
              <span className="rounded-full border border-amber-400/30 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-200">
                Tracked in Kilograms (kg)
              </span>
            </div>
            <h2 className="mt-1.5 text-xl font-extrabold tracking-tight">Macro Packs Warehouse (MP)</h2>
            <p className="mt-0.5 text-xs text-slate-300">
              Store manufactured &amp; opening-stock Macro Packs in <strong>MP (WH 47)</strong> and issue exact kg to <strong>Production (PD / WH 19)</strong> on demand.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadWarehouseData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20"
            >
              <Download className="h-3.5 w-3.5" /> Excel
            </button>
            <button
              type="button"
              onClick={() => setShowReceiveModal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-teal-500"
            >
              <Plus className="h-4 w-4" /> Receive / Opening Stock (kg)
            </button>
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">MP On-Hand (PlantControl)</p>
          <p className="mt-1 font-mono text-2xl font-black text-slate-900">{fmtKg(totals.pcBalance)}</p>
          <p className="mt-0.5 text-[11px] text-slate-500">Available to issue to PD</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Sage MP (WH 47) Stock</p>
          <p className="mt-1 font-mono text-2xl font-black text-teal-700">{fmtKg(totals.sageTotal)}</p>
          <p className="mt-0.5 text-[11px] text-slate-500">Live synced from Sage WH 47</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Received into MP</p>
          <p className="mt-1 font-mono text-2xl font-black text-emerald-700">{fmtKg(totals.totalReceived)}</p>
          <p className="mt-0.5 text-[11px] text-slate-500">{receipts.length} receipt entries</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Issued to Production</p>
          <p className="mt-1 font-mono text-2xl font-black text-amber-700">{fmtKg(totals.totalIssued)}</p>
          <p className="mt-0.5 text-[11px] text-slate-500">{issues.length} issues (MP → PD)</p>
        </div>
      </div>

      {/* Sub-Tabs & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 shadow-2xs">
        <div className="flex items-center gap-1">
          {[
            { k: 'balances', l: `MP Stock Balances (${stockRows.length})` },
            { k: 'issues', l: `Issued to Production (${issues.length})` },
            { k: 'receipts', l: `Receipts into MP (${receipts.length})` },
          ].map((t) => (
            <button
              key={t.k}
              type="button"
              onClick={() => setSubTab(t.k as any)}
              className={`rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                subTab === t.k ? 'bg-[#0a1829] text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {t.l}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search macro pack code or name..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50/80 pl-9 pr-3 py-1.5 text-xs outline-none focus:border-teal-600 focus:bg-white"
          />
        </div>
      </div>

      {/* SUB-TAB 1: MP Stock Balances */}
      {subTab === 'balances' && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Code</th>
                  <th className="px-4 py-3">Macro Pack Name</th>
                  <th className="px-4 py-3 text-right">Received (kg)</th>
                  <th className="px-4 py-3 text-right">Issued to PD (kg)</th>
                  <th className="px-4 py-3 text-right">MP Balance (kg)</th>
                  <th className="px-4 py-3 text-right">Sage WH 47 (kg)</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {stockRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                      No Macro Packs found yet. Receive opening stock or complete a Macropack Manufacturing Order.
                    </td>
                  </tr>
                ) : (
                  stockRows.map((row) => (
                    <tr key={row.code} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3 font-mono font-bold text-teal-800">{row.code}</td>
                      <td className="px-4 py-3 font-bold text-slate-900">{row.name}</td>
                      <td className="px-4 py-3 text-right font-mono text-emerald-700">{fmtKg(row.received_kg)}</td>
                      <td className="px-4 py-3 text-right font-mono text-amber-700">{fmtKg(row.issued_kg)}</td>
                      <td className="px-4 py-3 text-right font-mono font-black text-slate-900">{fmtKg(row.balance_kg)}</td>
                      <td className="px-4 py-3 text-right font-mono text-slate-600">
                        {row.sage_mp_kg !== null ? fmtKg(row.sage_mp_kg) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => openIssueForSku(row)}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#0a1829] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-teal-700 transition"
                        >
                          <ArrowRightLeft className="h-3.5 w-3.5 text-teal-300" /> Issue to PD
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: Issued to Production */}
      {subTab === 'issues' && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Issue #</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Macro Pack</th>
                  <th className="px-4 py-3 text-right">Issued (kg)</th>
                  <th className="px-4 py-3">Route</th>
                  <th className="px-4 py-3">Received By</th>
                  <th className="px-4 py-3">Reference / Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {issues.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                      No Macro Pack issues to Production recorded yet.
                    </td>
                  </tr>
                ) : (
                  issues.map((i) => (
                    <tr key={i.id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3 font-mono font-bold text-teal-800">{i.issue_number}</td>
                      <td className="px-4 py-3 font-mono text-slate-600">{i.issue_date}</td>
                      <td className="px-4 py-3">
                        <span className="font-bold text-slate-900">{i.macropack_name}</span>
                        <span className="ml-2 font-mono text-[11px] text-slate-500">{i.macropack_code}</span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-amber-700">{fmtKg(i.quantity_kg)}</td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-600">MP (47) → PD (19)</td>
                      <td className="px-4 py-3 text-slate-700">{i.received_by_name || 'Production'}</td>
                      <td className="px-4 py-3 text-slate-500">{[i.reference, i.notes].filter(Boolean).join(' · ') || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB-TAB 3: Receipts into MP */}
      {subTab === 'receipts' && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Receipt #</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Source</th>
                  <th className="px-4 py-3">Macro Pack</th>
                  <th className="px-4 py-3 text-right">Received (kg)</th>
                  <th className="px-4 py-3">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {receipts.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                      No Macro Pack receipts recorded yet.
                    </td>
                  </tr>
                ) : (
                  receipts.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3 font-mono font-bold text-emerald-800">{r.receipt_number}</td>
                      <td className="px-4 py-3 font-mono text-slate-600">{r.received_date}</td>
                      <td className="px-4 py-3">
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                          {r.source_type.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-bold text-slate-900">{r.macropack_name}</span>
                        <span className="ml-2 font-mono text-[11px] text-slate-500">{r.macropack_code}</span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700">{fmtKg(r.quantity_kg)}</td>
                      <td className="px-4 py-3 text-slate-500">{r.notes || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL 1: Receive / Opening Stock into MP (kg) */}
      {showReceiveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleReceiveSubmit} className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between bg-[#0a1829] px-5 py-4 text-white">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-teal-300">Macro Packs Warehouse (MP · WH 47)</p>
                <h3 className="text-base font-extrabold">Receive / Opening Stock (kg)</h3>
              </div>
              <button type="button" onClick={() => setShowReceiveModal(false)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-3.5 p-5 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Macro Pack *</label>
                <select
                  required
                  value={receiveForm.macropack_bom_id}
                  onChange={(e) => setReceiveForm({ ...receiveForm, macropack_bom_id: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs outline-none focus:border-teal-600"
                >
                  <option value="">Select Macro Pack...</option>
                  {boms.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.macropack_code} — {b.macropack_name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Quantity (kg) *</label>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    required
                    value={receiveForm.quantity_kg}
                    onChange={(e) => setReceiveForm({ ...receiveForm, quantity_kg: e.target.value })}
                    placeholder="e.g. 250"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono font-bold outline-none focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Receipt Type</label>
                  <select
                    value={receiveForm.source_type}
                    onChange={(e) => setReceiveForm({ ...receiveForm, source_type: e.target.value as any })}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 outline-none focus:border-teal-600"
                  >
                    <option value="opening_stock">Opening Stock</option>
                    <option value="manufacture">Manufactured Receipt</option>
                    <option value="adjustment">Stock Adjustment</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Date</label>
                <input
                  type="date"
                  value={receiveForm.received_date}
                  onChange={(e) => setReceiveForm({ ...receiveForm, received_date: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 outline-none focus:border-teal-600"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={receiveForm.notes}
                  onChange={(e) => setReceiveForm({ ...receiveForm, notes: e.target.value })}
                  placeholder="e.g. Finance agreed opening balance in MP"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 outline-none focus:border-teal-600"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button type="button" onClick={() => setShowReceiveModal(false)} className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-teal-700 disabled:opacity-60">
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PackageCheck className="h-3.5 w-3.5" />}
                Save Receipt (kg)
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL 2: Issue Macro Packs from MP (WH 47) -> Production PD (WH 19) */}
      {showIssueModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleIssueSubmit} className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between bg-[#0a1829] px-5 py-4 text-white">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-teal-300">MP (WH 47) → Production PD (WH 19)</p>
                <h3 className="text-base font-extrabold">Issue Macro Pack to Production</h3>
              </div>
              <button type="button" onClick={() => setShowIssueModal(false)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-3.5 p-5 text-xs">
              <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-3">
                <p className="font-extrabold text-slate-900">{issueForm.macropack_name}</p>
                <p className="font-mono text-[11px] text-teal-800">
                  {issueForm.macropack_code} · Available in MP: <strong>{fmtKg(issueForm.available_kg)}</strong>
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Issue Quantity (kg) *</label>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    required
                    value={issueForm.quantity_kg}
                    onChange={(e) => setIssueForm({ ...issueForm, quantity_kg: e.target.value })}
                    placeholder="e.g. 50"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono font-bold outline-none focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Issue Date</label>
                  <input
                    type="date"
                    value={issueForm.issue_date}
                    onChange={(e) => setIssueForm({ ...issueForm, issue_date: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 outline-none focus:border-teal-600"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Received By (Production)</label>
                  <input
                    type="text"
                    value={issueForm.received_by_name}
                    onChange={(e) => setIssueForm({ ...issueForm, received_by_name: e.target.value })}
                    placeholder="e.g. Shift Supervisor"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 outline-none focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Reference / Batch</label>
                  <input
                    type="text"
                    value={issueForm.reference}
                    onChange={(e) => setIssueForm({ ...issueForm, reference: e.target.value })}
                    placeholder="e.g. Batch / Order #"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono outline-none focus:border-teal-600"
                  />
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={issueForm.notes}
                  onChange={(e) => setIssueForm({ ...issueForm, notes: e.target.value })}
                  placeholder="Optional remarks..."
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 outline-none focus:border-teal-600"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button type="button" onClick={() => setShowIssueModal(false)} className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-xl bg-[#0a1829] px-4 py-2 text-xs font-extrabold text-white hover:bg-teal-700 disabled:opacity-60">
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                Confirm Issue to PD
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
