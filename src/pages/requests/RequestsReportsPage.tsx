import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { format } from 'date-fns';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  Fuel,
  Loader2,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { fetchOperationalRequests, fetchRecentAuditActivity } from '../../lib/requestsService';
import { FUEL_VEHICLE_CATEGORIES, isRequestOverdue, type FuelVehicleCategory, type OperationalRequest, type RequestAuditLog } from '../../types/requests';
import RequestsNavShell from '../../components/requests/RequestsNavShell';
import {
  OverdueBadge,
  RequestStatusBadge,
  RequestTypeBadge,
  SagePaymentBadge,
  SagePostingBadge,
} from '../../components/requests/RequestBadges';

export default function RequestsReportsPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<'analytics' | 'sage' | 'fuel_maint' | 'audit'>(
    (searchParams.get('tab') as any) || 'analytics'
  );

  const [requests, setRequests] = useState<OperationalRequest[]>([]);
  const [auditLogs, setAuditLogs] = useState<RequestAuditLog[]>([]);
  const [fuelVariance, setFuelVariance] = useState<any[]>([]);
  const [maintByAsset, setMaintByAsset] = useState<any[]>([]);
  const [sageExceptions, setSageExceptions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const loadReports = useCallback(async () => {
    setLoading(true);
    try {
      const [reqs, logs, fuelRes, maintRes, sageRes] = await Promise.all([
        fetchOperationalRequests({ limit: 500 }),
        fetchRecentAuditActivity(120),
        supabase.from('v_fuel_variance_report').select('*').order('issued_at', { ascending: false }).limit(100),
        supabase.from('v_maintenance_cost_by_asset').select('*').order('total_estimated_cost_usd', { ascending: false }),
        supabase.from('v_sage_reconciliation_exceptions').select('*').order('updated_at', { ascending: false }),
      ]);
      setRequests(reqs);
      setAuditLogs(logs);
      setFuelVariance(fuelRes.data || []);
      setMaintByAsset(maintRes.data || []);
      setSageExceptions(sageRes.data || []);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load reports.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const analytics = useMemo(() => {
    // 1. Volumes by department
    const deptMap = new Map<string, { department: string; count: number; totalUsd: number }>();
    requests.forEach((r) => {
      const d = r.department || 'Unassigned';
      const entry = deptMap.get(d) || { department: d, count: 0, totalUsd: 0 };
      entry.count += 1;
      entry.totalUsd += Number(r.amount_usd || 0);
      deptMap.set(d, entry);
    });
    const byDepartment = Array.from(deptMap.values()).sort((a, b) => b.count - a.count);

    // 2. Approval turnaround time (hours)
    const turnaroundHours: number[] = [];
    requests.forEach((r) => {
      if (r.submitted_at && r.approved_at) {
        const hrs = (new Date(r.approved_at).getTime() - new Date(r.submitted_at).getTime()) / 3600000;
        if (hrs >= 0) turnaroundHours.push(hrs);
      }
    });
    const avgTurnaroundHours =
      turnaroundHours.length > 0
        ? Math.round((turnaroundHours.reduce((a, b) => a + b, 0) / turnaroundHours.length) * 10) / 10
        : 0;

    // 3. Payment requests by status
    const paymentRequests = requests.filter((r) => r.request_type === 'payment');
    const paymentByStatusMap = new Map<string, { status: string; count: number; amountUsd: number }>();
    paymentRequests.forEach((r) => {
      const e = paymentByStatusMap.get(r.status) || { status: r.status, count: 0, amountUsd: 0 };
      e.count += 1;
      e.amountUsd += Number(r.amount_usd || 0);
      paymentByStatusMap.set(r.status, e);
    });
    const paymentsByStatus = Array.from(paymentByStatusMap.values());

    // 4. Procurement commitments
    const procurementCommitmentsUsd = requests
      .filter((r) => r.request_type === 'procurement' && ['approved', 'processing', 'partially_completed', 'completed'].includes(r.status))
      .reduce((s, r) => s + Number(r.amount_usd || 0), 0);

    // 5. Approved vs Paid amounts (Payment + Expense + Procurement)
    const financialApproved = requests.filter(
      (r) =>
        ['payment', 'expense', 'procurement'].includes(r.request_type) &&
        ['approved', 'processing', 'partially_completed', 'completed'].includes(r.status)
    );
    const totalApprovedUsd = financialApproved.reduce((s, r) => s + Number(r.amount_usd || 0), 0);
    const totalPaidUsd = financialApproved
      .filter((r) => r.sage_payment_status === 'paid' || r.status === 'completed')
      .reduce((s, r) => s + Number(r.amount_usd || 0), 0);

    // 6. Overdue requests
    const overdue = requests.filter(isRequestOverdue);

    return {
      byDepartment,
      avgTurnaroundHours,
      paymentsByStatus,
      procurementCommitmentsUsd,
      totalApprovedUsd,
      totalPaidUsd,
      overdue,
    };
  }, [requests]);

  function handleExportExcel() {
    const wb = XLSX.utils.book_new();
    const reqSheet = XLSX.utils.json_to_sheet(
      requests.map((r) => ({
        RequestNumber: r.request_number,
        Type: r.request_type,
        Title: r.title,
        Department: r.department,
        CostCentre: r.cost_centre || '',
        Requester: r.requester?.full_name || '',
        Supplier: r.supplier?.name || r.supplier_name || '',
        Amount: r.amount,
        Currency: r.currency,
        AmountUSD: r.amount_usd,
        WorkflowStatus: r.status,
        SagePostingStatus: r.sage_posting_status,
        SagePaymentStatus: r.sage_payment_status,
        SageDocID: r.sage_document_id || '',
        CreatedAt: r.created_at,
      }))
    );
    XLSX.utils.book_append_sheet(wb, reqSheet, 'Operational Requests');

    if (sageExceptions.length > 0) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sageExceptions), 'Sage Exceptions');
    }
    if (fuelVariance.length > 0) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(fuelVariance), 'Fuel Variance');
    }
    if (maintByAsset.length > 0) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(maintByAsset), 'Maintenance Cost');
    }

    XLSX.writeFile(wb, `PlantControl_Requests_Report_${format(new Date(), 'yyyy-MM-dd')}.xlsx`);
    toast.success('Exported Excel report.');
  }

  function handleExportCsv() {
    const headers = ['RequestNumber', 'Type', 'Title', 'Department', 'Amount', 'Currency', 'Status', 'SagePosting', 'SagePayment', 'CreatedAt'];
    const lines = [
      headers.join(','),
      ...requests.map((r) =>
        [
          r.request_number,
          r.request_type,
          `"${(r.title || '').replace(/"/g, '""')}"`,
          `"${r.department}"`,
          r.amount,
          r.currency,
          r.status,
          r.sage_posting_status,
          r.sage_payment_status,
          r.created_at,
        ].join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `PlantControl_Requests_${format(new Date(), 'yyyy-MM-dd')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Exported CSV report.');
  }

  const totalReportUsd = requests.reduce((sum, r) => sum + Number(r.amount_usd || 0), 0);

  return (
    <RequestsNavShell
      title="Reports, Sage Exceptions & Audit Trail"
      subtitle="Live operational metrics backed by PlantControl Supabase views (Power BI compatible), Sage exception triage, and immutable audit history."
      onRefresh={loadReports}
      refreshing={loading}
      summaryMetrics={[
        { label: 'Total Requests', value: requests.length, sublabel: 'In reporting window', tone: 'emerald' },
        { label: 'Total Value (USD)', value: `USD ${totalReportUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, sublabel: 'Across all departments', tone: 'sky' },
        { label: 'Sage Exceptions', value: sageExceptions.length, sublabel: sageExceptions.length > 0 ? 'Requires Finance review' : 'Zero Sage errors', tone: sageExceptions.length > 0 ? 'rose' : 'emerald' },
        { label: 'Audit Events', value: auditLogs.length, sublabel: 'Immutable governance log', tone: 'violet' },
      ]}
      actions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-white hover:bg-white/20"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-white hover:bg-white/20"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" /> Export Excel
          </button>
        </div>
      }
    >
      {/* Report Section Tabs */}
      <div className="flex flex-wrap gap-2">
        {[
          { key: 'analytics', label: 'Executive & Financial Reports' },
          { key: 'sage', label: `Sage Reconciliation Exceptions (${sageExceptions.length})` },
          { key: 'fuel_maint', label: 'Fuel Variance & Maintenance Cost' },
          { key: 'audit', label: `Immutable Audit Trail (${auditLogs.length})` },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key as any)}
            className={`rounded-lg border px-3.5 py-2 text-xs font-bold transition-colors ${
              activeTab === tab.key
                ? 'border-[#0c1f2e] bg-[#0c1f2e] text-white'
                : 'border-slate-200 bg-white text-slate-600 hover:border-teal-400 hover:text-teal-700'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-20 text-slate-400">
          <Loader2 className="mr-2 h-6 w-6 animate-spin text-teal-600" /> Loading live analytics...
        </div>
      ) : (
        <>
          {/* ── TAB 1: ANALYTICS ── */}
          {activeTab === 'analytics' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-semibold uppercase text-slate-500">Avg Approval Turnaround</p>
                  <p className="mt-2 font-mono text-2xl font-bold text-[#0c1f2e]">{analytics.avgTurnaroundHours} hrs</p>
                  <p className="mt-1 text-xs text-slate-400">Submitted → Final Approval</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-semibold uppercase text-slate-500">Approved vs Paid (USD)</p>
                  <p className="mt-2 font-mono text-xl font-bold text-emerald-700">
                    ${analytics.totalPaidUsd.toLocaleString()} <span className="text-sm font-normal text-slate-400">/ ${analytics.totalApprovedUsd.toLocaleString()}</span>
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    {analytics.totalApprovedUsd > 0 ? `${Math.round((analytics.totalPaidUsd / analytics.totalApprovedUsd) * 100)}% settled` : 'No approved payables yet'}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-semibold uppercase text-slate-500">Procurement Commitments</p>
                  <p className="mt-2 font-mono text-2xl font-bold text-indigo-700">
                    ${analytics.procurementCommitmentsUsd.toLocaleString()}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">Approved & active PO commitments</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-semibold uppercase text-slate-500">Overdue / Sage Exceptions</p>
                  <p className="mt-2 font-mono text-2xl font-bold text-rose-600">
                    {analytics.overdue.length} / {sageExceptions.length}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">Overdue approvals · Unmatched Sage</p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                <div className="rounded-xl border border-slate-200 bg-white p-5 xl:col-span-7">
                  <h2 className="text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">
                    Request Volumes by Department
                  </h2>
                  <div className="mt-4 h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={analytics.byDepartment}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="department" tick={{ fontSize: 11 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Bar dataKey="count" name="Total Requests" fill="#0d9488" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5 xl:col-span-5">
                  <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">
                    Payment Requests by Status
                  </h2>
                  {analytics.paymentsByStatus.length === 0 ? (
                    <p className="py-10 text-center text-xs text-slate-400">No payment requests recorded yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs">
                      {analytics.paymentsByStatus.map((row) => (
                        <div key={row.status} className="flex items-center justify-between py-2.5">
                          <RequestStatusBadge status={row.status} />
                          <div className="text-right">
                            <span className="font-bold text-slate-800">{row.count} req</span>
                            <span className="ml-3 font-mono font-bold text-[#0c1f2e]">
                              USD {row.amountUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Overdue Requests Table */}
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="mb-3 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">
                  <AlertTriangle className="h-4 w-4 text-rose-600" /> Overdue Requests ({analytics.overdue.length})
                </h2>
                {analytics.overdue.length === 0 ? (
                  <p className="text-xs text-slate-400">No requests are currently past SLA.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Request</th>
                          <th className="px-3 py-2">Department</th>
                          <th className="px-3 py-2">Awaiting Role</th>
                          <th className="px-3 py-2">SLA Due</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {analytics.overdue.map((r) => (
                          <tr key={r.id} onClick={() => navigate(`/requests/${r.id}`)} className="cursor-pointer hover:bg-slate-50">
                            <td className="px-3 py-2.5">
                              <span className="font-mono font-bold text-[#0c1f2e]">{r.request_number}</span>{' '}
                              <OverdueBadge />
                              <p className="text-slate-700">{r.title}</p>
                            </td>
                            <td className="px-3 py-2.5">{r.department}</td>
                            <td className="px-3 py-2.5 capitalize">{(r.current_approver_role || '—').replace(/_/g, ' ')}</td>
                            <td className="px-3 py-2.5 font-mono text-rose-600">
                              {r.due_at ? format(new Date(r.due_at), 'dd MMM yyyy HH:mm') : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── TAB 2: SAGE RECONCILIATION & EXCEPTION QUEUE ── */}
          {activeTab === 'sage' && (
            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-base font-bold text-[#0c1f2e]">
                    <ShieldAlert className="h-5 w-5 text-amber-600" /> Sage Integration & Exception Queue
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Approved Sage-connected requests pending review, unmatched document references, or failed postings. Auto-posting remains disabled pending Sage write-enabled confirmation.
                  </p>
                </div>
              </div>
              {sageExceptions.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-400">No Sage reconciliation exceptions or pending reviews.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-2.5">Request</th>
                        <th className="px-3 py-2.5">Supplier / Code</th>
                        <th className="px-3 py-2.5 text-right">Amount</th>
                        <th className="px-3 py-2.5">Workflow</th>
                        <th className="px-3 py-2.5">Sage Posting</th>
                        <th className="px-3 py-2.5">Payment</th>
                        <th className="px-3 py-2.5">Error / Exception</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {sageExceptions.map((ex) => (
                        <tr key={ex.id} onClick={() => navigate(`/requests/${ex.id}`)} className="cursor-pointer hover:bg-slate-50">
                          <td className="px-3 py-3">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-bold text-[#0c1f2e]">{ex.request_number}</span>
                              <RequestTypeBadge type={ex.request_type} />
                            </div>
                            <p className="mt-0.5 text-slate-700">{ex.title}</p>
                          </td>
                          <td className="px-3 py-3">
                            <p className="font-semibold text-slate-800">{ex.supplier_name || '—'}</p>
                            <p className="font-mono text-[11px] text-slate-400">{ex.sage_supplier_code || 'No Sage code'}</p>
                          </td>
                          <td className="px-3 py-3 text-right font-mono font-bold text-slate-900">
                            {ex.currency} {Number(ex.amount || 0).toLocaleString()}
                          </td>
                          <td className="px-3 py-3"><RequestStatusBadge status={ex.workflow_status} /></td>
                          <td className="px-3 py-3"><SagePostingBadge status={ex.sage_posting_status} /></td>
                          <td className="px-3 py-3"><SagePaymentBadge status={ex.sage_payment_status} /></td>
                          <td className="max-w-[240px] px-3 py-3 text-rose-700">
                            {ex.sage_error_message || 'Awaiting Finance Sage verification'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* ── TAB 3: FUEL VARIANCE & MAINTENANCE COST ── */}
          {activeTab === 'fuel_maint' && (
            <div className="space-y-5">
              <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
                <h2 className="mb-3 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">
                  <Fuel className="h-4 w-4 text-orange-600" /> Fuel Usage & Variance Report (By Vehicle Category)
                </h2>
                {fuelVariance.length > 0 && (
                  <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {(Object.keys(FUEL_VEHICLE_CATEGORIES) as FuelVehicleCategory[]).map((cat) => {
                      const rows = fuelVariance.filter((r) => (r.vehicle_category || 'company_truck') === cat);
                      const issued = rows.reduce((s, r) => s + Number(r.issued_litres || 0), 0);
                      const cost = rows.reduce((s, r) => s + Number(r.total_cost || 0), 0);
                      return (
                        <div key={cat} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs">
                          <span className={`inline-flex rounded border px-2 py-0.5 text-[10px] font-bold ${FUEL_VEHICLE_CATEGORIES[cat].badge}`}>
                            {FUEL_VEHICLE_CATEGORIES[cat].label}
                          </span>
                          <p className="mt-2 font-mono text-lg font-bold text-[#0c1f2e]">{issued.toLocaleString()} L</p>
                          <p className="text-[11px] text-slate-500">
                            {rows.length} issue(s) · USD {cost.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}
                {fuelVariance.length === 0 ? (
                  <p className="py-8 text-center text-xs text-slate-400">No fuel issue records logged yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Request / Voucher</th>
                          <th className="px-3 py-2">Category</th>
                          <th className="px-3 py-2">Vehicle / Driver</th>
                          <th className="px-3 py-2 text-right">Requested (L)</th>
                          <th className="px-3 py-2 text-right">Issued (L)</th>
                          <th className="px-3 py-2 text-right">Variance</th>
                          <th className="px-3 py-2 text-right">Actual km/L</th>
                          <th className="px-3 py-2 text-right">Cost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {fuelVariance.map((row) => {
                          const cat = (row.vehicle_category as FuelVehicleCategory) || 'company_truck';
                          const meta = FUEL_VEHICLE_CATEGORIES[cat] || FUEL_VEHICLE_CATEGORIES.company_truck;
                          return (
                            <tr key={row.issue_id} onClick={() => navigate(`/requests/${row.request_id}`)} className="cursor-pointer hover:bg-slate-50">
                              <td className="px-3 py-2.5 font-mono">
                                <span className="font-bold text-[#0c1f2e]">{row.request_number}</span>
                                <p className="text-[11px] text-slate-500">{row.voucher_number}</p>
                              </td>
                              <td className="px-3 py-2.5">
                                <span className={`inline-flex rounded border px-2 py-0.5 text-[10px] font-bold ${meta.badge}`}>
                                  {meta.shortLabel}
                                </span>
                                {row.benefit_period && <p className="mt-0.5 font-mono text-[10px] text-slate-500">{row.benefit_period}</p>}
                              </td>
                              <td className="px-3 py-2.5">
                                <p className="font-semibold text-slate-800">{row.vehicle_or_equipment}</p>
                                <p className="text-[11px] text-slate-500">{row.driver_or_operator || '—'}</p>
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono">{row.requested_litres}</td>
                              <td className="px-3 py-2.5 text-right font-mono font-bold">{row.issued_litres}</td>
                              <td className={`px-3 py-2.5 text-right font-mono font-bold ${Number(row.variance_litres) > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                                {Number(row.variance_litres) > 0 ? '+' : ''}{row.variance_litres} L ({row.variance_pct}%)
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono">{row.actual_kml ?? '—'}</td>
                              <td className="px-3 py-2.5 text-right font-mono font-semibold">
                                {row.currency} {Number(row.total_cost || 0).toLocaleString()}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
                <h2 className="mb-3 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">
                  <Wrench className="h-4 w-4 text-amber-600" /> Maintenance Cost by Asset & Plant Area
                </h2>
                {maintByAsset.length === 0 ? (
                  <p className="py-8 text-center text-xs text-slate-400">No maintenance requests logged yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Asset / Machine</th>
                          <th className="px-3 py-2">Plant Area</th>
                          <th className="px-3 py-2 text-right">Requests</th>
                          <th className="px-3 py-2 text-right">Breakdowns</th>
                          <th className="px-3 py-2 text-right">Open</th>
                          <th className="px-3 py-2 text-right">Est. Cost (USD)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {maintByAsset.map((row, idx) => (
                          <tr key={idx} className="hover:bg-slate-50">
                            <td className="px-3 py-2.5 font-semibold text-slate-800">
                              {row.asset_name} <span className="font-mono text-[11px] text-slate-400">({row.asset_code})</span>
                            </td>
                            <td className="px-3 py-2.5 text-slate-600">{row.plant_area}</td>
                            <td className="px-3 py-2.5 text-right font-mono">{row.total_requests}</td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-rose-600">{row.breakdown_count}</td>
                            <td className="px-3 py-2.5 text-right font-mono text-amber-700">{row.open_count}</td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-[#0c1f2e]">
                              USD {Number(row.total_estimated_cost_usd || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* ── TAB 4: COMPANY-WIDE IMMUTABLE AUDIT TRAIL ── */}
          {activeTab === 'audit' && (
            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
              <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">
                Immutable Audit Trail (Append-Only Ledger)
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                    <tr>
                      <th className="px-3 py-2.5">Timestamp</th>
                      <th className="px-3 py-2.5">Request</th>
                      <th className="px-3 py-2.5">Actor & Role</th>
                      <th className="px-3 py-2.5">Action</th>
                      <th className="px-3 py-2.5">Transition</th>
                      <th className="px-3 py-2.5">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {auditLogs.map((log) => (
                      <tr key={log.id} onClick={() => navigate(`/requests/${log.request_id}`)} className="cursor-pointer hover:bg-slate-50">
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-slate-500">
                          {format(new Date(log.created_at), 'dd MMM yyyy HH:mm:ss')}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-bold text-[#0c1f2e]">
                          {log.request?.request_number || log.request_id.slice(0, 8)}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="font-semibold text-slate-800">{log.actor_name || 'System'}</span>
                          <span className="ml-1 text-[10px] uppercase text-slate-400">{log.actor_role}</span>
                        </td>
                        <td className="px-3 py-2.5 font-semibold capitalize text-teal-800">
                          {log.action.replace(/_/g, ' ')}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-[11px] text-slate-500">
                          {log.from_status ? `${log.from_status} → ${log.to_status}` : log.to_status || '—'}
                        </td>
                        <td className="max-w-[320px] truncate px-3 py-2.5 text-slate-600">{log.comment || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </RequestsNavShell>
  );
}
