import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { format } from 'date-fns';
import {
  CheckCircle2,
  Eye,
  Filter,
  Loader2,
  Pencil,
  RotateCcw,
  Search,
  XCircle,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import {
  actOnOperationalRequest,
  fetchDepartments,
  fetchOperationalRequests,
} from '../../lib/requestsService';
import {
  canUserActOnRequest,
  isRequestOverdue,
  REQUEST_TYPE_META,
  type OperationalRequest,
  type RequestDepartment,
  type RequestStatus,
  type RequestType,
} from '../../types/requests';
import RequestsNavShell from '../../components/requests/RequestsNavShell';
import {
  OverdueBadge,
  PriorityBadge,
  RequestStatusBadge,
  RequestTypeBadge,
  SagePaymentBadge,
  SagePostingBadge,
} from '../../components/requests/RequestBadges';
import Modal from '../../components/ui/Modal';

interface RequestsListPageProps {
  mode: 'my-requests' | 'approvals' | 'departments';
}

const STATUS_TABS: Array<{ key: string; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'under_review', label: 'Under Review' },
  { key: 'draft', label: 'Draft' },
  { key: 'returned_for_changes', label: 'Returned' },
  { key: 'approved', label: 'Approved' },
  { key: 'processing', label: 'Processing' },
  { key: 'completed', label: 'Completed' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'overdue', label: 'Overdue' },
];

export default function RequestsListPage({ mode }: RequestsListPageProps) {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [requests, setRequests] = useState<OperationalRequest[]>([]);
  const [departments, setDepartments] = useState<RequestDepartment[]>([]);
  const [loading, setLoading] = useState(true);

  const [statusTab, setStatusTab] = useState<string>(
    searchParams.get('status') || (mode === 'approvals' ? 'under_review' : 'all')
  );
  const [typeFilter, setTypeFilter] = useState<RequestType | 'all'>(
    (searchParams.get('type') as RequestType) || 'all'
  );
  const [deptFilter, setDeptFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [minAmount, setMinAmount] = useState<string>('');
  const [maxAmount, setMaxAmount] = useState<string>('');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [search, setSearch] = useState<string>('');

  // Quick action modal for My Approvals
  const [actionTarget, setActionTarget] = useState<{
    req: OperationalRequest;
    action: 'approve' | 'reject' | 'return_for_changes';
  } | null>(null);
  const [actionComment, setActionComment] = useState('');
  const [acting, setActing] = useState(false);

  const loadData = useCallback(async () => {
    if (!user?.id) return;
    setLoading(true);
    try {
      const [reqs, depts] = await Promise.all([
        fetchOperationalRequests({
          onlyMine: mode === 'my-requests',
          requesterId: user.id,
          limit: 300,
        }),
        fetchDepartments(),
      ]);
      setRequests(reqs);
      setDepartments(depts);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load requests.');
    } finally {
      setLoading(false);
    }
  }, [mode, user?.id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const baseList = useMemo(() => {
    if (mode === 'approvals') {
      return requests.filter(
        (r) => canUserActOnRequest(r, user?.id, profile?.role, profile?.department).canAct
      );
    }
    return requests;
  }, [requests, mode, user?.id, profile?.role, profile?.department]);

  const filtered = useMemo(() => {
    return baseList.filter((r) => {
      if (statusTab === 'overdue') {
        if (!isRequestOverdue(r)) return false;
      } else if (statusTab !== 'all' && r.status !== (statusTab as RequestStatus)) {
        return false;
      }
      if (typeFilter !== 'all' && r.request_type !== typeFilter) return false;
      if (deptFilter !== 'all' && r.department !== deptFilter) return false;
      if (priorityFilter !== 'all' && r.priority !== priorityFilter) return false;
      if (minAmount && Number(r.amount_usd || 0) < Number(minAmount)) return false;
      if (maxAmount && Number(r.amount_usd || 0) > Number(maxAmount)) return false;
      if (fromDate && r.created_at.slice(0, 10) < fromDate) return false;
      if (toDate && r.created_at.slice(0, 10) > toDate) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = [
          r.request_number,
          r.title,
          r.department,
          r.cost_centre,
          r.supplier?.name,
          r.supplier_name,
          r.requester?.full_name,
          r.sage_document_id,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [baseList, statusTab, typeFilter, deptFilter, priorityFilter, minAmount, maxAmount, fromDate, toDate, search]);

  async function handleQuickAction() {
    if (!actionTarget) return;
    if (
      (actionTarget.action === 'reject' || actionTarget.action === 'return_for_changes') &&
      actionComment.trim().length < 3
    ) {
      toast.error('Please enter a clear reason before proceeding.');
      return;
    }
    setActing(true);
    try {
      await actOnOperationalRequest(actionTarget.req.id, actionTarget.action, actionComment);
      toast.success(
        actionTarget.action === 'approve'
          ? `Approved ${actionTarget.req.request_number}`
          : actionTarget.action === 'reject'
          ? `Rejected ${actionTarget.req.request_number}`
          : `Returned ${actionTarget.req.request_number} for changes`
      );
      setActionTarget(null);
      setActionComment('');
      loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Action failed.');
    } finally {
      setActing(false);
    }
  }

  const pageMeta =
    mode === 'my-requests'
      ? {
          title: 'My Requests',
          subtitle: 'Track every draft, submitted, returned, approved, and completed request you initiated.',
        }
      : mode === 'approvals'
      ? {
          title: 'My Approvals Queue',
          subtitle: 'Operational requests currently awaiting your review and decision, enforcing authority limits and self-approval controls.',
        }
      : {
          title: 'Department Queues',
          subtitle: 'Department-scoped operational request ledger with cross-functional visibility for Finance, HR, Maintenance, Logistics and Management.',
        };

  return (
    <RequestsNavShell title={pageMeta.title} subtitle={pageMeta.subtitle} onRefresh={loadData} refreshing={loading}>
      {/* Status Tabs */}
      {mode !== 'approvals' && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-thin">
          {STATUS_TABS.map((t) => {
            const count =
              t.key === 'all'
                ? baseList.length
                : t.key === 'overdue'
                ? baseList.filter(isRequestOverdue).length
                : baseList.filter((r) => r.status === t.key).length;
            const active = statusTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setStatusTab(t.key)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  active
                    ? 'border-[#0c1f2e] bg-[#0c1f2e] text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-teal-400 hover:text-teal-700'
                }`}
              >
                <span>{t.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                    active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Search & Filter Panel */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-6">
          <div className="relative lg:col-span-2">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search REQ #, title, supplier, requester, Sage ref..."
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
            />
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as any)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-teal-500 focus:outline-none"
          >
            <option value="all">All Request Types</option>
            {(Object.keys(REQUEST_TYPE_META) as RequestType[]).map((t) => (
              <option key={t} value={t}>
                {REQUEST_TYPE_META[t].label}
              </option>
            ))}
          </select>

          <select
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-teal-500 focus:outline-none"
          >
            <option value="all">All Departments</option>
            {departments.map((d) => (
              <option key={d.id} value={d.name}>
                {d.name}
              </option>
            ))}
          </select>

          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-teal-500 focus:outline-none"
          >
            <option value="all">All Priorities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>

          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min="0"
              placeholder="Min $"
              value={minAmount}
              onChange={(e) => setMinAmount(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs focus:border-teal-500 focus:outline-none"
            />
            <input
              type="number"
              min="0"
              placeholder="Max $"
              value={maxAmount}
              onChange={(e) => setMaxAmount(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs focus:border-teal-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <Filter className="h-3.5 w-3.5 text-slate-400" />
            <span>Date range:</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="rounded border border-slate-300 px-2 py-1 text-xs"
            />
            <span>to</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="rounded border border-slate-300 px-2 py-1 text-xs"
            />
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className="font-semibold text-slate-600">{filtered.length} matching request(s)</span>
            {(search || typeFilter !== 'all' || deptFilter !== 'all' || priorityFilter !== 'all' || minAmount || maxAmount || fromDate || toDate) && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setTypeFilter('all');
                  setDeptFilter('all');
                  setPriorityFilter('all');
                  setMinAmount('');
                  setMaxAmount('');
                  setFromDate('');
                  setToDate('');
                }}
                className="font-semibold text-teal-700 hover:underline"
              >
                Clear filters
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Results Table (Desktop) + Responsive Cards (Mobile) */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-slate-400">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading requests...
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-16 text-center text-slate-400">
            <p className="text-sm font-semibold text-slate-600">No requests match your current view</p>
            <p className="mt-1 text-xs">Adjust filters above or create a new operational request.</p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Request / Subject</th>
                    <th className="px-4 py-3 font-semibold">Requester & Dept</th>
                    <th className="px-4 py-3 font-semibold">Value / Qty</th>
                    <th className="px-4 py-3 font-semibold">Workflow Status</th>
                    <th className="px-4 py-3 font-semibold">Sage / Payment</th>
                    <th className="px-4 py-3 font-semibold">SLA / Created</th>
                    <th className="px-4 py-3 text-right font-semibold">Next Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((req) => {
                    const authCheck = canUserActOnRequest(req, user?.id, profile?.role, profile?.department);
                    const canEdit =
                      req.requester_id === user?.id &&
                      (req.status === 'draft' || req.status === 'returned_for_changes');
                    return (
                      <tr key={req.id} className="transition-colors hover:bg-slate-50/80">
                        <td className="px-4 py-3.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => navigate(`/requests/${req.id}`)}
                              className="font-mono font-bold text-[#0c1f2e] hover:text-teal-700 hover:underline"
                            >
                              {req.request_number}
                            </button>
                            <RequestTypeBadge type={req.request_type} />
                            <PriorityBadge priority={req.priority} />
                            {isRequestOverdue(req) && <OverdueBadge />}
                          </div>
                          <p className="mt-1 max-w-[300px] truncate text-sm font-semibold text-slate-800">{req.title}</p>
                          {(req.supplier?.name || req.supplier_name || req.machine?.name) && (
                            <p className="mt-0.5 text-[11px] text-slate-500">
                              {req.supplier?.name || req.supplier_name || req.machine?.name}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3.5">
                          <p className="font-semibold text-slate-800">{req.requester?.full_name || 'User'}</p>
                          <p className="text-[11px] text-slate-500">
                            {req.department}
                            {req.cost_centre ? ` · ${req.cost_centre}` : ''}
                          </p>
                        </td>
                        <td className="px-4 py-3.5 font-mono">
                          {req.amount > 0 ? (
                            <div>
                              <p className="font-bold text-slate-900">
                                {req.currency} {Number(req.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              </p>
                              {req.currency !== 'USD' && (
                                <p className="text-[10px] text-slate-400">≈ USD {Number(req.amount_usd).toLocaleString()}</p>
                              )}
                            </div>
                          ) : req.quantity ? (
                            <span className="font-bold text-slate-800">
                              {req.quantity} {req.unit || ''}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5">
                          <RequestStatusBadge status={req.status} />
                          {req.status === 'under_review' && req.current_approver_role && (
                            <p className="mt-1 text-[11px] text-slate-500">
                              Step {req.current_step_order}/{req.total_steps} · {req.current_approver_role.replace(/_/g, ' ')}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex flex-col items-start gap-1">
                            <SagePostingBadge status={req.sage_posting_status} />
                            {req.sage_payment_status !== 'not_applicable' && (
                              <SagePaymentBadge status={req.sage_payment_status} />
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-slate-500">
                          <p>{format(new Date(req.created_at), 'dd MMM yyyy')}</p>
                          {req.due_at && ['submitted', 'under_review'].includes(req.status) && (
                            <p className={`text-[11px] ${isRequestOverdue(req) ? 'font-bold text-rose-600' : 'text-slate-400'}`}>
                              Due {format(new Date(req.due_at), 'dd MMM HH:mm')}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {authCheck.canAct && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActionTarget({ req, action: 'approve' });
                                    setActionComment('');
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActionTarget({ req, action: 'return_for_changes' });
                                    setActionComment('');
                                  }}
                                  className="rounded-md border border-orange-300 bg-orange-50 p-1.5 text-orange-700 hover:bg-orange-100"
                                  title="Return for changes"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActionTarget({ req, action: 'reject' });
                                    setActionComment('');
                                  }}
                                  className="rounded-md border border-rose-300 bg-rose-50 p-1.5 text-rose-700 hover:bg-rose-100"
                                  title="Reject"
                                >
                                  <XCircle className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => navigate(`/requests/${req.id}/edit`)}
                                className="inline-flex items-center gap-1 rounded-md border border-teal-300 bg-teal-50 px-2.5 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-100"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                                {req.status === 'returned_for_changes' ? 'Fix & Resubmit' : 'Edit Draft'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => navigate(`/requests/${req.id}`)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:border-teal-500 hover:text-teal-700"
                            >
                              <Eye className="h-3.5 w-3.5" /> View
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card Layout */}
            <div className="divide-y divide-slate-200 lg:hidden">
              {filtered.map((req) => {
                const authCheck = canUserActOnRequest(req, user?.id, profile?.role, profile?.department);
                const canEdit =
                  req.requester_id === user?.id &&
                  (req.status === 'draft' || req.status === 'returned_for_changes');
                return (
                  <div key={req.id} className="space-y-3 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-xs font-bold text-[#0c1f2e]">{req.request_number}</span>
                        <RequestTypeBadge type={req.request_type} />
                        <PriorityBadge priority={req.priority} />
                        {isRequestOverdue(req) && <OverdueBadge />}
                      </div>
                      <RequestStatusBadge status={req.status} />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-900">{req.title}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {req.requester?.full_name || 'User'} · {req.department}
                        {req.amount > 0 && ` · ${req.currency} ${Number(req.amount).toLocaleString()}`}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => navigate(`/requests/${req.id}`)}
                        className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                      >
                        Open Details
                      </button>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => navigate(`/requests/${req.id}/edit`)}
                          className="flex-1 rounded-lg bg-teal-600 px-3 py-2 text-xs font-semibold text-white"
                        >
                          {req.status === 'returned_for_changes' ? 'Fix & Resubmit' : 'Continue Draft'}
                        </button>
                      )}
                      {authCheck.canAct && (
                        <button
                          type="button"
                          onClick={() => {
                            setActionTarget({ req, action: 'approve' });
                            setActionComment('');
                          }}
                          className="flex-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white"
                        >
                          Approve
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Quick Approval Decision Modal */}
      {actionTarget && (
        <Modal
          open={Boolean(actionTarget)}
          onClose={() => !acting && setActionTarget(null)}
          title={
            actionTarget.action === 'approve'
              ? `Approve ${actionTarget.req.request_number}`
              : actionTarget.action === 'reject'
              ? `Reject ${actionTarget.req.request_number}`
              : `Return ${actionTarget.req.request_number} for Changes`
          }
          size="md"
        >
          <div className="space-y-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <p className="font-bold text-slate-900">{actionTarget.req.title}</p>
              <p className="mt-1 text-slate-600">
                Requester: {actionTarget.req.requester?.full_name} · {actionTarget.req.department}
                {actionTarget.req.amount > 0 && ` · ${actionTarget.req.currency} ${Number(actionTarget.req.amount).toLocaleString()}`}
              </p>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">
                {actionTarget.action === 'approve'
                  ? 'Approval Comments (Optional)'
                  : actionTarget.action === 'reject'
                  ? 'Mandatory Rejection Reason *'
                  : 'Required Changes / Guidance *'}
              </label>
              <textarea
                rows={3}
                value={actionComment}
                onChange={(e) => setActionComment(e.target.value)}
                placeholder={
                  actionTarget.action === 'approve'
                    ? 'Add any note for the audit trail...'
                    : 'Explain clearly why this request is rejected or what needs to be updated...'
                }
                className="w-full rounded-lg border border-slate-300 p-2.5 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={acting}
                onClick={() => setActionTarget(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={acting}
                onClick={handleQuickAction}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold text-white disabled:opacity-60 ${
                  actionTarget.action === 'approve'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : actionTarget.action === 'reject'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-orange-600 hover:bg-orange-700'
                }`}
              >
                {acting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {actionTarget.action === 'approve'
                  ? 'Confirm Approval'
                  : actionTarget.action === 'reject'
                  ? 'Confirm Rejection'
                  : 'Return to Requester'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </RequestsNavShell>
  );
}
