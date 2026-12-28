import { AlertTriangle, CheckCircle2, Clock, FileCheck2, ShieldAlert, XCircle } from 'lucide-react';
import {
  REQUEST_STATUS_META,
  REQUEST_TYPE_META,
  SAGE_POSTING_META,
  type RequestPriority,
  type RequestStatus,
  type RequestType,
  type SagePaymentStatus,
  type SagePostingStatus,
} from '../../types/requests';

export function RequestStatusBadge({ status, className = '' }: { status: RequestStatus | string; className?: string }) {
  const meta = REQUEST_STATUS_META[status as RequestStatus] || {
    label: status.replace(/_/g, ' '),
    className: 'bg-slate-100 text-slate-700 border-slate-200',
    dot: 'bg-slate-400',
  };
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${meta.className} ${className}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
      {meta.label}
    </span>
  );
}

export function RequestTypeBadge({ type, className = '' }: { type: RequestType; className?: string }) {
  const meta = REQUEST_TYPE_META[type];
  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${meta?.badge || 'bg-slate-100 text-slate-700 border-slate-200'} ${className}`}>
      {meta?.shortLabel || type}
    </span>
  );
}

const PRIORITY_STYLES: Record<RequestPriority, string> = {
  low: 'bg-slate-50 text-slate-600 border-slate-200',
  medium: 'bg-sky-50 text-sky-700 border-sky-200',
  high: 'bg-amber-50 text-amber-800 border-amber-300',
  critical: 'bg-rose-50 text-rose-700 border-rose-300',
};

export function PriorityBadge({ priority }: { priority: RequestPriority | string }) {
  const p = (priority || 'medium') as RequestPriority;
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide whitespace-nowrap ${PRIORITY_STYLES[p] || PRIORITY_STYLES.medium}`}>
      {p === 'critical' && <AlertTriangle className="h-3 w-3" />}
      {p}
    </span>
  );
}

export function SagePostingBadge({ status }: { status: SagePostingStatus | string }) {
  const meta = SAGE_POSTING_META[status as SagePostingStatus] || SAGE_POSTING_META.not_applicable;
  const Icon =
    status === 'posted'
      ? CheckCircle2
      : status === 'failed' || status === 'exception'
      ? ShieldAlert
      : status === 'pending_review' || status === 'queued'
      ? Clock
      : FileCheck2;
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${meta.className}`}>
      <Icon className="h-3 w-3" />
      {meta.label}
    </span>
  );
}

const PAYMENT_STYLES: Record<SagePaymentStatus, string> = {
  not_applicable: 'bg-slate-50 text-slate-500 border-slate-200',
  unpaid: 'bg-amber-50 text-amber-800 border-amber-200',
  scheduled: 'bg-sky-50 text-sky-700 border-sky-200',
  processing: 'bg-teal-50 text-teal-800 border-teal-200',
  partially_paid: 'bg-cyan-50 text-cyan-800 border-cyan-200',
  paid: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  failed: 'bg-rose-50 text-rose-700 border-rose-200',
  cancelled: 'bg-slate-100 text-slate-500 border-slate-200',
};

export function SagePaymentBadge({ status }: { status: SagePaymentStatus | string }) {
  const s = (status || 'not_applicable') as SagePaymentStatus;
  const label = s === 'not_applicable' ? 'N/A' : s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${PAYMENT_STYLES[s] || PAYMENT_STYLES.not_applicable}`}>
      {s === 'failed' && <XCircle className="h-3 w-3" />}
      {label}
    </span>
  );
}

export function OverdueBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-rose-300 bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-700 whitespace-nowrap">
      <Clock className="h-3 w-3" />
      Overdue
    </span>
  );
}
