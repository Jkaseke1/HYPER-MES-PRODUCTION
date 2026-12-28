import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { format } from 'date-fns';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  CreditCard,
  Fuel,
  Loader2,
  MessageSquare,
  Pencil,
  Printer,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShoppingCart,
  Wrench,
  XCircle,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import {
  actOnOperationalRequest,
  addRequestComment,
  createWorkOrderFromRequest,
  fetchPlantControlLookups,
  fetchRequestDetail,
  recordFuelIssue,
  submitOperationalRequest,
  updateRequestSageStatus,
} from '../../lib/requestsService';
import {
  canUserActOnRequest,
  FUEL_VEHICLE_CATEGORIES,
  isRequestOverdue,
  REQUEST_TYPE_META,
  type FuelIssueRecord,
  type FuelVehicleCategory,
  type OperationalRequest,
  type RequestActionType,
  type RequestApprovalStep,
  type RequestAttachment,
  type RequestAuditLog,
  type RequestComment,
  type SagePaymentStatus,
  type SagePostingStatus,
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
import RequestAttachmentsPanel from '../../components/requests/RequestAttachmentsPanel';
import RequestAuditTimeline from '../../components/requests/RequestAuditTimeline';
import Modal from '../../components/ui/Modal';

export default function RequestDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user, profile } = useAuth();

  const [loading, setLoading] = useState(true);
  const [req, setReq] = useState<OperationalRequest | null>(null);
  const [steps, setSteps] = useState<RequestApprovalStep[]>([]);
  const [comments, setComments] = useState<RequestComment[]>([]);
  const [attachments, setAttachments] = useState<RequestAttachment[]>([]);
  const [auditLogs, setAuditLogs] = useState<RequestAuditLog[]>([]);
  const [fuelIssues, setFuelIssues] = useState<FuelIssueRecord[]>([]);
  const [childRequests, setChildRequests] = useState<OperationalRequest[]>([]);
  const [allProfiles, setAllProfiles] = useState<Array<{ id: string; full_name: string; role: string; department: string | null }>>([]);

  // Comment state
  const [commentBody, setCommentBody] = useState('');
  const [isInternalComment, setIsInternalComment] = useState(false);
  const [postingComment, setPostingComment] = useState(false);

  // Action modal state
  const [actionModal, setActionModal] = useState<RequestActionType | null>(null);
  const [actionComment, setActionComment] = useState('');
  const [reassignTo, setReassignTo] = useState('');
  const [acting, setActing] = useState(false);

  // Sage update modal
  const [sageModal, setSageModal] = useState(false);
  const [sageDocId, setSageDocId] = useState('');
  const [sageTxType, setSageTxType] = useState('SUPPLIER_PAYMENT');
  const [sagePostStatus, setSagePostStatus] = useState<SagePostingStatus>('pending_review');
  const [sagePayStatus, setSagePayStatus] = useState<SagePaymentStatus>('unpaid');
  const [sageErrMsg, setSageErrMsg] = useState('');
  const [savingSage, setSavingSage] = useState(false);

  // Fuel Issue modal
  const [fuelModal, setFuelModal] = useState(false);
  const [issuedLitres, setIssuedLitres] = useState('');
  const [fuelUnitPrice, setFuelUnitPrice] = useState('1.55');
  const [fuelCurOdo, setFuelCurOdo] = useState('');
  const [fuelPrevOdo, setFuelPrevOdo] = useState('');
  const [fuelVoucher, setFuelVoucher] = useState('');
  const [fuelStation, setFuelStation] = useState('Plant Diesel Tank #1');
  const [fuelNotes, setFuelNotes] = useState('');
  const [savingFuel, setSavingFuel] = useState(false);

  const [creatingWO, setCreatingWO] = useState(false);

  const loadDetail = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const [detail, lookups] = await Promise.all([fetchRequestDetail(id), fetchPlantControlLookups()]);
      setReq(detail.request);
      setSteps(detail.steps);
      setComments(detail.comments);
      setAttachments(detail.attachments);
      setAuditLogs(detail.auditLogs);
      setFuelIssues(detail.fuelIssues);
      setChildRequests(detail.childRequests);
      setAllProfiles(lookups.profiles);

      // Sync Sage modal defaults
      setSageDocId(detail.request.sage_document_id || '');
      setSageTxType(detail.request.sage_transaction_type || 'SUPPLIER_PAYMENT');
      setSagePostStatus(detail.request.sage_posting_status);
      setSagePayStatus(detail.request.sage_payment_status);
      setSageErrMsg(detail.request.sage_error_message || '');

      // Sync Fuel modal defaults
      const d = detail.request.details || {};
      setIssuedLitres(String(d.quantity_litres ?? detail.request.quantity ?? ''));
      setFuelCurOdo(String(d.odometer_reading ?? ''));
      setFuelPrevOdo(String(d.previous_odometer ?? ''));
    } catch (err: any) {
      toast.error(err?.message || 'Unable to load request details.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  async function handleActionSubmit() {
    if (!req || !actionModal) return;
    if ((actionModal === 'reject' || actionModal === 'return_for_changes') && actionComment.trim().length < 3) {
      toast.error('Please enter a mandatory reason before submitting.');
      return;
    }
    if (actionModal === 'reassign' && !reassignTo) {
      toast.error('Select a target approver to reassign this step.');
      return;
    }
    setActing(true);
    try {
      await actOnOperationalRequest(req.id, actionModal, actionComment, reassignTo || null);
      toast.success(`Updated ${req.request_number} (${actionModal.replace(/_/g, ' ')})`);
      setActionModal(null);
      setActionComment('');
      setReassignTo('');
      await loadDetail();
    } catch (err: any) {
      toast.error(err?.message || 'Action could not be completed.', { duration: 7000 });
    } finally {
      setActing(false);
    }
  }

  async function handleDirectSubmitDraft() {
    if (!req) return;
    setActing(true);
    try {
      await submitOperationalRequest(req.id);
      toast.success(`Submitted ${req.request_number} for approval!`);
      await loadDetail();
    } catch (err: any) {
      toast.error(err?.message || 'Submission failed.', { duration: 7000 });
    } finally {
      setActing(false);
    }
  }

  async function handlePostComment(e: React.FormEvent) {
    e.preventDefault();
    if (!req || !user?.id || !commentBody.trim()) return;
    setPostingComment(true);
    try {
      await addRequestComment(req.id, user.id, commentBody, isInternalComment);
      setCommentBody('');
      toast.success('Comment posted');
      await loadDetail();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to post comment');
    } finally {
      setPostingComment(false);
    }
  }

  async function handleSaveSage() {
    if (!req) return;
    setSavingSage(true);
    try {
      await updateRequestSageStatus({
        requestId: req.id,
        sageDocumentId: sageDocId || null,
        sageTransactionType: sageTxType || null,
        sagePostingStatus: sagePostStatus,
        sagePaymentStatus: sagePayStatus,
        sageErrorMessage: sageErrMsg || null,
      });
      toast.success('Sage reconciliation status updated');
      setSageModal(false);
      await loadDetail();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update Sage status');
    } finally {
      setSavingSage(false);
    }
  }

  async function handleCreateWorkOrder() {
    if (!req) return;
    setCreatingWO(true);
    try {
      const res = await createWorkOrderFromRequest(req.id);
      toast.success(
        res.already_exists
          ? 'Work Order is already linked.'
          : `Created Maintenance Work Order ${res.wo_number}`
      );
      await loadDetail();
    } catch (err: any) {
      toast.error(err?.message || 'Could not create Maintenance Work Order.');
    } finally {
      setCreatingWO(false);
    }
  }

  async function handleRecordFuelIssue() {
    if (!req || Number(issuedLitres) <= 0) {
      toast.error('Enter actual issued litres greater than zero.');
      return;
    }
    setSavingFuel(true);
    try {
      await recordFuelIssue({
        requestId: req.id,
        issuedLitres: Number(issuedLitres),
        unitPrice: Number(fuelUnitPrice || 0),
        currentOdometer: fuelCurOdo ? Number(fuelCurOdo) : null,
        previousOdometer: fuelPrevOdo ? Number(fuelPrevOdo) : null,
        voucherNumber: fuelVoucher || null,
        pumpStation: fuelStation || null,
        notes: fuelNotes || null,
      });
      toast.success('Fuel issue and variance logged.');
      setFuelModal(false);
      await loadDetail();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to log fuel issue.');
    } finally {
      setSavingFuel(false);
    }
  }

  if (loading || !req) {
    return (
      <RequestsNavShell title="Request Details" subtitle="Loading request dossier...">
        <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-20 text-slate-400">
          <Loader2 className="mr-2 h-6 w-6 animate-spin text-teal-600" /> Loading request record...
        </div>
      </RequestsNavShell>
    );
  }

  const authCheck = canUserActOnRequest(req, user?.id, profile?.role, profile?.department);
  const canEdit = req.requester_id === user?.id && ['draft', 'returned_for_changes'].includes(req.status);
  const canManageSage = ['admin', 'md', 'finance', 'accountant'].includes(profile?.role || '');
  const canFulfil = ['admin', 'md', 'finance', 'accountant', 'hr', 'maintenance', 'logistics', 'procurement', 'department_manager', 'production_manager', 'warehouse_manager'].includes(profile?.role || '');
  const canCreateWO = req.request_type === 'maintenance' && !req.linked_work_order_id && ['approved', 'processing', 'partially_completed'].includes(req.status) && ['admin', 'md', 'maintenance', 'maintenance_tech', 'production_manager', 'supervisor'].includes(profile?.role || '');
  const canIssueFuel = req.request_type === 'fuel' && ['approved', 'processing', 'partially_completed'].includes(req.status) && ['admin', 'md', 'logistics', 'warehouse_manager', 'supervisor', 'department_manager', 'finance'].includes(profile?.role || '');
  const d = req.details || {};

  return (
    <RequestsNavShell
      title={`${req.request_number} · ${req.title}`}
      subtitle={`${REQUEST_TYPE_META[req.request_type].label} · ${req.department}${req.cost_centre ? ` (${req.cost_centre})` : ''}`}
      onRefresh={loadDetail}
      refreshing={loading}
      actions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-white hover:bg-white/20"
          >
            <Printer className="h-3.5 w-3.5" /> Print Summary
          </button>
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-white hover:bg-white/20"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back
          </button>
        </div>
      }
    >
      {/* Printable Header (visible only when printing) */}
      <div className="hidden border-b-2 border-[#0c1f2e] pb-4 print:block">
        <p className="text-xs font-bold uppercase tracking-widest text-teal-700">Hyperfeeds PlantControl — Request Summary</p>
        <h1 className="mt-1 text-2xl font-bold text-[#0c1f2e]">{req.request_number} — {req.title}</h1>
        <p className="mt-1 text-xs text-slate-600">
          Printed {format(new Date(), 'dd MMM yyyy HH:mm')} · Status: {req.status.toUpperCase()} · Department: {req.department}
        </p>
      </div>

      {/* End-to-End Automated Workflow Lifecycle Tracker */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
        {(() => {
          const stages = [
            {
              label: '1. Submitted',
              done: !['draft'].includes(req.status),
              active: req.status === 'draft' || req.status === 'returned_for_changes',
              owner: req.requester?.full_name || 'Requester',
            },
            {
              label: `2. Approval (${Math.min(req.current_step_order || 0, req.total_steps || 1)}/${req.total_steps || 1})`,
              done: ['approved', 'processing', 'partially_completed', 'completed'].includes(req.status),
              active: ['submitted', 'under_review'].includes(req.status),
              owner: req.current_approver_role
                ? `With ${req.current_approver_role.replace(/_/g, ' ')}`
                : req.status === 'rejected'
                ? 'Rejected'
                : 'Routed',
            },
            {
              label: '3. Approved',
              done: ['approved', 'processing', 'partially_completed', 'completed'].includes(req.status),
              active: req.status === 'approved',
              owner: req.approved_at ? format(new Date(req.approved_at), 'dd MMM HH:mm') : 'Pending sign-off',
            },
            {
              label:
                req.request_type === 'fuel'
                  ? '4. Fuel Dispensing'
                  : req.request_type === 'maintenance'
                  ? '4. Work Order Execution'
                  : req.request_type === 'leave'
                  ? '4. HR Register Updated'
                  : '4. Sage Review & Settlement',
              done: req.status === 'completed',
              active: ['approved', 'processing', 'partially_completed'].includes(req.status),
              owner:
                req.request_type === 'fuel'
                  ? 'Logistics / Fuel Issuer'
                  : req.request_type === 'maintenance'
                  ? 'Maintenance Team'
                  : req.request_type === 'leave'
                  ? 'HR Department'
                  : 'Finance Team',
            },
            {
              label: '5. Closed / Done',
              done: req.status === 'completed' || (req.request_type === 'leave' && req.status === 'approved'),
              active: req.status === 'completed',
              owner: req.completed_at ? format(new Date(req.completed_at), 'dd MMM HH:mm') : 'Tracking until closed',
            },
          ];
          return (
            <div>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold uppercase tracking-wide text-[#0c1f2e]">
                  Automated End-to-End Process Tracker
                </p>
                <p className="text-xs font-semibold text-teal-700">
                  {req.status === 'under_review' && req.current_approver_role
                    ? `Currently awaiting: ${req.current_approver_role.replace(/_/g, ' ')} (auto-notified)`
                    : req.status === 'approved'
                    ? `Approved — automatically handed off for ${
                        req.request_type === 'fuel'
                          ? 'Logistics fuel dispensing'
                          : req.request_type === 'maintenance'
                          ? 'Maintenance Work Order execution'
                          : req.request_type === 'leave'
                          ? 'HR leave register (balance deducted)'
                          : 'Finance Sage review & payment'
                      }`
                    : req.status === 'completed'
                    ? 'Process completed & archived in immutable audit trail'
                    : `Current state: ${req.status.replace(/_/g, ' ')}`}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {stages.map((st) => (
                  <div
                    key={st.label}
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      st.done
                        ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                        : st.active
                        ? 'border-teal-400 bg-teal-50/70 text-[#0c1f2e] ring-1 ring-teal-200'
                        : 'border-slate-200 bg-slate-50/60 text-slate-500'
                    }`}
                  >
                    <p className="font-bold">{st.label}</p>
                    <p className="mt-0.5 truncate text-[11px] capitalize opacity-80">{st.owner}</p>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}
      </section>

      {/* Status & Approval Action Bar */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <RequestTypeBadge type={req.request_type} />
            <RequestStatusBadge status={req.status} />
            <PriorityBadge priority={req.priority} />
            {isRequestOverdue(req) && <OverdueBadge />}
            {req.sage_posting_status !== 'not_applicable' && <SagePostingBadge status={req.sage_posting_status} />}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => navigate(`/requests/${req.id}/edit`)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Pencil className="h-3.5 w-3.5" /> Edit Request
                </button>
                <button
                  type="button"
                  disabled={acting}
                  onClick={handleDirectSubmitDraft}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-teal-700 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" /> Submit for Approval
                </button>
              </>
            )}

            {authCheck.canAct && (
              <>
                <button
                  type="button"
                  onClick={() => { setActionModal('approve'); setActionComment(''); }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                </button>
                <button
                  type="button"
                  onClick={() => { setActionModal('return_for_changes'); setActionComment(''); }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-orange-300 bg-orange-50 px-3 py-2 text-xs font-bold text-orange-800 hover:bg-orange-100"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Return for Changes
                </button>
                <button
                  type="button"
                  onClick={() => { setActionModal('reject'); setActionComment(''); }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100"
                >
                  <XCircle className="h-3.5 w-3.5" /> Reject
                </button>
                <button
                  type="button"
                  onClick={() => { setActionModal('reassign'); setActionComment(''); }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" /> Reassign
                </button>
              </>
            )}

            {['submitted', 'under_review'].includes(req.status) && (
              <button
                type="button"
                onClick={() => { setActionModal('escalate'); setActionComment(''); }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100"
              >
                <AlertTriangle className="h-3.5 w-3.5" /> Escalate
              </button>
            )}

            {canFulfil && ['approved', 'processing', 'partially_completed'].includes(req.status) && (
              <>
                {req.status === 'approved' && (
                  <button
                    type="button"
                    onClick={() => { setActionModal('mark_processing'); setActionComment(''); }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0c1f2e] px-3 py-2 text-xs font-semibold text-white hover:bg-[#173952]"
                  >
                    Start Processing
                  </button>
                )}
                {req.status !== 'partially_completed' && (
                  <button
                    type="button"
                    onClick={() => { setActionModal('mark_partially_completed'); setActionComment(''); }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-300 bg-cyan-50 px-3 py-2 text-xs font-semibold text-cyan-800 hover:bg-cyan-100"
                  >
                    Mark Partial
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { setActionModal('mark_completed'); setActionComment(''); }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3 py-2 text-xs font-bold text-white hover:bg-teal-700"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" /> Mark Completed
                </button>
              </>
            )}

            {(req.requester_id === user?.id || ['admin', 'md'].includes(profile?.role || '')) &&
              !['completed', 'cancelled', 'rejected'].includes(req.status) && (
                <button
                  type="button"
                  onClick={() => { setActionModal('cancel'); setActionComment(''); }}
                  className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-100"
                >
                  Cancel
                </button>
              )}
          </div>
        </div>

        {authCheck.isSelfBlocked && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600" />
            <span>{authCheck.reason}</span>
          </div>
        )}

        {req.rejection_reason && req.status === 'rejected' && (
          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900">
            <strong>Rejection Reason:</strong> {req.rejection_reason}
          </div>
        )}
        {req.return_reason && req.status === 'returned_for_changes' && (
          <div className="mt-3 rounded-lg border border-orange-200 bg-orange-50 px-3.5 py-2.5 text-xs text-orange-900">
            <strong>Returned for Changes:</strong> {req.return_reason}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left Main Content */}
        <div className="space-y-5 xl:col-span-8">
          {/* Approval Workflow Stepper */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">Approval Workflow Chain</h2>
              {req.matched_rule && (
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
                  Rule: {req.matched_rule.name}
                </span>
              )}
            </div>

            {steps.length === 0 ? (
              <p className="text-xs text-slate-500">
                Approval steps will be generated automatically when this draft is submitted.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {steps.map((step) => {
                  const tone =
                    step.status === 'approved'
                      ? 'border-emerald-300 bg-emerald-50/70'
                      : step.status === 'pending'
                      ? 'border-amber-400 bg-amber-50/80 ring-1 ring-amber-200'
                      : step.status === 'rejected'
                      ? 'border-rose-300 bg-rose-50/70'
                      : step.status === 'returned'
                      ? 'border-orange-300 bg-orange-50/70'
                      : 'border-slate-200 bg-slate-50/60';
                  return (
                    <div key={step.id} className={`rounded-xl border p-3.5 ${tone}`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold uppercase text-slate-500">Step {step.step_order}</span>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold uppercase text-slate-700 border border-slate-200">
                          {step.status}
                        </span>
                      </div>
                      <p className="mt-1 text-sm font-bold text-slate-900">{step.step_name}</p>
                      <p className="mt-0.5 text-xs text-slate-600">
                        {step.assigned_profile
                          ? `Assigned: ${step.assigned_profile.full_name}`
                          : `Role: ${step.approver_role.replace(/_/g, ' ')}`}
                      </p>
                      {step.acted_profile && step.acted_at && (
                        <p className="mt-2 text-[11px] font-semibold text-slate-700">
                          {step.acted_profile.full_name} · {format(new Date(step.acted_at), 'dd MMM HH:mm')}
                        </p>
                      )}
                      {step.decision_comment && (
                        <p className="mt-1 rounded bg-white/80 px-2 py-1 text-[11px] text-slate-700">
                          "{step.decision_comment}"
                        </p>
                      )}
                      {step.status === 'pending' && step.sla_due_at && (
                        <p className="mt-2 flex items-center gap-1 text-[11px] text-amber-800">
                          <Clock className="h-3 w-3" /> SLA due {format(new Date(step.sla_due_at), 'dd MMM HH:mm')}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Operational & Type-Specific Dossier */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
            <h2 className="mb-4 text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">
              Request Specifications
            </h2>

            <dl className="grid grid-cols-1 gap-x-6 gap-y-4 text-xs sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <dt className="text-slate-400">Requester</dt>
                <dd className="mt-0.5 font-semibold text-slate-900">{req.requester?.full_name || '—'}</dd>
              </div>
              <div>
                <dt className="text-slate-400">Department / Cost Centre</dt>
                <dd className="mt-0.5 font-semibold text-slate-900">
                  {req.department} {req.cost_centre ? `· ${req.cost_centre}` : ''}
                </dd>
              </div>
              <div>
                <dt className="text-slate-400">Plant Area / Branch</dt>
                <dd className="mt-0.5 font-semibold text-slate-900">
                  {req.plant_area || req.branch?.name || 'General Plant'}
                </dd>
              </div>
              {req.amount > 0 && (
                <div>
                  <dt className="text-slate-400">Amount</dt>
                  <dd className="mt-0.5 font-mono text-sm font-bold text-[#0c1f2e]">
                    {req.currency} {Number(req.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    {req.currency !== 'USD' && (
                      <span className="ml-1 text-[11px] font-normal text-slate-500">
                        (≈ USD {Number(req.amount_usd).toLocaleString()})
                      </span>
                    )}
                  </dd>
                </div>
              )}
              {req.gl_account && (
                <div>
                  <dt className="text-slate-400">GL Account</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-slate-900">{req.gl_account}</dd>
                </div>
              )}
              {(req.supplier?.name || req.supplier_name) && (
                <div>
                  <dt className="text-slate-400">Supplier / Payee</dt>
                  <dd className="mt-0.5 font-semibold text-slate-900">
                    {req.supplier?.name || req.supplier_name}
                    {req.supplier?.sage_code && (
                      <span className="ml-1 font-mono text-[11px] text-teal-700">[{req.supplier.sage_code}]</span>
                    )}
                  </dd>
                </div>
              )}
              {req.required_by_date && (
                <div>
                  <dt className="text-slate-400">Required By</dt>
                  <dd className="mt-0.5 font-semibold text-slate-900">
                    {format(new Date(req.required_by_date), 'dd MMM yyyy')}
                  </dd>
                </div>
              )}

              {/* Leave specifics */}
              {req.request_type === 'leave' && (
                <>
                  <div>
                    <dt className="text-slate-400">Employee</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">{req.employee?.full_name || req.employee_name || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Leave Type & Duration</dt>
                    <dd className="mt-0.5 font-semibold capitalize text-slate-900">
                      {(d.leave_type || 'annual').replace(/_/g, ' ')} · {d.days ?? req.quantity} day(s)
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Leave Dates</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">
                      {req.start_date} → {req.end_date}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Handover Person</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">
                      {req.handover_person?.full_name || d.handover_person_name || 'Not specified'}
                    </dd>
                  </div>
                </>
              )}

              {/* Payment specifics */}
              {req.request_type === 'payment' && (
                <>
                  <div>
                    <dt className="text-slate-400">Invoice / Quote Ref</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-slate-900">
                      {d.invoice_number || '—'} {d.quote_number ? `/ ${d.quote_number}` : ''}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Payment Method</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">{d.payment_method || 'Bank Transfer'}</dd>
                  </div>
                </>
              )}

              {/* Fuel specifics */}
              {req.request_type === 'fuel' && (
                <>
                  <div>
                    <dt className="text-slate-400">Vehicle / Benefit Category</dt>
                    <dd className="mt-1">
                      {(() => {
                        const cat = (d.vehicle_category as FuelVehicleCategory) || 'company_truck';
                        const meta = FUEL_VEHICLE_CATEGORIES[cat] || FUEL_VEHICLE_CATEGORIES.company_truck;
                        return (
                          <span className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-bold ${meta.badge}`}>
                            {meta.label}
                          </span>
                        );
                      })()}
                    </dd>
                  </div>
                  {d.benefit_period && (
                    <div>
                      <dt className="text-slate-400">Fuel Benefit Month</dt>
                      <dd className="mt-0.5 font-mono font-semibold text-teal-800">{d.benefit_period}</dd>
                    </div>
                  )}
                  <div>
                    <dt className="text-slate-400">Vehicle / Equipment</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">{d.vehicle_or_equipment || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Driver / Operator</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">{d.driver_or_operator || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Fuel & Quantity</dt>
                    <dd className="mt-0.5 font-mono font-bold text-orange-700">
                      {(d.fuel_type || 'diesel').toUpperCase()} · {d.quantity_litres ?? req.quantity} L
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Odometer / Engine Hours</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-slate-900">
                      {d.previous_odometer ? `${d.previous_odometer} → ` : ''}{d.odometer_reading || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Destination / Job</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">{d.destination || '—'}</dd>
                  </div>
                </>
              )}

              {/* Maintenance specifics */}
              {req.request_type === 'maintenance' && (
                <>
                  <div>
                    <dt className="text-slate-400">Asset / Machine</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">
                      {req.machine ? `${req.machine.name} (${req.machine.code})` : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Work Type</dt>
                    <dd className="mt-0.5 font-bold uppercase text-amber-800">{d.work_category || 'breakdown'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Impact Assessment</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">
                      {[d.safety_impact && 'Safety/HSE', d.production_impact && 'Production Line'].filter(Boolean).join(' & ') || 'Standard'}
                      {d.estimated_downtime_hours ? ` · Est. ${d.estimated_downtime_hours}h downtime` : ''}
                    </dd>
                  </div>
                </>
              )}

              {/* Procurement specifics */}
              {req.request_type === 'procurement' && (
                <>
                  <div>
                    <dt className="text-slate-400">Item / Service</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">{d.item_or_service || req.title}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Quantity</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-slate-900">
                      {d.quantity ?? req.quantity} {d.unit || req.unit || 'units'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Budget / GRN Status</dt>
                    <dd className="mt-0.5 font-semibold capitalize text-slate-900">
                      {(d.budget_status || 'within_budget').replace(/_/g, ' ')} · {(d.goods_received_status || 'not_received').replace(/_/g, ' ')}
                    </dd>
                  </div>
                </>
              )}

              {/* Expense specifics */}
              {req.request_type === 'expense' && (
                <>
                  <div>
                    <dt className="text-slate-400">Employee & Expense Date</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">
                      {req.employee?.full_name || req.employee_name || '—'} · {d.expense_date || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Category</dt>
                    <dd className="mt-0.5 font-semibold capitalize text-slate-900">
                      {(d.category || 'other').replace(/_/g, ' ')}
                    </dd>
                  </div>
                </>
              )}
            </dl>

            {req.description && (
              <div className="mt-4 rounded-lg border border-slate-100 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-700">
                <p className="mb-1 text-[10px] font-bold uppercase text-slate-400">Justification / Notes</p>
                {req.description}
              </div>
            )}

            {/* Maintenance Spares Table */}
            {req.request_type === 'maintenance' && Array.isArray(d.spares_required) && d.spares_required.length > 0 && (
              <div className="mt-4">
                <p className="mb-2 text-xs font-bold text-slate-700">Required Spare Parts</p>
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Part Code</th>
                        <th className="px-3 py-2">Description</th>
                        <th className="px-3 py-2 text-right">Qty</th>
                        <th className="px-3 py-2 text-right">Stock Check</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {d.spares_required.map((sp: any, i: number) => (
                        <tr key={i}>
                          <td className="px-3 py-2 font-mono font-semibold">{sp.part_code}</td>
                          <td className="px-3 py-2">{sp.part_name}</td>
                          <td className="px-3 py-2 text-right font-mono font-bold">{sp.quantity}</td>
                          <td className="px-3 py-2 text-right text-slate-500">{sp.in_stock_qty ?? '—'} on hand</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Procurement Quote Comparison Table */}
            {req.request_type === 'procurement' && Array.isArray(d.quotes) && d.quotes.length > 0 && (
              <div className="mt-4">
                <p className="mb-2 text-xs font-bold text-slate-700">Supplier Quote Comparison</p>
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Supplier</th>
                        <th className="px-3 py-2 text-right">Unit Price</th>
                        <th className="px-3 py-2 text-right">Total</th>
                        <th className="px-3 py-2 text-right">Lead Time</th>
                        <th className="px-3 py-2">Selection</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {d.quotes.map((q: any, i: number) => (
                        <tr key={i} className={q.selected ? 'bg-teal-50/50' : ''}>
                          <td className="px-3 py-2 font-semibold">{q.supplier_name || '—'}</td>
                          <td className="px-3 py-2 text-right font-mono">{Number(q.unit_price || 0).toLocaleString()}</td>
                          <td className="px-3 py-2 text-right font-mono font-bold">{Number(q.total_price || 0).toLocaleString()}</td>
                          <td className="px-3 py-2 text-right">{q.lead_time_days || 0} days</td>
                          <td className="px-3 py-2">
                            {q.selected ? (
                              <span className="rounded bg-teal-600 px-2 py-0.5 text-[10px] font-bold text-white">Selected</span>
                            ) : (
                              <span className="text-slate-400">Alternative</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Fuel Issue & Variance Records */}
            {req.request_type === 'fuel' && (
              <div className="mt-4 space-y-2 border-t border-slate-100 pt-4">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold text-slate-800">Fuel Dispensing & Variance Log</p>
                  {canIssueFuel && (
                    <button
                      type="button"
                      onClick={() => setFuelModal(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-orange-700"
                    >
                      <Fuel className="h-3.5 w-3.5" /> Record Fuel Issue
                    </button>
                  )}
                </div>
                {fuelIssues.length === 0 ? (
                  <p className="text-xs text-slate-400">No fuel issue recorded yet.</p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] uppercase text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Voucher</th>
                          <th className="px-3 py-2 text-right">Requested</th>
                          <th className="px-3 py-2 text-right">Issued</th>
                          <th className="px-3 py-2 text-right">Variance</th>
                          <th className="px-3 py-2 text-right">Actual km/L</th>
                          <th className="px-3 py-2 text-right">Total Cost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {fuelIssues.map((fi) => (
                          <tr key={fi.id}>
                            <td className="px-3 py-2 font-mono font-bold">{fi.voucher_number}</td>
                            <td className="px-3 py-2 text-right font-mono">{fi.requested_litres} L</td>
                            <td className="px-3 py-2 text-right font-mono font-bold">{fi.issued_litres} L</td>
                            <td className={`px-3 py-2 text-right font-mono font-bold ${fi.variance_litres > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                              {fi.variance_litres > 0 ? '+' : ''}{fi.variance_litres} L ({fi.variance_pct}%)
                            </td>
                            <td className="px-3 py-2 text-right font-mono">{fi.actual_kml ?? '—'}</td>
                            <td className="px-3 py-2 text-right font-mono font-semibold">
                              {fi.currency} {Number(fi.total_cost).toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Attachments */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
            <RequestAttachmentsPanel
              requestId={req.id}
              attachments={attachments}
              canUpload={!['completed', 'cancelled'].includes(req.status)}
              canDelete={canEdit || ['admin', 'md'].includes(profile?.role || '')}
              onChanged={loadDetail}
            />
          </section>

          {/* Comments Thread */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs print:hidden">
            <div className="mb-4 flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-teal-600" />
              <h2 className="text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">
                Review Comments & Discussion ({comments.length})
              </h2>
            </div>

            <div className="space-y-3">
              {comments.length === 0 ? (
                <p className="text-xs text-slate-400">No comments yet. Add a note or review question below.</p>
              ) : (
                comments.map((c) => (
                  <div
                    key={c.id}
                    className={`rounded-lg border p-3 text-xs ${
                      c.is_internal ? 'border-amber-200 bg-amber-50/50' : 'border-slate-200 bg-slate-50/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-800">
                        {c.author?.full_name || 'User'}{' '}
                        <span className="font-normal text-slate-400">({c.author?.role?.replace(/_/g, ' ')})</span>
                        {c.is_internal && (
                          <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                            INTERNAL NOTE
                          </span>
                        )}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {format(new Date(c.created_at), 'dd MMM yyyy HH:mm')}
                      </span>
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap text-slate-700">{c.body}</p>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handlePostComment} className="mt-4 space-y-2 border-t border-slate-100 pt-4">
              <textarea
                rows={2}
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder="Write a comment or clarification..."
                className="w-full rounded-lg border border-slate-300 p-2.5 text-xs focus:border-teal-500 focus:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={isInternalComment}
                    onChange={(e) => setIsInternalComment(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Mark as internal reviewer note
                </label>
                <button
                  type="submit"
                  disabled={postingComment || !commentBody.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0c1f2e] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#173952] disabled:opacity-50"
                >
                  {postingComment ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  Post Comment
                </button>
              </div>
            </form>
          </section>
        </div>

        {/* Right Column: PlantControl Links, Sage Card, Immutable Audit Trail */}
        <div className="space-y-5 xl:col-span-4">
          {/* PlantControl Module Connections */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
            <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">
              PlantControl Module Links
            </h2>
            <div className="space-y-2.5 text-xs">
              {req.linked_work_order && (
                <Link
                  to="/maintenance-work-orders"
                  className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-semibold text-amber-900 hover:bg-amber-100"
                >
                  <span className="flex items-center gap-2"><Wrench className="h-3.5 w-3.5" /> Work Order {req.linked_work_order.wo_number}</span>
                  <span className="uppercase">{req.linked_work_order.status}</span>
                </Link>
              )}
              {req.linked_po && (
                <div className="flex items-center justify-between rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 font-semibold text-indigo-900">
                  <span>Sage PO: {req.linked_po.po_number}</span>
                  <span>${Number(req.linked_po.total_value || 0).toLocaleString()}</span>
                </div>
              )}
              {req.linked_grn && (
                <Link
                  to="/goods-received"
                  className="flex items-center justify-between rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 font-semibold text-teal-900"
                >
                  <span>GRN: {req.linked_grn.grn_number}</span>
                  <span className="uppercase">{req.linked_grn.status}</span>
                </Link>
              )}
              {req.linked_production_order && (
                <Link
                  to="/production-orders"
                  className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-semibold text-slate-800"
                >
                  <span>Production Batch: {req.linked_production_order.batch_number}</span>
                  <span className="uppercase">{req.linked_production_order.status}</span>
                </Link>
              )}
              {req.linked_dispatch_order && (
                <Link
                  to="/dispatch"
                  className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-semibold text-slate-800"
                >
                  <span>Dispatch: {req.linked_dispatch_order.dispatch_number}</span>
                  <span className="uppercase">{req.linked_dispatch_order.status}</span>
                </Link>
              )}

              {/* Action shortcuts for Maintenance & Procurement chaining */}
              {canCreateWO && (
                <button
                  type="button"
                  disabled={creatingWO}
                  onClick={handleCreateWorkOrder}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-amber-600 px-3 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {creatingWO ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wrench className="h-3.5 w-3.5" />}
                  Generate Maintenance Work Order
                </button>
              )}

              {req.request_type === 'maintenance' && ['approved', 'processing'].includes(req.status) && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => navigate(`/requests/new?type=procurement&parentId=${req.id}`)}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-2 text-[11px] font-bold text-indigo-800 hover:bg-indigo-100"
                  >
                    <ShoppingCart className="h-3.5 w-3.5" /> + Procurement
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/requests/new?type=payment&parentId=${req.id}`)}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-teal-300 bg-teal-50 px-2.5 py-2 text-[11px] font-bold text-teal-800 hover:bg-teal-100"
                  >
                    <CreditCard className="h-3.5 w-3.5" /> + Payment
                  </button>
                </div>
              )}

              {childRequests.length > 0 && (
                <div className="space-y-1.5 border-t border-slate-100 pt-2">
                  <p className="text-[11px] font-bold uppercase text-slate-400">Linked Child Requests</p>
                  {childRequests.map((c) => (
                    <Link
                      key={c.id}
                      to={`/requests/${c.id}`}
                      className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 hover:bg-slate-50"
                    >
                      <span className="font-mono font-bold text-[#0c1f2e]">{c.request_number}</span>
                      <RequestStatusBadge status={c.status} />
                    </Link>
                  ))}
                </div>
              )}

              {!req.linked_work_order && !req.linked_po && !req.linked_grn && !req.linked_production_order && !req.linked_dispatch_order && childRequests.length === 0 && !canCreateWO && (
                <p className="text-slate-400">No linked PlantControl operational records.</p>
              )}
            </div>
          </section>

          {/* Sage Integration Status Card (Strictly Separated from Workflow Status) */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-teal-600" />
                <h2 className="text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">
                  Sage Integration Status
                </h2>
              </div>
              {canManageSage && (
                <button
                  type="button"
                  onClick={() => setSageModal(true)}
                  className="rounded-md border border-teal-300 bg-teal-50 px-2.5 py-1 text-[11px] font-bold text-teal-800 hover:bg-teal-100 print:hidden"
                >
                  Update Sage
                </button>
              )}
            </div>

            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900">
              <strong>Auto-posting disabled:</strong> PlantControl workflow status is kept strictly separate from Sage posting until write-enabled Sage permissions are confirmed.
            </div>

            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">Posting Status</dt>
                <dd><SagePostingBadge status={req.sage_posting_status} /></dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">Payment Status</dt>
                <dd><SagePaymentBadge status={req.sage_payment_status} /></dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">Sage Document ID</dt>
                <dd className="font-mono font-bold text-slate-800">{req.sage_document_id || 'Unmatched / Pending'}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">Transaction Type</dt>
                <dd className="font-mono text-slate-700">{req.sage_transaction_type || '—'}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">Supplier Code</dt>
                <dd className="font-mono text-slate-700">{req.supplier?.sage_code || req.sage_supplier_code || '—'}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-500">Last Sync / Review</dt>
                <dd className="text-slate-600">
                  {req.sage_last_sync_at ? format(new Date(req.sage_last_sync_at), 'dd MMM yyyy HH:mm') : 'Not synced'}
                </dd>
              </div>
              {req.sage_error_message && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-800">
                  <p className="font-bold">Sage Exception / Error:</p>
                  <p className="mt-0.5">{req.sage_error_message}</p>
                </div>
              )}
            </dl>
          </section>

          {/* Immutable Audit Timeline */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
            <h2 className="mb-4 text-sm font-bold uppercase tracking-wide text-[#0c1f2e]">
              Immutable Audit Timeline ({auditLogs.length})
            </h2>
            <RequestAuditTimeline logs={auditLogs} />
          </section>
        </div>
      </div>

      {/* Workflow Decision Modal */}
      {actionModal && (
        <Modal
          open={Boolean(actionModal)}
          onClose={() => !acting && setActionModal(null)}
          title={`${actionModal.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())} — ${req.request_number}`}
          size="md"
        >
          <div className="space-y-4">
            {actionModal === 'reassign' && (
              <div>
                <label className="mb-1.5 block text-xs font-bold text-slate-700">Reassign Approval Step To *</label>
                <select
                  value={reassignTo}
                  onChange={(e) => setReassignTo(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">— Select authorized approver —</option>
                  {allProfiles
                    .filter((p) => p.id !== req.requester_id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name} ({p.role.replace(/_/g, ' ')} · {p.department || 'General'})
                      </option>
                    ))}
                </select>
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-xs font-bold text-slate-700">
                {actionModal === 'reject'
                  ? 'Mandatory Rejection Reason *'
                  : actionModal === 'return_for_changes'
                  ? 'Required Changes (Mandatory) *'
                  : 'Audit Comment (Optional)'}
              </label>
              <textarea
                rows={3}
                value={actionComment}
                onChange={(e) => setActionComment(e.target.value)}
                placeholder="Enter detailed justification for the immutable audit log..."
                className="w-full rounded-lg border border-slate-300 p-2.5 text-sm focus:border-teal-500 focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={acting}
                onClick={() => setActionModal(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={acting}
                onClick={handleActionSubmit}
                className="inline-flex items-center gap-2 rounded-lg bg-[#0c1f2e] px-4 py-2 text-xs font-bold text-white hover:bg-[#173952] disabled:opacity-50"
              >
                {acting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Confirm Action
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Sage Status Update Modal */}
      {sageModal && (
        <Modal open={sageModal} onClose={() => !savingSage && setSageModal(false)} title={`Sage Reconciliation — ${req.request_number}`} size="md">
          <div className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block font-bold text-slate-700">Sage Document ID / Reference</label>
              <input
                type="text"
                value={sageDocId}
                onChange={(e) => setSageDocId(e.target.value)}
                placeholder="e.g. CB-2026-0412 or HFGRV01455"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-700">Sage Transaction Type</label>
              <input
                type="text"
                value={sageTxType}
                onChange={(e) => setSageTxType(e.target.value)}
                placeholder="SUPPLIER_PAYMENT / PURCHASE_ORDER / EXPENSE_CLAIM"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-bold text-slate-700">Sage Posting Status</label>
                <select
                  value={sagePostStatus}
                  onChange={(e) => setSagePostStatus(e.target.value as SagePostingStatus)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm"
                >
                  <option value="not_ready">Not Ready</option>
                  <option value="pending_review">Pending Review</option>
                  <option value="queued">Queued (Manual Gate)</option>
                  <option value="posted">Posted in Sage</option>
                  <option value="failed">Posting Failed</option>
                  <option value="exception">Reconciliation Exception</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-bold text-slate-700">Payment Status</label>
                <select
                  value={sagePayStatus}
                  onChange={(e) => setSagePayStatus(e.target.value as SagePaymentStatus)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm"
                >
                  <option value="unpaid">Unpaid</option>
                  <option value="scheduled">Scheduled</option>
                  <option value="processing">Processing</option>
                  <option value="partially_paid">Partially Paid</option>
                  <option value="paid">Paid</option>
                  <option value="failed">Payment Failed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-700">Exception / Failure Message (if Failed/Exception)</label>
              <textarea
                rows={2}
                value={sageErrMsg}
                onChange={(e) => setSageErrMsg(e.target.value)}
                placeholder="e.g. Supplier Sage code missing or GL account locked in period"
                className="w-full rounded-lg border border-slate-300 p-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setSageModal(false)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700">
                Cancel
              </button>
              <button
                type="button"
                disabled={savingSage}
                onClick={handleSaveSage}
                className="inline-flex items-center gap-2 rounded-lg bg-teal-600 px-4 py-2 font-bold text-white hover:bg-teal-700 disabled:opacity-50"
              >
                {savingSage && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Sage Status
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Fuel Issue Modal */}
      {fuelModal && (
        <Modal open={fuelModal} onClose={() => !savingFuel && setFuelModal(false)} title={`Record Fuel Issue — ${req.request_number}`} size="md">
          <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-bold text-slate-700">Actual Issued Litres *</label>
              <input
                type="number"
                step="0.5"
                value={issuedLitres}
                onChange={(e) => setIssuedLitres(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-bold"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-700">Unit Price ({req.currency}/L)</label>
              <input
                type="number"
                step="0.01"
                value={fuelUnitPrice}
                onChange={(e) => setFuelUnitPrice(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-700">Previous Odometer / Hours</label>
              <input
                type="number"
                value={fuelPrevOdo}
                onChange={(e) => setFuelPrevOdo(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-700">Current Odometer / Hours</label>
              <input
                type="number"
                value={fuelCurOdo}
                onChange={(e) => setFuelCurOdo(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-700">Fuel Voucher #</label>
              <input
                type="text"
                value={fuelVoucher}
                onChange={(e) => setFuelVoucher(e.target.value)}
                placeholder="Auto-generated if blank"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block font-bold text-slate-700">Pump / Station</label>
              <input
                type="text"
                value={fuelStation}
                onChange={(e) => setFuelStation(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block font-bold text-slate-700">Issue Notes</label>
              <input
                type="text"
                value={fuelNotes}
                onChange={(e) => setFuelNotes(e.target.value)}
                placeholder="Any variance note or driver confirmation"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 sm:col-span-2">
              <button type="button" onClick={() => setFuelModal(false)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700">
                Cancel
              </button>
              <button
                type="button"
                disabled={savingFuel}
                onClick={handleRecordFuelIssue}
                className="inline-flex items-center gap-2 rounded-lg bg-orange-600 px-4 py-2 font-bold text-white hover:bg-orange-700 disabled:opacity-50"
              >
                {savingFuel && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Issue Record
              </button>
            </div>
          </div>
        </Modal>
      )}
    </RequestsNavShell>
  );
}
