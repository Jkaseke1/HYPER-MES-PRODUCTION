import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { format, isSameMonth } from 'date-fns';
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Clock,
  CreditCard,
  Fuel,
  Loader2,
  Receipt,
  ShoppingCart,
  Wrench,
  XCircle,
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
import { useAuth } from '../../context/AuthContext';
import {
  fetchOperationalRequests,
  fetchRecentAuditActivity,
  fetchRequestNotifications,
} from '../../lib/requestsService';
import {
  canUserActOnRequest,
  isRequestOverdue,
  REQUEST_TYPE_META,
  type OperationalRequest,
  type RequestAuditLog,
  type RequestNotification,
  type RequestType,
} from '../../types/requests';
import RequestsNavShell from '../../components/requests/RequestsNavShell';
import {
  OverdueBadge,
  PriorityBadge,
  RequestStatusBadge,
  RequestTypeBadge,
  SagePostingBadge,
} from '../../components/requests/RequestBadges';
import { supabase } from '../../lib/supabase';

const TYPE_CARDS: Array<{ type: RequestType; icon: any; shortLabel: string; hint: string }> = [
  { type: 'payment', icon: CreditCard, shortLabel: 'Payment', hint: 'Suppliers & Sage payout' },
  { type: 'leave', icon: CalendarDays, shortLabel: 'Leave', hint: 'Annual, sick & family' },
  { type: 'maintenance', icon: Wrench, shortLabel: 'Maintenance', hint: 'Breakdowns & spares' },
  { type: 'fuel', icon: Fuel, shortLabel: 'Fuel', hint: 'Fleet, plant & benefit' },
  { type: 'procurement', icon: ShoppingCart, shortLabel: 'Procurement', hint: 'Quotes, PO & GRN' },
  { type: 'expense', icon: Receipt, shortLabel: 'Expense', hint: 'Travel & claims' },
];

export default function RequestsDashboardPage() {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const [requests, setRequests] = useState<OperationalRequest[]>([]);
  const [activity, setActivity] = useState<RequestAuditLog[]>([]);
  const [unreadNotifications, setUnreadNotifications] = useState<RequestNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [queueTab, setQueueTab] = useState<'approvals' | 'latest'>('approvals');
  const [insightTab, setInsightTab] = useState<'departments' | 'audit'>('departments');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [reqs, logs, notifs] = await Promise.all([
        fetchOperationalRequests({ limit: 300 }),
        fetchRecentAuditActivity(15),
        fetchRequestNotifications(15),
      ]);
      setRequests(reqs);
      setActivity(logs);
      setUnreadNotifications(notifs.filter((n) => !n.is_read));
      // Best-effort overdue notification scan
      void supabase.rpc('check_overdue_operational_requests');
    } catch (err) {
      console.error('Failed to load Requests dashboard:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const metrics = useMemo(() => {
    const now = new Date();
    const awaitingMyApproval = requests.filter(
      (r) => canUserActOnRequest(r, user?.id, profile?.role, profile?.department).canAct
    );
    const mySubmitted = requests.filter((r) => r.requester_id === user?.id);
    const overdue = requests.filter((r) => isRequestOverdue(r));
    const approvedThisMonth = requests.filter(
      (r) =>
        ['approved', 'processing', 'partially_completed', 'completed'].includes(r.status) &&
        r.approved_at &&
        isSameMonth(new Date(r.approved_at), now)
    );
    const rejectedThisMonth = requests.filter(
      (r) => r.status === 'rejected' && isSameMonth(new Date(r.updated_at), now)
    );

    const pendingPayments = requests.filter(
      (r) =>
        r.request_type === 'payment' &&
        ['submitted', 'under_review', 'approved', 'processing'].includes(r.status) &&
        r.sage_payment_status !== 'paid'
    );
    const pendingPaymentsUsd = pendingPayments.reduce((s, r) => s + Number(r.amount_usd || 0), 0);

    const pendingFuel = requests.filter(
      (r) => r.request_type === 'fuel' && ['submitted', 'under_review', 'approved', 'processing'].includes(r.status)
    );
    const pendingFuelLitres = pendingFuel.reduce(
      (s, r) => s + Number(r.details?.quantity_litres ?? r.quantity ?? 0),
      0
    );

    const openMaintenance = requests.filter(
      (r) =>
        r.request_type === 'maintenance' &&
        ['submitted', 'under_review', 'approved', 'processing', 'partially_completed'].includes(r.status)
    );
    const criticalMaintenance = openMaintenance.filter(
      (r) => r.priority === 'critical' || r.details?.work_category === 'breakdown'
    );

    const deptCounts = new Map<string, { department: string; open: number; approved: number; total: number }>();
    requests.forEach((r) => {
      const dept = r.department || 'Unassigned';
      const entry = deptCounts.get(dept) || { department: dept, open: 0, approved: 0, total: 0 };
      entry.total += 1;
      if (['submitted', 'under_review', 'processing', 'returned_for_changes'].includes(r.status)) entry.open += 1;
      if (['approved', 'completed'].includes(r.status)) entry.approved += 1;
      deptCounts.set(dept, entry);
    });

    const byDepartment = Array.from(deptCounts.values()).sort((a, b) => b.total - a.total);

    return {
      awaitingMyApproval,
      mySubmitted,
      overdue,
      approvedThisMonth,
      rejectedThisMonth,
      pendingPayments,
      pendingPaymentsUsd,
      pendingFuel,
      pendingFuelLitres,
      openMaintenance,
      criticalMaintenance,
      byDepartment,
    };
  }, [requests, user?.id, profile?.role, profile?.department]);

  return (
    <RequestsNavShell
      title="Requests & Approvals"
      subtitle="Unified operational approvals, workflow routing, audit trail and Sage payment tracking."
      onRefresh={loadData}
      refreshing={loading}
    >
      {/* 1. Unified Executive KPI & Live Pipeline Strip (Replaces 7 stacked cards) */}
      <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-2xs">
        <div className="grid grid-cols-2 divide-y divide-slate-100 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          <button
            type="button"
            onClick={() => navigate('/requests/approvals')}
            className="group p-4 sm:p-5 text-left transition-colors hover:bg-amber-50/40"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">My Approvals</span>
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
                <Clock className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-2 text-2xl sm:text-3xl font-extrabold text-[#081928] tabular-nums">
              {metrics.awaitingMyApproval.length}
            </p>
            <p className="mt-1 text-[11px] font-semibold text-amber-700 group-hover:underline">
              Open queue →
            </p>
          </button>

          <button
            type="button"
            onClick={() => navigate('/requests/my-requests')}
            className="group p-4 sm:p-5 text-left transition-colors hover:bg-teal-50/40"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Submitted by Me</span>
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-teal-50 text-teal-600">
                <ClipboardList className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-2 text-2xl sm:text-3xl font-extrabold text-[#081928] tabular-nums">
              {metrics.mySubmitted.length}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              {metrics.mySubmitted.filter((r) => r.status === 'draft').length} draft ·{' '}
              {metrics.mySubmitted.filter((r) => r.status === 'returned_for_changes').length} returned
            </p>
          </button>

          <button
            type="button"
            onClick={() => navigate('/requests/departments?status=overdue')}
            className="group p-4 sm:p-5 text-left transition-colors hover:bg-rose-50/40"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Overdue SLA</span>
              <span
                className={`flex h-7 w-7 items-center justify-center rounded-lg ${
                  metrics.overdue.length > 0 ? 'bg-rose-50 text-rose-600' : 'bg-slate-100 text-slate-500'
                }`}
              >
                <AlertTriangle className="h-4 w-4" />
              </span>
            </div>
            <p
              className={`mt-2 text-2xl sm:text-3xl font-extrabold tabular-nums ${
                metrics.overdue.length > 0 ? 'text-rose-600' : 'text-[#081928]'
              }`}
            >
              {metrics.overdue.length}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              {unreadNotifications.length} unread alert{unreadNotifications.length === 1 ? '' : 's'}
            </p>
          </button>

          <div className="p-4 sm:p-5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                {format(new Date(), 'MMM yyyy')}
              </span>
              <div className="flex items-center gap-1">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <XCircle className="h-4 w-4 text-rose-400" />
              </div>
            </div>
            <div className="mt-2 flex items-baseline gap-3 tabular-nums">
              <span className="text-2xl font-extrabold text-emerald-700">
                {metrics.approvedThisMonth.length}
                <span className="ml-1 text-[11px] font-semibold text-emerald-600">ok</span>
              </span>
              <span className="text-2xl font-extrabold text-rose-600">
                {metrics.rejectedThisMonth.length}
                <span className="ml-1 text-[11px] font-semibold text-rose-500">rej</span>
              </span>
            </div>
            <p className="mt-1 text-[11px] text-slate-500">{requests.length} total visible</p>
          </div>
        </div>

        {/* Compact Operational Totals Footer Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => navigate('/requests/departments?type=payment')}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:border-teal-300 hover:bg-teal-50/50"
            >
              <CreditCard className="h-3.5 w-3.5 text-teal-600" />
              <span>Pending Payments:</span>
              <strong className="font-mono text-[#081928]">
                USD {metrics.pendingPaymentsUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </strong>
              <span className="rounded-full bg-slate-100 px-1.5 py-0.2 text-[10px] font-bold text-slate-600">
                {metrics.pendingPayments.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => navigate('/requests/departments?type=fuel')}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:border-orange-300 hover:bg-orange-50/50"
            >
              <Fuel className="h-3.5 w-3.5 text-orange-600" />
              <span>Pending Fuel:</span>
              <strong className="font-mono text-[#081928]">{metrics.pendingFuelLitres.toLocaleString()} L</strong>
              <span className="rounded-full bg-slate-100 px-1.5 py-0.2 text-[10px] font-bold text-slate-600">
                {metrics.pendingFuel.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => navigate('/requests/departments?type=maintenance')}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:border-amber-300 hover:bg-amber-50/50"
            >
              <Wrench className="h-3.5 w-3.5 text-amber-600" />
              <span>Maintenance:</span>
              <strong className="text-[#081928]">{metrics.openMaintenance.length} open</strong>
              {metrics.criticalMaintenance.length > 0 && (
                <span className="rounded-full bg-rose-100 px-1.5 py-0.2 text-[10px] font-bold text-rose-700">
                  {metrics.criticalMaintenance.length} critical
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => navigate('/requests/reports')}
            className="text-[11px] font-bold text-teal-700 hover:underline"
          >
            View full analytics →
          </button>
        </div>
      </section>

      {/* 2. Compact 6-Tile Quick Launcher */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-2xs">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold text-[#081928]">Quick Create</h2>
            <span className="text-xs text-slate-400">Pick a template to start a request</span>
          </div>
          <button
            type="button"
            onClick={() => navigate('/requests/templates')}
            className="text-xs font-semibold text-teal-700 hover:underline"
          >
            Manage templates
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {TYPE_CARDS.map(({ type, icon: Icon, shortLabel, hint }) => {
            const meta = REQUEST_TYPE_META[type];
            return (
              <button
                key={type}
                type="button"
                onClick={() => navigate(`/requests/new?type=${type}`)}
                className="group flex flex-col justify-between rounded-xl border border-slate-200/90 bg-slate-50/50 p-3 text-left transition-all hover:-translate-y-0.5 hover:border-teal-400 hover:bg-white hover:shadow-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className={`flex h-8 w-8 items-center justify-center rounded-lg border ${meta.accentBg} ${meta.accentText} ${meta.accentBorder}`}>
                    <Icon className="h-4 w-4" />
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-teal-600" />
                </div>
                <div className="mt-2.5">
                  <p className="text-xs font-bold text-slate-900 group-hover:text-teal-700">{shortLabel}</p>
                  <p className="mt-0.5 truncate text-[11px] text-slate-500">{hint}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. Main 2-Column Tabbed Workspace (Work Queue + Insights) */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left: Unified Action Queue / Latest Requests */}
        <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-2xs xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
            <div className="inline-flex rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setQueueTab('approvals')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
                  queueTab === 'approvals'
                    ? 'bg-white text-[#081928] shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>Action Required</span>
                <span
                  className={`rounded-full px-1.5 py-0.2 text-[10px] ${
                    metrics.awaitingMyApproval.length > 0
                      ? 'bg-amber-500 text-white'
                      : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {metrics.awaitingMyApproval.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setQueueTab('latest')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
                  queueTab === 'latest'
                    ? 'bg-white text-[#081928] shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>Latest Requests</span>
                <span className="rounded-full bg-slate-200 px-1.5 py-0.2 text-[10px] text-slate-600">
                  {requests.length}
                </span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => navigate(queueTab === 'approvals' ? '/requests/approvals' : '/requests/departments')}
              className="text-xs font-bold text-teal-700 hover:underline"
            >
              {queueTab === 'approvals' ? 'Open full queue →' : 'All department queues →'}
            </button>
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-14 text-sm text-slate-400">
              <Loader2 className="mr-2 h-5 w-5 animate-spin text-teal-600" /> Loading requests...
            </div>
          ) : queueTab === 'approvals' ? (
            metrics.awaitingMyApproval.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <CheckCircle2 className="mx-auto mb-2.5 h-9 w-9 text-emerald-400" />
                <p className="text-sm font-bold text-slate-800">Your approval queue is clear</p>
                <p className="mt-1 text-xs text-slate-500">No requests are currently waiting for your decision.</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {metrics.awaitingMyApproval.slice(0, 7).map((req) => (
                  <div
                    key={req.id}
                    onClick={() => navigate(`/requests/${req.id}`)}
                    className="flex cursor-pointer flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-slate-50/80"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-xs font-bold text-[#081928]">{req.request_number}</span>
                        <RequestTypeBadge type={req.request_type} />
                        <PriorityBadge priority={req.priority} />
                        {isRequestOverdue(req) && <OverdueBadge />}
                      </div>
                      <p className="mt-1 truncate text-sm font-semibold text-slate-800">{req.title}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {req.requester?.full_name || 'Requester'} · {req.department}
                        {req.amount > 0 && ` · ${req.currency} ${Number(req.amount).toLocaleString()}`}
                        {` · Step ${req.current_step_order}/${req.total_steps}`}
                      </p>
                    </div>
                    <span className="rounded-lg bg-[#081928] px-3 py-1.5 text-xs font-bold text-white">
                      Review
                    </span>
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50/80 text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Request</th>
                    <th className="px-4 py-2.5 font-semibold">Dept</th>
                    <th className="px-4 py-2.5 font-semibold">Value</th>
                    <th className="px-4 py-2.5 font-semibold">Status</th>
                    <th className="px-4 py-2.5 font-semibold">Sage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {requests.slice(0, 8).map((r) => (
                    <tr
                      key={r.id}
                      onClick={() => navigate(`/requests/${r.id}`)}
                      className="cursor-pointer transition-colors hover:bg-slate-50"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-bold text-[#081928]">{r.request_number}</span>
                          <RequestTypeBadge type={r.request_type} />
                        </div>
                        <p className="mt-0.5 max-w-[240px] truncate font-medium text-slate-800">{r.title}</p>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">{r.department}</td>
                      <td className="px-4 py-2.5 font-mono font-semibold text-slate-800">
                        {r.amount > 0 ? `${r.currency} ${Number(r.amount).toLocaleString()}` : r.quantity ? `${r.quantity} ${r.unit || ''}` : '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        <RequestStatusBadge status={r.status} />
                      </td>
                      <td className="px-4 py-2.5">
                        <SagePostingBadge status={r.sage_posting_status} />
                      </td>
                    </tr>
                  ))}
                  {requests.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-12 text-center text-slate-400">
                        No operational requests yet. Pick any template above to create one.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right: Unified Insights (By Department Chart | Audit Trail) */}
        <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-2xs xl:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
            <div className="inline-flex rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setInsightTab('departments')}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
                  insightTab === 'departments'
                    ? 'bg-white text-[#081928] shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                By Department
              </button>
              <button
                type="button"
                onClick={() => setInsightTab('audit')}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
                  insightTab === 'audit'
                    ? 'bg-white text-[#081928] shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Audit Feed
              </button>
            </div>
            <button
              type="button"
              onClick={() => navigate(insightTab === 'departments' ? '/requests/reports' : '/requests/reports?tab=audit')}
              className="text-xs font-bold text-teal-700 hover:underline"
            >
              {insightTab === 'departments' ? 'Full reports →' : 'Audit trail →'}
            </button>
          </div>

          {insightTab === 'departments' ? (
            <div className="p-4">
              {metrics.byDepartment.length === 0 ? (
                <div className="flex h-56 items-center justify-center text-center text-xs text-slate-400 px-6">
                  Department activity chart will populate automatically once requests are submitted.
                </div>
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={metrics.byDepartment.slice(0, 8)} margin={{ top: 8, right: 8, left: -16, bottom: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="department" tick={{ fontSize: 11, fill: '#475569' }} angle={-18} textAnchor="end" interval={0} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                      <Tooltip />
                      <Bar dataKey="open" name="Open / Review" fill="#d97706" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="approved" name="Approved / Done" fill="#0d9488" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          ) : (
            <div className="max-h-[340px] divide-y divide-slate-100 overflow-y-auto">
              {activity.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">No audit activity logged yet.</div>
              ) : (
                activity.map((log) => (
                  <div
                    key={log.id}
                    onClick={() => navigate(`/requests/${log.request_id}`)}
                    className="cursor-pointer px-4 py-3 transition-colors hover:bg-slate-50"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono font-bold text-teal-700">{log.request?.request_number || 'Request'}</span>
                      <span className="text-[11px] text-slate-400">
                        {format(new Date(log.created_at), 'dd MMM, HH:mm')}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs font-semibold text-slate-800">
                      {log.actor_name || 'System'} · {log.action.replace(/_/g, ' ')}
                    </p>
                    {log.comment && <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{log.comment}</p>}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </section>
    </RequestsNavShell>
  );
}
