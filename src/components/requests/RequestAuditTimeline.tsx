import { format } from 'date-fns';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  FilePlus2,
  Fuel,
  MessageSquare,
  Paperclip,
  RotateCcw,
  ShieldCheck,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { RequestAuditLog } from '../../types/requests';
import { RequestStatusBadge } from './RequestBadges';

const ACTION_META: Record<string, { label: string; icon: any; tone: string }> = {
  created_draft: { label: 'Draft Created', icon: FilePlus2, tone: 'bg-slate-100 text-slate-600' },
  submitted: { label: 'Submitted for Approval', icon: Clock, tone: 'bg-sky-100 text-sky-700' },
  resubmitted: { label: 'Resubmitted After Changes', icon: RotateCcw, tone: 'bg-sky-100 text-sky-700' },
  step_approved: { label: 'Approval Step Completed', icon: CheckCircle2, tone: 'bg-teal-100 text-teal-700' },
  approved: { label: 'Final Approval Granted', icon: ShieldCheck, tone: 'bg-emerald-100 text-emerald-700' },
  rejected: { label: 'Request Rejected', icon: XCircle, tone: 'bg-rose-100 text-rose-700' },
  returned_for_changes: { label: 'Returned for Changes', icon: RotateCcw, tone: 'bg-orange-100 text-orange-700' },
  reassigned: { label: 'Approver Reassigned', icon: ArrowRightLeft, tone: 'bg-indigo-100 text-indigo-700' },
  escalated: { label: 'Escalated', icon: AlertTriangle, tone: 'bg-rose-100 text-rose-700' },
  mark_processing: { label: 'Moved to Processing', icon: Clock, tone: 'bg-teal-100 text-teal-700' },
  mark_partially_completed: { label: 'Partially Completed', icon: Clock, tone: 'bg-cyan-100 text-cyan-700' },
  mark_completed: { label: 'Completed', icon: CheckCircle2, tone: 'bg-emerald-100 text-emerald-800' },
  cancelled: { label: 'Cancelled', icon: XCircle, tone: 'bg-slate-100 text-slate-600' },
  sage_status_updated: { label: 'Sage Integration Updated', icon: ShieldCheck, tone: 'bg-amber-100 text-amber-800' },
  work_order_created: { label: 'Work Order Generated', icon: Wrench, tone: 'bg-amber-100 text-amber-800' },
  fuel_issued: { label: 'Fuel Issued & Logged', icon: Fuel, tone: 'bg-orange-100 text-orange-700' },
  attachment_uploaded: { label: 'Document Attached', icon: Paperclip, tone: 'bg-slate-100 text-slate-600' },
  comment_added: { label: 'Comment Posted', icon: MessageSquare, tone: 'bg-slate-100 text-slate-600' },
};

export default function RequestAuditTimeline({ logs }: { logs: RequestAuditLog[] }) {
  if (!logs.length) {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50/50 py-8 text-center text-slate-400">
        <Clock className="mx-auto mb-2 h-6 w-6 opacity-50" />
        <p className="text-xs">No audit entries recorded yet.</p>
      </div>
    );
  }

  return (
    <div className="relative space-y-4 before:absolute before:bottom-2 before:left-4 before:top-2 before:w-0.5 before:bg-slate-200">
      {logs.map((entry) => {
        const meta = ACTION_META[entry.action] || {
          label: entry.action.replace(/_/g, ' '),
          icon: Clock,
          tone: 'bg-slate-100 text-slate-600',
        };
        const Icon = meta.icon;
        return (
          <div key={entry.id} className="relative flex gap-3.5 pl-1">
            <div className={`relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ring-4 ring-white ${meta.tone}`}>
              <Icon className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-slate-800">{meta.label}</p>
                <span className="text-[11px] text-slate-400">
                  {format(new Date(entry.created_at), 'dd MMM yyyy, HH:mm:ss')}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                <span className="font-semibold text-slate-700">{entry.actor_name || 'System'}</span>
                {entry.actor_role && (
                  <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium uppercase text-slate-600">
                    {entry.actor_role.replace(/_/g, ' ')}
                  </span>
                )}
              </p>
              {entry.from_status && entry.to_status && entry.from_status !== entry.to_status && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <RequestStatusBadge status={entry.from_status} />
                  <span className="text-xs text-slate-400">→</span>
                  <RequestStatusBadge status={entry.to_status} />
                </div>
              )}
              {entry.comment && (
                <p className="mt-2 rounded-md bg-slate-50 px-2.5 py-1.5 text-xs leading-relaxed text-slate-700">
                  {entry.comment}
                </p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
