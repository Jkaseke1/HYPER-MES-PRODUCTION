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
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabase';
import { canUserActOnRequest } from '../../types/requests';

interface RequestsNavShellProps {
  title: string;
  subtitle: string;
  onRefresh?: () => void;
  refreshing?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}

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
  children,
}: RequestsNavShellProps) {
  const navigate = useNavigate();
  const { user, profile } = useAuth();
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState<number>(0);

  useEffect(() => {
    if (!user?.id || !profile?.role) return;
    let active = true;
    (async () => {
      const { data } = await supabase
        .from('operational_requests')
        .select('id, status, requester_id, department, current_approver_role, current_approver_id, matched_rule:request_approval_rules(allow_self_approval)')
        .in('status', ['submitted', 'under_review']);
      if (!active || !data) return;
      const count = data.filter((r: any) => canUserActOnRequest(r, user.id, profile.role, profile.department).canAct).length;
      setPendingApprovalsCount(count);
    })();
    return () => {
      active = false;
    };
  }, [user?.id, profile?.role, profile?.department]);

  return (
    <div className="mx-auto max-w-[1440px] space-y-6">
      {/* Clean Architectural Light Page Header (Stripe / Linear / Ramp aesthetic) */}
      <header className="print:hidden">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl sm:text-[26px] font-bold tracking-[-0.025em] text-slate-950">
                {title}
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-200/70 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {profile?.department || 'Operations'} · <span className="capitalize">{(profile?.role || 'staff').replace(/_/g, ' ')}</span>
                {Number(profile?.approval_limit_usd || 0) > 0 && (
                  <> · ${Number(profile?.approval_limit_usd).toLocaleString()} limit</>
                )}
              </span>
            </div>
            <p className="mt-1 text-[13.5px] text-slate-500 max-w-2xl">{subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 ring-1 ring-inset ring-slate-200 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-all hover:bg-slate-50 hover:text-slate-950 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-slate-500 ${refreshing ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            )}
            {actions}
            <button
              type="button"
              onClick={() => navigate('/requests/new')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-950 px-4 py-2 text-xs sm:text-[13px] font-semibold text-white shadow-[0_2px_8px_rgba(15,23,42,0.18)] transition-all hover:bg-slate-800 active:scale-[0.99]"
            >
              <Plus className="h-4 w-4 text-emerald-400 stroke-[2.5]" />
              New Request
            </button>
          </div>
        </div>

        {/* Crisp Underline Tab Bar */}
        <nav
          className="mt-5 flex items-center gap-1 overflow-x-auto border-b border-slate-200/90 scrollbar-thin"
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
                  `relative inline-flex items-center gap-1.5 px-3.5 pb-3 pt-1 text-[13px] whitespace-nowrap outline-none focus:outline-none transition-colors ${
                    isActive
                      ? 'font-semibold text-slate-950 after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full after:bg-slate-950'
                      : 'font-medium text-slate-500 hover:text-slate-900'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon className={`h-3.5 w-3.5 ${isActive ? 'text-emerald-600' : 'text-slate-400'}`} />
                    <span>{tab.label}</span>
                    {tab.badgeKey === 'approvals' && pendingApprovalsCount > 0 && (
                      <span className="ml-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                        {pendingApprovalsCount}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
            );
          })}
        </nav>
      </header>

      {children}
    </div>
  );
}
