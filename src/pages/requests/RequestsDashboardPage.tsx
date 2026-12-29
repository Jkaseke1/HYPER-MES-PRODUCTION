import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { format, isSameMonth } from 'date-fns';
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  Fuel,
  Loader2,
  Receipt,
  ShoppingCart,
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
import { useAuth } from '../../context/AuthContext';
import {
  fetchOperationalRequests,
  fetchRecentAuditActivity,
  fetchRequestNotifications,
} from '../../lib/requestsService';
import {
  canUserActOnRequest,
  isRequestOverdue,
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
      summaryMetrics={[
        {
          label: 'Awaiting My Approval',
          value: metrics.awaitingMyApproval.length,
          sublabel: metrics.awaitingMyApproval.length > 0 ? 'Click to review queue' : 'All caught up',
          tone: metrics.awaitingMyApproval.length > 0 ? 'amber' : 'emerald',
          to: '/requests/approvals',
        },
        {
          label: 'Pending Payments',
          value: `USD ${metrics.pendingPaymentsUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          sublabel: `${metrics.pendingPayments.length} open · ${metrics.approvedThisMonth.length} approved this month`,
          tone: 'sky',
          to: '/requests/departments?type=payment',
        },
        {
          label: 'Pending Fuel',
          value: `${metrics.pendingFuelLitres.toLocaleString()} L`,
          sublabel: `${metrics.pendingFuel.length} requisition${metrics.pendingFuel.length === 1 ? '' : 's'} · ${metrics.openMaintenance.length} maint. open`,
          tone: 'violet',
          to: '/requests/departments?type=fuel',
        },
        {
          label: 'Overdue SLA',
          value: metrics.overdue.length,
          sublabel: `${metrics.mySubmitted.length} submitted · ${unreadNotifications.length} unread alert${unreadNotifications.length === 1 ? '' : 's'}`,
          tone: metrics.overdue.length > 0 ? 'rose' : 'emerald',
          to: '/requests/departments?status=overdue',
        },
      ]}
    >
      {/* Sleek 6-Tile Quick Start Strip (Summary Metrics Live Inside Glossy Header Above) */}
      <section className="rounded-2xl bg-white p-4 ring-1 ring-slate-900/[0.06] shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.08)]">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-950">Start a New Request</h2>
            <p className="text-xs text-slate-500">Pick a template — routing rules, authority limits, and SLA timers apply automatically.</p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/requests/templates')}
            className="text-xs font-semibold text-teal-700 hover:text-teal-900"
          >
            Templates →
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {TYPE_CARDS.map(({ type, icon: Icon, shortLabel, hint }) => (
            <button
              key={type}
              type="button"
              onClick={() => navigate(`/requests/new?type=${type}`)}
              className="group flex flex-col justify-between rounded-xl bg-gradient-to-b from-slate-50/90 to-white p-3.5 text-left ring-1 ring-slate-200/80 transition-all hover:-translate-y-0.5 hover:ring-teal-400 hover:shadow-md"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#0a2338] to-[#0d4f58] text-emerald-300 shadow-sm group-hover:from-emerald-500 group-hover:to-teal-600 group-hover:text-white transition-all">
                  <Icon className="h-4 w-4" />
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-teal-600" />
              </div>
              <div className="mt-3">
                <p className="text-xs font-bold text-slate-900 group-hover:text-teal-700">{shortLabel}</p>
                <p className="mt-0.5 truncate text-[11px] text-slate-500">{hint}</p>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Bottom 2-Column Workspace: Work Queue (Left 8) + Insights (Right 4) */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left: Unified Action Queue / Latest Requests */}
        <div className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-900/[0.06] shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.08)] xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
            <div className="inline-flex rounded-xl bg-slate-100/90 p-1">
              <button
                type="button"
                onClick={() => setQueueTab('approvals')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
                  queueTab === 'approvals'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <span>Action Required</span>
                <span
                  className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold ${
                    metrics.awaitingMyApproval.length > 0
                      ? 'bg-amber-500 text-white'
                      : 'bg-slate-200/80 text-slate-600'
                  }`}
                >
                  {metrics.awaitingMyApproval.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setQueueTab('latest')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
                  queueTab === 'latest'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <span>Latest Requests</span>
                <span className="rounded-full bg-slate-200/80 px-1.5 py-0.2 text-[10px] font-bold text-slate-600">
                  {requests.length}
                </span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => navigate(queueTab === 'approvals' ? '/requests/approvals' : '/requests/departments')}
              className="text-xs font-semibold text-slate-600 hover:text-slate-950 transition-colors"
            >
              {queueTab === 'approvals' ? 'Open full queue →' : 'Department queues →'}
            </button>
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-16 text-sm text-slate-400">
              <Loader2 className="mr-2 h-5 w-5 animate-spin text-emerald-600" /> Loading requests...
            </div>
          ) : queueTab === 'approvals' ? (
            metrics.awaitingMyApproval.length === 0 ? (
              <div className="px-6 py-16 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-100">
                  <CheckCircle2 className="h-6 w-6" />
                </div>
                <p className="mt-3.5 text-sm font-bold text-slate-900">All caught up</p>
                <p className="mt-1 text-xs text-slate-500">No operational requests are waiting for your approval right now.</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {metrics.awaitingMyApproval.slice(0, 7).map((req) => (
                  <div
                    key={req.id}
                    onClick={() => navigate(`/requests/${req.id}`)}
                    className="flex cursor-pointer flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-slate-50/80"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-xs font-bold text-slate-900">{req.request_number}</span>
                        <RequestTypeBadge type={req.request_type} />
                        <PriorityBadge priority={req.priority} />
                        {isRequestOverdue(req) && <OverdueBadge />}
                      </div>
                      <p className="mt-1 truncate text-sm font-semibold text-slate-800">{req.title}</p>
                      <p className="mt-0.5 text-[11.5px] text-slate-500">
                        {req.requester?.full_name || 'Requester'} · {req.department}
                        {req.amount > 0 && ` · ${req.currency} ${Number(req.amount).toLocaleString()}`}
                        {` · Step ${req.current_step_order}/${req.total_steps}`}
                      </p>
                    </div>
                    <span className="rounded-xl bg-slate-950 px-3.5 py-1.5 text-xs font-semibold text-white">
                      Review
                    </span>
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 bg-slate-50/60 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Request</th>
                    <th className="px-4 py-3 font-semibold">Dept</th>
                    <th className="px-4 py-3 font-semibold">Value</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold">Sage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {requests.slice(0, 8).map((r) => (
                    <tr
                      key={r.id}
                      onClick={() => navigate(`/requests/${r.id}`)}
                      className="cursor-pointer transition-colors hover:bg-slate-50/80"
                    >
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-bold text-slate-900">{r.request_number}</span>
                          <RequestTypeBadge type={r.request_type} />
                        </div>
                        <p className="mt-0.5 max-w-[260px] truncate font-medium text-slate-700">{r.title}</p>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{r.department}</td>
                      <td className="px-4 py-3 font-mono font-semibold text-slate-900">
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
                  {requests.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-5 py-14 text-center text-slate-400">
                        No operational requests yet. Choose a category in <strong>Start a Request</strong> above.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right: Unified Insights (By Department Chart | Audit Feed) */}
        <div className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-900/[0.06] shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.08)] xl:col-span-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
            <div className="inline-flex rounded-xl bg-slate-100/90 p-1">
              <button
                type="button"
                onClick={() => setInsightTab('departments')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
                  insightTab === 'departments'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                Departments
              </button>
              <button
                type="button"
                onClick={() => setInsightTab('audit')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
                  insightTab === 'audit'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                Audit Feed
              </button>
            </div>
            <button
              type="button"
              onClick={() => navigate(insightTab === 'departments' ? '/requests/reports' : '/requests/reports?tab=audit')}
              className="text-xs font-semibold text-slate-600 hover:text-slate-950 transition-colors"
            >
              Reports →
            </button>
          </div>

          {insightTab === 'departments' ? (
            <div className="p-5">
              {metrics.byDepartment.length === 0 ? (
                <div className="flex h-56 flex-col items-center justify-center text-center px-4">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-400">
                    <ClipboardList className="h-5 w-5" />
                  </div>
                  <p className="mt-3 text-xs font-semibold text-slate-700">No department volume yet</p>
                  <p className="mt-1 text-[11.5px] text-slate-400">Live analytics appear automatically once requests are created.</p>
                </div>
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={metrics.byDepartment.slice(0, 8)} margin={{ top: 8, right: 8, left: -16, bottom: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                      <XAxis dataKey="department" tick={{ fontSize: 11, fill: '#64748b' }} angle={-18} textAnchor="end" interval={0} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} />
                      <Tooltip />
                      <Bar dataKey="open" name="Open / Review" fill="#f59e0b" radius={[6, 6, 0, 0]} />
                      <Bar dataKey="approved" name="Approved / Done" fill="#10b981" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          ) : (
            <div className="max-h-[340px] divide-y divide-slate-100 overflow-y-auto">
              {activity.length === 0 ? (
                <div className="py-14 text-center text-xs text-slate-400">No audit activity logged yet.</div>
              ) : (
                activity.map((log) => (
                  <div
                    key={log.id}
                    onClick={() => navigate(`/requests/${log.request_id}`)}
                    className="cursor-pointer px-5 py-3 transition-colors hover:bg-slate-50"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono font-bold text-emerald-700">{log.request?.request_number || 'Request'}</span>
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
