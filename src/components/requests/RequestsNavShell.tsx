import { ReactNode, useEffect, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Building2,
  CheckSquare,
  ClipboardList,
  FileSpreadsheet,
  GitBranch,
  LayoutDashboard,
  Plus,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabase';
import { canUserActOnRequest, isRequestOverdue } from '../../types/requests';

export interface GlossyHeaderMetric {
  label: string;
  value: string | number;
  sublabel?: string;
  tone?: 'emerald' | 'amber' | 'sky' | 'rose' | 'violet';
  to?: string;
}

interface RequestsNavShellProps {
  title: string;
  subtitle: string;
  onRefresh?: () => void;
  refreshing?: boolean;
  actions?: ReactNode;
  summaryMetrics?: GlossyHeaderMetric[];
  children: ReactNode;
}

const TONE_STYLES: Record<NonNullable<GlossyHeaderMetric['tone']>, { dot: string; accent: string; value: string }> = {
  emerald: { dot: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]', accent: 'from-emerald-400/20 to-teal-500/5', value: 'text-white' },
  amber: { dot: 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.85)]', accent: 'from-amber-400/20 to-orange-500/5', value: 'text-white' },
  sky: { dot: 'bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.85)]', accent: 'from-sky-400/20 to-cyan-500/5', value: 'text-white' },
  rose: { dot: 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.85)]', accent: 'from-rose-400/20 to-pink-500/5', value: 'text-rose-200' },
  violet: { dot: 'bg-violet-400 shadow-[0_0_8px_rgba(167,139,250,0.85)]', accent: 'from-violet-400/20 to-indigo-500/5', value: 'text-white' },
};

const tabs = [
  { to: '/requests', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/requests/my-requests', label: 'My Requests', icon: ClipboardList },
  { to: '/requests/approvals', label: 'Approvals', icon: CheckSquare, badgeKey: 'approvals' as const },
  { to: '/requests/departments', label: 'Department Queues', icon: Building2 },
  { to: '/requests/templates', label: 'Templates', icon: FileSpreadsheet },
  { to: '/requests/rules', label: 'Approval Rules', icon: GitBranch },
  { to: '/requests/reports', label: 'Reports & Audit', icon: BarChart3 },
];

export default function RequestsNavShell({
  title,
  subtitle,
  onRefresh,
  refreshing = false,
  actions,
  summaryMetrics,
  children,
}: RequestsNavShellProps) {
  const navigate = useNavigate();
  const { user, profile } = useAuth();
  const [liveSummary, setLiveSummary] = useState({
    pendingApprovals: 0,
    myRequests: 0,
    overdue: 0,
    pendingPaymentsUsd: 0,
    pendingPaymentsCount: 0,
    totalVisible: 0,
  });

  useEffect(() => {
    if (!user?.id || !profile?.role) return;
    let active = true;
    (async () => {
      const { data } = await supabase
        .from('operational_requests')
        .select('id, status, request_type, amount_usd, requester_id, department, due_at, sage_payment_status, current_approver_role, current_approver_id, matched_rule:request_approval_rules(allow_self_approval)')
        .limit(300);
      if (!active || !data) return;
      const rows = data as any[];
      const pendingApprovals = rows.filter(
        (r) =>
          ['submitted', 'under_review'].includes(r.status) &&
          canUserActOnRequest(r, user.id, profile.role, profile.department).canAct
      ).length;
      const myRequests = rows.filter((r) => r.requester_id === user.id).length;
      const overdue = rows.filter((r) => isRequestOverdue(r)).length;
      const pendingPayments = rows.filter(
        (r) =>
          r.request_type === 'payment' &&
          ['submitted', 'under_review', 'approved', 'processing'].includes(r.status) &&
          r.sage_payment_status !== 'paid'
      );
      const pendingPaymentsUsd = pendingPayments.reduce((s, r) => s + Number(r.amount_usd || 0), 0);
      setLiveSummary({
        pendingApprovals,
        myRequests,
        overdue,
        pendingPaymentsUsd,
        pendingPaymentsCount: pendingPayments.length,
        totalVisible: rows.length,
      });
    })();
    return () => {
      active = false;
    };
  }, [user?.id, profile?.role, profile?.department]);

  const metricsToDisplay: GlossyHeaderMetric[] = summaryMetrics && summaryMetrics.length > 0
    ? summaryMetrics
    : [
        {
          label: 'Awaiting Approval',
          value: liveSummary.pendingApprovals,
          sublabel: liveSummary.pendingApprovals > 0 ? 'Action needed now' : 'Queue clear',
          tone: liveSummary.pendingApprovals > 0 ? 'amber' : 'emerald',
          to: '/requests/approvals',
        },
        {
          label: 'My Submissions',
          value: liveSummary.myRequests,
          sublabel: `${liveSummary.totalVisible} total visible`,
          tone: 'sky',
          to: '/requests/my-requests',
        },
        {
          label: 'Pending Payments',
          value: `USD ${liveSummary.pendingPaymentsUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          sublabel: `${liveSummary.pendingPaymentsCount} open payment${liveSummary.pendingPaymentsCount === 1 ? '' : 's'}`,
          tone: 'emerald',
          to: '/requests/departments?type=payment',
        },
        {
          label: 'Overdue SLA',
          value: liveSummary.overdue,
          sublabel: liveSummary.overdue > 0 ? 'Needs escalation' : 'All within SLA',
          tone: liveSummary.overdue > 0 ? 'rose' : 'violet',
          to: '/requests/departments?status=overdue',
        },
      ];

  return (
    <div className="mx-auto max-w-[1480px] space-y-5">
      {/* Glossy Executive Glass Hero Header with Embedded Live Summary Metrics */}
      <section className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#061423] via-[#0b2339] to-[#083b46] p-5 sm:p-6 text-white ring-1 ring-inset ring-white/15 shadow-[0_20px_50px_-20px_rgba(6,20,35,0.65)] print:hidden">
        {/* Specular Glossy Glass Sheen + Ambient Luminous Glows */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-white/[0.12] via-white/[0.03] to-transparent" />
        <div className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full bg-emerald-400/20 blur-3xl" />
        <div className="pointer-events-none absolute -left-20 -bottom-24 h-56 w-56 rounded-full bg-cyan-400/15 blur-3xl" />

        {/* Header Top Row */}
        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/15 px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-emerald-300 ring-1 ring-inset ring-emerald-400/35 backdrop-blur-sm">
                <Sparkles className="h-3 w-3" />
                Governance Hub
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.08] px-2.5 py-0.5 text-[11px] font-medium text-slate-200 ring-1 ring-inset ring-white/10 backdrop-blur-sm">
                {profile?.department || 'Operations'} · <span className="capitalize">{(profile?.role || 'staff').replace(/_/g, ' ')}</span>
                {Number(profile?.approval_limit_usd || 0) > 0 && (
                  <> · Limit ${Number(profile?.approval_limit_usd).toLocaleString()}</>
                )}
              </span>
            </div>
            <h1 className="mt-2.5 text-2xl sm:text-[28px] font-extrabold tracking-[-0.025em] text-white drop-shadow-xs">
              {title}
            </h1>
            <p className="mt-1 text-xs sm:text-[13.5px] text-slate-300/90 max-w-2xl">{subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.10] px-3.5 py-2 text-xs font-semibold text-white ring-1 ring-inset ring-white/15 backdrop-blur-md transition-all hover:bg-white/[0.18] disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            )}
            {actions}
            <button
              type="button"
              onClick={() => navigate('/requests/new')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-300 px-4 py-2 text-xs sm:text-[13px] font-bold text-slate-950 shadow-[0_6px_20px_-4px_rgba(52,211,153,0.55)] transition-all hover:brightness-105 active:scale-[0.99]"
            >
              <Plus className="h-4 w-4 stroke-[2.5]" />
              New Request
            </button>
          </div>
        </div>

        {/* Glossy Embedded Summary Metrics Strip (Tailored to Each Page) */}
        <div className="relative mt-5 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          {metricsToDisplay.slice(0, 4).map((m) => {
            const tone = TONE_STYLES[m.tone || 'emerald'];
            const cardClasses = `group relative overflow-hidden rounded-xl bg-gradient-to-br ${tone.accent} bg-white/[0.06] px-4 py-3 text-left ring-1 ring-inset ring-white/[0.14] backdrop-blur-md transition-all ${
              m.to ? 'cursor-pointer hover:bg-white/[0.12] hover:ring-white/25' : ''
            }`;
            const content = (
              <>
                <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/30 to-transparent" />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-slate-300/90 truncate">
                    {m.label}
                  </span>
                  <span className={`h-2 w-2 rounded-full shrink-0 ${tone.dot}`} />
                </div>
                <p className={`mt-1.5 truncate text-xl sm:text-2xl font-bold tracking-tight tabular-nums ${tone.value}`}>
                  {m.value}
                </p>
                {m.sublabel && (
                  <p className="mt-0.5 truncate text-[11px] text-slate-300/75">{m.sublabel}</p>
                )}
              </>
            );
            return m.to ? (
              <button key={m.label} type="button" onClick={() => navigate(m.to!)} className={cardClasses}>
                {content}
              </button>
            ) : (
              <div key={m.label} className={cardClasses}>
                {content}
              </div>
            );
          })}
        </div>

        {/* Frosted Glass Sub-Navigation Dock */}
        <nav
          className="relative mt-4 flex items-center gap-1 overflow-x-auto rounded-xl bg-black/25 p-1.5 ring-1 ring-inset ring-white/10 backdrop-blur-md scrollbar-thin"
          aria-label="Requests and Approvals navigation"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <NavLink
                key={tab.to}
                to={tab.to}
                end={tab.end}
                className={({ isActive }) =>
                  `inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap outline-none focus:outline-none transition-all ${
                    isActive
                      ? 'bg-white text-slate-950 shadow-sm'
                      : 'text-slate-200/80 hover:bg-white/10 hover:text-white'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon className={`h-3.5 w-3.5 ${isActive ? 'text-teal-600' : 'text-slate-300/80'}`} />
                    <span>{tab.label}</span>
                    {tab.badgeKey === 'approvals' && liveSummary.pendingApprovals > 0 && (
                      <span className="ml-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                        {liveSummary.pendingApprovals}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
            );
          })}
        </nav>
      </section>

      {children}
    </div>
  );
}
