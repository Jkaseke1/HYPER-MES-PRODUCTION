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
  { to: '/requests', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/requests/my-requests', label: 'My Requests', icon: ClipboardList },
  { to: '/requests/approvals', label: 'My Approvals', icon: CheckSquare, badgeKey: 'approvals' as const },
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
    <div className="mx-auto max-w-[1520px] space-y-5">
      {/* PlantControl Navy & Teal Banner Header */}
      <section className="relative overflow-hidden rounded-xl border border-slate-200 bg-gradient-to-r from-[#0c1f2e] via-[#102a3d] to-[#0f3847] px-5 py-5 text-white shadow-sm print:hidden">
        <div className="pointer-events-none absolute -right-12 -top-12 h-44 w-44 rounded-full border-[22px] border-[#00d4aa]/10" />
        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#00d4aa]/40 bg-[#00d4aa]/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-[#00d4aa]">
                PlantControl Governance
              </span>
              <span className="text-xs text-white/65">
                {profile?.department || 'Operations'} · {(profile?.role || 'staff').replace(/_/g, ' ')}
                {Number(profile?.approval_limit_usd || 0) > 0 && (
                  <> · Limit USD {Number(profile?.approval_limit_usd).toLocaleString()}</>
                )}
              </span>
            </div>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-white">{title}</h1>
            <p className="mt-1 text-sm text-slate-300">{subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/20 disabled:opacity-60"
              >
                <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            )}
            {actions}
            <button
              type="button"
              onClick={() => navigate('/requests/new')}
              className="inline-flex items-center gap-2 rounded-lg bg-[#00d4aa] px-4 py-2 text-sm font-bold text-[#0c1f2e] shadow-sm transition-all hover:bg-[#1de6be]"
            >
              <Plus className="h-4 w-4 stroke-[2.5]" />
              New Request
            </button>
          </div>
        </div>

        {/* Sub-Navigation Bar */}
        <nav
          className="relative mt-5 flex items-center gap-1.5 overflow-x-auto border-t border-white/10 pt-3 scrollbar-thin"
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
                  `inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold whitespace-nowrap transition-colors ${
                    isActive
                      ? 'bg-white text-[#0c1f2e] shadow-sm'
                      : 'text-white/80 hover:bg-white/10 hover:text-white'
                  }`
                }
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
                {tab.badgeKey === 'approvals' && pendingApprovalsCount > 0 && (
                  <span className="ml-0.5 inline-flex min-w-[20px] items-center justify-center rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                    {pendingApprovalsCount}
                  </span>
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
