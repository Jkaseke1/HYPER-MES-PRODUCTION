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

const TYPE_CARDS: Array<{ type: RequestType; icon: any }> = [
  { type: 'payment', icon: CreditCard },
  { type: 'leave', icon: CalendarDays },
  { type: 'maintenance', icon: Wrench },
  { type: 'fuel', icon: Fuel },
  { type: 'procurement', icon: ShoppingCart },
  { type: 'expense', icon: Receipt },
];

export default function RequestsDashboardPage() {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const [requests, setRequests] = useState<OperationalRequest[]>([]);
  const [activity, setActivity] = useState<RequestAuditLog[]>([]);
  const [unreadNotifications, setUnreadNotifications] = useState<RequestNotification[]>([]);
  const [loading, setLoading] = useState(true);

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
      subtitle="Unified operational approvals, workflow routing, audit trail and Sage payment tracking for Hyperfeeds."
      onRefresh={loadData}
      refreshing={loading}
    >
      {/* Top KPI Grid */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => navigate('/requests/approvals')}
          className="group rounded-xl border border-slate-200 bg-white p-5 text-left shadow-2xs transition-all hover:border-amber-400 hover:shadow-md"
        >
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Awaiting My Approval</p>
              <p className="mt-2 text-3xl font-bold text-[#0c1f2e]">{metrics.awaitingMyApproval.length}</p>
              <p className="mt-1 text-xs font-medium text-amber-700 group-hover:underline">
                Open approval queue →
              </p>
            </div>
            <div className="rounded-xl bg-amber-50 p-3 text-amber-600">
              <Clock className="h-6 w-6" />
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/requests/my-requests')}
          className="group rounded-xl border border-slate-200 bg-white p-5 text-left shadow-2xs transition-all hover:border-teal-400 hover:shadow-md"
        >
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Requests I Submitted</p>
              <p className="mt-2 text-3xl font-bold text-[#0c1f2e]">{metrics.mySubmitted.length}</p>
              <p className="mt-1 text-xs text-slate-500">
                {metrics.mySubmitted.filter((r) => r.status === 'draft').length} draft ·{' '}
                {metrics.mySubmitted.filter((r) => r.status === 'returned_for_changes').length} returned
              </p>
            </div>
            <div className="rounded-xl bg-teal-50 p-3 text-teal-600">
              <ClipboardList className="h-6 w-6" />
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/requests/departments?status=overdue')}
          className="group rounded-xl border border-slate-200 bg-white p-5 text-left shadow-2xs transition-all hover:border-rose-400 hover:shadow-md"
        >
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Overdue Requests</p>
              <p className={`mt-2 text-3xl font-bold ${metrics.overdue.length > 0 ? 'text-rose-600' : 'text-[#0c1f2e]'}`}>
                {metrics.overdue.length}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {unreadNotifications.length} unread notification{unreadNotifications.length === 1 ? '' : 's'}
              </p>
            </div>
            <div className={`rounded-xl p-3 ${metrics.overdue.length > 0 ? 'bg-rose-50 text-rose-600' : 'bg-slate-100 text-slate-500'}`}>
              <AlertTriangle className="h-6 w-6" />
            </div>
          </div>
        </button>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                This Month ({format(new Date(), 'MMM yyyy')})
              </p>
              <div className="mt-2 flex items-baseline gap-4">
                <div>
                  <span className="text-2xl font-bold text-emerald-700">{metrics.approvedThisMonth.length}</span>
                  <span className="ml-1 text-xs font-medium text-emerald-600">approved</span>
                </div>
                <div>
                  <span className="text-2xl font-bold text-rose-600">{metrics.rejectedThisMonth.length}</span>
                  <span className="ml-1 text-xs font-medium text-rose-500">rejected</span>
                </div>
              </div>
              <p className="mt-1 text-xs text-slate-500">{requests.length} total visible requests</p>
            </div>
            <div className="flex flex-col gap-1">
              <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              <XCircle className="h-5 w-5 text-rose-500" />
            </div>
          </div>
        </div>
      </section>

      {/* Operational Category Monitors */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div
          onClick={() => navigate('/requests/departments?type=payment')}
          className="cursor-pointer rounded-xl border border-slate-200 bg-white p-4 transition-all hover:border-teal-400 hover:shadow-sm"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="rounded-lg bg-teal-50 p-2 text-teal-700">
                <CreditCard className="h-4 w-4" />
              </div>
              <span className="text-sm font-bold text-slate-800">Pending Payment Requests</span>
            </div>
            <span className="rounded-full bg-teal-50 px-2.5 py-0.5 text-xs font-bold text-teal-800">
              {metrics.pendingPayments.length}
            </span>
          </div>
          <p className="mt-3 font-mono text-2xl font-bold text-[#0c1f2e]">
            USD {metrics.pendingPaymentsUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </p>
          <p className="mt-1 text-xs text-slate-500">Awaiting approval, Sage review, or payout completion</p>
        </div>

        <div
          onClick={() => navigate('/requests/departments?type=fuel')}
          className="cursor-pointer rounded-xl border border-slate-200 bg-white p-4 transition-all hover:border-orange-400 hover:shadow-sm"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="rounded-lg bg-orange-50 p-2 text-orange-700">
                <Fuel className="h-4 w-4" />
              </div>
              <span className="text-sm font-bold text-slate-800">Pending Fuel Requests</span>
            </div>
            <span className="rounded-full bg-orange-50 px-2.5 py-0.5 text-xs font-bold text-orange-800">
              {metrics.pendingFuel.length}
            </span>
          </div>
          <p className="mt-3 font-mono text-2xl font-bold text-[#0c1f2e]">
            {metrics.pendingFuelLitres.toLocaleString()} L
          </p>
          <p className="mt-1 text-xs text-slate-500">Fleet & plant fuel requisitions pending approval or issue</p>
        </div>

        <div
          onClick={() => navigate('/requests/departments?type=maintenance')}
          className="cursor-pointer rounded-xl border border-slate-200 bg-white p-4 transition-all hover:border-amber-400 hover:shadow-sm"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="rounded-lg bg-amber-50 p-2 text-amber-700">
                <Wrench className="h-4 w-4" />
              </div>
              <span className="text-sm font-bold text-slate-800">Open Maintenance Requests</span>
            </div>
            <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-800">
              {metrics.openMaintenance.length}
            </span>
          </div>
          <p className="mt-3 text-2xl font-bold text-[#0c1f2e]">
            {metrics.criticalMaintenance.length}{' '}
            <span className="text-sm font-medium text-rose-600">breakdown / critical</span>
          </p>
          <p className="mt-1 text-xs text-slate-500">Linked to plant assets, spares & maintenance work orders</p>
        </div>
      </section>

      {/* Request Type Cards — Quick Start */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-[#0c1f2e]">Start a New Operational Request</h2>
            <p className="text-xs text-slate-500">Choose a request template — routing rules, SLA timers and required documents apply automatically.</p>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {TYPE_CARDS.map(({ type, icon: Icon }) => {
            const meta = REQUEST_TYPE_META[type];
            return (
              <button
                key={type}
                type="button"
                onClick={() => navigate(`/requests/new?type=${type}`)}
                className="group flex items-start gap-3.5 rounded-xl border border-slate-200 bg-slate-50/40 p-4 text-left transition-all hover:border-teal-500 hover:bg-white hover:shadow-sm"
              >
                <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${meta.accentBg} ${meta.accentText} ${meta.accentBorder}`}>
                  <Icon className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-bold text-slate-900 group-hover:text-teal-700">{meta.label}</p>
                    <ArrowRight className="h-4 w-4 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-teal-600" />
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-500">{meta.description}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Main Split: Action Queue + Requests by Department Chart */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Awaiting My Approval */}
        <div className="rounded-xl border border-slate-200 bg-white shadow-2xs xl:col-span-7">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="text-base font-bold text-[#0c1f2e]">Action Required — My Approvals</h2>
              <p className="text-xs text-slate-500">Requests currently routed to your role or explicitly assigned to you</p>
            </div>
            <button
              type="button"
              onClick={() => navigate('/requests/approvals')}
              className="text-xs font-bold text-teal-700 hover:underline"
            >
              View all ({metrics.awaitingMyApproval.length})
            </button>
          </div>
          {loading ? (
            <div className="flex items-center justify-center py-12 text-slate-400">
              <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading requests...
            </div>
          ) : metrics.awaitingMyApproval.length === 0 ? (
            <div className="py-12 text-center text-slate-400">
              <CheckCircle2 className="mx-auto mb-2 h-8 w-8 text-emerald-400" />
              <p className="text-sm font-medium text-slate-600">Your approval queue is clear</p>
              <p className="mt-1 text-xs">No requests are currently waiting for your action.</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {metrics.awaitingMyApproval.slice(0, 6).map((req) => (
                <div
                  key={req.id}
                  onClick={() => navigate(`/requests/${req.id}`)}
                  className="flex cursor-pointer flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-slate-50"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-[#0c1f2e]">{req.request_number}</span>
                      <RequestTypeBadge type={req.request_type} />
                      <PriorityBadge priority={req.priority} />
                      {isRequestOverdue(req) && <OverdueBadge />}
                    </div>
                    <p className="mt-1 truncate text-sm font-semibold text-slate-800">{req.title}</p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {req.requester?.full_name || 'Requester'} · {req.department}
                      {req.amount > 0 && ` · ${req.currency} ${Number(req.amount).toLocaleString()}`}
                      {` · Step ${req.current_step_order}/${req.total_steps}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-lg bg-[#0c1f2e] px-3 py-1.5 text-xs font-semibold text-white">
                      Review
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Requests by Department Chart */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs xl:col-span-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-[#0c1f2e]">Requests by Department</h2>
              <p className="text-xs text-slate-500">Open vs approved operational requests across Hyperfeeds</p>
            </div>
            <button
              type="button"
              onClick={() => navigate('/requests/reports')}
              className="text-xs font-bold text-teal-700 hover:underline"
            >
              Full reports
            </button>
          </div>
          {metrics.byDepartment.length === 0 ? (
            <div className="flex h-60 items-center justify-center text-xs text-slate-400">
              No requests recorded yet. Create your first request to populate live analytics.
            </div>
          ) : (
            <div className="h-64">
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
      </section>

      {/* Recent Requests & Recent Audit Activity */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <div className="rounded-xl border border-slate-200 bg-white shadow-2xs xl:col-span-7">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="text-base font-bold text-[#0c1f2e]">Latest Operational Requests</h2>
              <p className="text-xs text-slate-500">Live records scoped to your role and department visibility</p>
            </div>
            <button
              type="button"
              onClick={() => navigate('/requests/departments')}
              className="text-xs font-bold text-teal-700 hover:underline"
            >
              Open department queues
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Request</th>
                  <th className="px-4 py-2.5 font-semibold">Department</th>
                  <th className="px-4 py-2.5 font-semibold">Value</th>
                  <th className="px-4 py-2.5 font-semibold">Workflow</th>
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
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-[#0c1f2e]">{r.request_number}</span>
                        <RequestTypeBadge type={r.request_type} />
                      </div>
                      <p className="mt-0.5 max-w-[260px] truncate font-medium text-slate-800">{r.title}</p>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{r.department}</td>
                    <td className="px-4 py-3 font-mono font-semibold text-slate-800">
                      {r.amount > 0 ? `${r.currency} ${Number(r.amount).toLocaleString()}` : r.quantity ? `${r.quantity} ${r.unit || ''}` : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <RequestStatusBadge status={r.status} />
                    </td>
                    <td className="px-4 py-3">
                      <SagePostingBadge status={r.sage_posting_status} />
                    </td>
                  </tr>
                ))}
                {!loading && requests.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-slate-400">
                      No operational requests yet. Click <strong>New Request</strong> to submit one.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white shadow-2xs xl:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="text-base font-bold text-[#0c1f2e]">Recent Audit Activity</h2>
              <p className="text-xs text-slate-500">Immutable operational approval & workflow events</p>
            </div>
            <button
              type="button"
              onClick={() => navigate('/requests/reports?tab=audit')}
              className="text-xs font-bold text-teal-700 hover:underline"
            >
              Audit trail
            </button>
          </div>
          <div className="max-h-[420px] divide-y divide-slate-100 overflow-y-auto">
            {activity.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">No recent activity logged yet.</div>
            ) : (
              activity.map((log) => (
                <div
                  key={log.id}
                  onClick={() => navigate(`/requests/${log.request_id}`)}
                  className="cursor-pointer px-5 py-3 transition-colors hover:bg-slate-50"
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
        </div>
      </section>
    </RequestsNavShell>
  );
}
