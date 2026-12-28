import { NavLink, useLocation } from 'react-router-dom';
import { useMemo, useState } from 'react';
import {
  LayoutDashboard,
  Package as PackageIcon,
  PackageCheck,
  ClipboardCheck,
  Beaker,
  ClipboardList,
  Factory,
  Warehouse as WarehouseIcon,
  Truck,
  FileCheck,
  BarChart3 as BarChart3Icon,
  Settings,
  LogOut,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Wrench,
  AlertTriangle,
  PackagePlus,
  ClipboardType,
  ArrowRightLeft,
  Shield,
  Users,
  Activity,
  FileText,
  Package as PackageIcon2,
  DollarSign,
  BarChart3 as BarChart3Icon2,
  TrendingUp,
  Scale,
  Boxes,
  Clock,
  History,
  Search,
  Calendar,
  Gauge,
  Waypoints,
  Inbox,
  PlusCircle,
  CheckSquare,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { canAccessPath, canAccessProductionNotices } from '../../lib/roleAccess';

interface NavItem {
  to: string;
  icon: any;
  label: string;
}

interface NavGroup {
  label: string;
  icon: any;
  items: NavItem[];
}

const navGroups: NavGroup[] = [
  {
    label: 'Requests & Approvals',
    icon: Inbox,
    items: [
      { to: '/requests', icon: LayoutDashboard, label: 'Requests Hub' },
      { to: '/requests/new', icon: PlusCircle, label: 'New Request' },
      { to: '/requests/approvals', icon: CheckSquare, label: 'My Approvals' },
      { to: '/requests/reports', icon: BarChart3Icon, label: 'Reports & Audit' },
    ],
  },
  {
    label: 'Inventory',
    icon: PackageIcon,
    items: [
      // Inbound workflow
      { to: '/weigh-bridge', icon: Scale, label: 'Weigh Bridge' },
      { to: '/inbound-transport', icon: Truck, label: 'Inbound Transport Costs' },
      { to: '/goods-received', icon: PackageCheck, label: 'Goods Received (GRN)' },
      { to: '/warehouse', icon: PackageIcon2, label: 'RM Warehouse' },
      { to: '/stock-take', icon: ClipboardList, label: 'Stock Take' },
      { to: '/material-transfer', icon: ArrowRightLeft, label: 'Material Transfer' },
      // Analytics
      { to: '/rm-stock-dashboard', icon: LayoutDashboard, label: 'Stock Dashboard (DRS)' },
      { to: '/reports/bulk-rm-position', icon: ClipboardList, label: 'Bulk RM Position' },
    ],
  },
  {
    label: 'Production',
    icon: Factory,
    items: [
      // Planning
      { to: '/formulations', icon: Beaker, label: 'Formulations (BOM)' },
      { to: '/production-notices', icon: FileText, label: 'Formulas' },
      { to: '/production-planning', icon: ClipboardList, label: 'Production Planning' },
      // Execution
      { to: '/production-orders', icon: Factory, label: 'Production Orders' },
      { to: '/reports/bulk-rm-position', icon: Factory, label: 'RM & Manufacturing' },
      { to: '/production-control', icon: ClipboardCheck, label: 'Production Control Centre' },
      { to: '/incoming-materials', icon: ArrowRightLeft, label: 'Incoming Materials' },
      { to: '/macropack', icon: Beaker, label: 'Macropack Manufacturing' },
      { to: '/production-warehouse', icon: Boxes, label: 'Production Warehouse (PD)' },
      { to: '/finished-goods', icon: Boxes, label: 'Finished Goods' },
      // Reporting
      { to: '/production-efficiency', icon: Gauge, label: 'Efficiency Dashboard' },
    ],
  },
  {
    label: 'Warehouse & Dispatch',
    icon: WarehouseIcon,
    items: [
      { to: '/finished-goods', icon: WarehouseIcon, label: 'Finished Goods Warehouse' },
      { to: '/branch-ordering', icon: ClipboardList, label: 'Branch Ordering' },
      { to: '/dispatch', icon: Truck, label: 'Dispatch Orders' },
      { to: '/fleet', icon: Truck, label: 'Fleet & Transport' },
      { to: '/reports/logistics-stock-movement', icon: BarChart3Icon, label: 'Stock Movement (Date/Batch)' },
    ],
  },
  {
    label: 'Chicks',
    icon: Truck,
    items: [
      { to: '/chick', icon: LayoutDashboard, label: 'Chick Hub' },
      // Procurement workflow
      { to: '/chick/purchase-orders', icon: FileText, label: 'Purchase Orders' },
      { to: '/chick/night-intake', icon: Activity, label: 'Night Intake' },
      { to: '/chick/delivery-declaration', icon: PackageCheck, label: 'Delivery Declaration' },
      { to: '/chick/invoice-capture', icon: DollarSign, label: 'Invoice Capture' },
      // Distribution
      { to: '/chick-distribution', icon: Truck, label: 'Chick Distribution' },
    ],
  },
  {
    label: 'Customer Management',
    icon: Users,
    items: [
      { to: '/quotations', icon: FileText, label: 'Quotations' },
      { to: '/crm', icon: Users, label: 'CRM & Customers' },
    ],
  },
  {
    label: 'Reports',
    icon: BarChart3Icon,
    items: [
      // Financial
      { to: '/reports/gross-margin', icon: TrendingUp, label: 'Gross Margin' },
      { to: '/reports/labour', icon: DollarSign, label: 'Labour Cost' },
      // Operational
      { to: '/production-report', icon: BarChart3Icon2, label: 'Production' },
      { to: '/daily-production-report', icon: ClipboardType, label: 'Daily Production Declaration' },
      { to: '/reports/macropack-reconciliation', icon: ClipboardCheck, label: 'Macropack Reconciliation' },
      { to: '/reports/process-loss', icon: BarChart3Icon2, label: 'Process Loss & Yield' },
      { to: '/reports/raw-materials', icon: PackageIcon2, label: 'Raw Materials' },
      { to: '/reports/intake-movement', icon: Scale, label: 'Intake & Movement' },
      { to: '/reports/stock-movement-drs', icon: ArrowRightLeft, label: 'Stock In/Out (DRS)' },
      { to: '/reports/bulk-rm-position', icon: ClipboardList, label: 'Bulk RM Position' },
      // Reconciliation
      { to: '/reconciliation', icon: FileCheck, label: 'Reconciliation' },
      { to: '/reports/rm-reconciliation', icon: PackageIcon2, label: 'RM Reconciliation' },
      { to: '/reports/sold-tonnage', icon: BarChart3Icon2, label: 'Sold Tonnage' },
      { to: '/admin/sync-log', icon: Activity, label: 'Sage Sync Log' },
      { to: '/plant-integrations', icon: Waypoints, label: 'Automation & Integrations' },
      { to: '/management-reporting', icon: Calendar, label: 'Scheduled Reporting' },
      { to: '/reports', icon: FileText, label: 'All Reports' },
    ],
  },
  {
    label: 'Payroll',
    icon: DollarSign,
    items: [
      { to: '/payroll/workers', icon: Users, label: 'Temporary Workers' },
      { to: '/payroll/attendance', icon: Clock, label: 'Attendance' },
      { to: '/payroll/processing', icon: DollarSign, label: 'Payroll Processing' },
      { to: '/payroll/history', icon: History, label: 'Payment History' },
    ],
  },
  {
    label: 'Maintenance',
    icon: Wrench,
    items: [
      { to: '/maintenance', icon: Wrench, label: 'Maintenance Overview' },
      { to: '/maintenance-procurement', icon: ClipboardList, label: 'Procurement' },
      { to: '/maintenance-schedules', icon: Calendar, label: 'PM Schedules' },
      { to: '/maintenance-work-orders', icon: Wrench, label: 'Work Orders' },
      { to: '/spare-parts', icon: PackagePlus, label: 'Spares Inventory' },
      { to: '/maintenance-transactions', icon: ArrowRightLeft, label: 'Issue/Receive' },
      { to: '/maintenance-low-stock', icon: AlertTriangle, label: 'Low Stock' },
    ],
  },
  {
    label: 'Administration',
    icon: Shield,
    items: [
      { to: '/admin/users', icon: Users, label: 'User Management' },
      { to: '/admin/users?tab=access_logs', icon: Clock, label: 'System Access Logs' },
      { to: '/settings', icon: Settings, label: 'Settings' },
    ],
  },
];

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
  mobileMenuOpen?: boolean;
  onMobileMenuClose?: () => void;
}

export default function Sidebar({ collapsed, onToggle, mobileMenuOpen, onMobileMenuClose }: SidebarProps) {
  const { signOut } = useAuth();
  const location = useLocation();
  const [query, setQuery] = useState('');
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);

  const toggleGroup = (label: string) => {
    setExpandedGroup((prev) => (prev === label ? null : label));
  };

  const { profile, signOut: doSignOut } = useAuth() as any;

  const normalizedQuery = query.trim().toLowerCase();
  const showProductionNotices = canAccessProductionNotices(profile);
  const visibleGroups = useMemo(() => {
    const allowedGroups = navGroups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          if (item.to === '/production-notices' && !showProductionNotices) return false;
          return canAccessPath(profile?.role, item.to, profile);
        }),
      }))
      .filter((group) => group.items.length > 0);

    // Hide any secondary group whose ONLY accessible item(s) already exist inside a larger primary group
    // (e.g. prevents Production Officer from seeing "Warehouse & Dispatch" solely for /finished-goods,
    // and prevents Logistics from seeing "Production" solely for /finished-goods).
    const groups = allowedGroups.filter((group) => {
      const groupPaths = new Set(group.items.map((i) => i.to));
      const fullySubsumedByLargerGroup = allowedGroups.some(
        (other) =>
          other.label !== group.label &&
          other.items.length > group.items.length &&
          Array.from(groupPaths).every((p) => other.items.some((oi) => oi.to === p))
      );
      return !fullySubsumedByLargerGroup;
    });

    if (!normalizedQuery) return groups;
    return groups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => item.label.toLowerCase().includes(normalizedQuery)),
      }))
      .filter((group) => group.items.length > 0);
  }, [normalizedQuery, showProductionNotices, profile]);
  const initials = (profile?.full_name || profile?.email || 'U').split(' ').map((s: string) => s[0]).join('').slice(0, 2).toUpperCase();

  return (
    <aside
      className={`fixed left-0 top-0 h-full bg-gradient-to-b from-[#081521] via-[#0b1c2c] to-[#0c2233] text-white z-50 border-r border-white/[0.06] shadow-xl transition-all duration-300 flex flex-col ${
        collapsed ? 'w-[68px]' : 'w-[248px]'
      } ${
        mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
      } lg:translate-x-0`}
    >
      <div className="flex items-center gap-3 px-4 pt-5 pb-4 flex-shrink-0">
        <div className="w-9 h-9 bg-gradient-to-br from-[#00e0b5] to-[#00a888] rounded-xl flex items-center justify-center flex-shrink-0 shadow-md shadow-[#00d4aa]/20">
          <div className="w-[17px] h-[17px] border-2 border-white rounded-sm" />
        </div>
        {!collapsed && (
          <div className="leading-tight overflow-hidden">
            <h1 className="text-[15px] font-bold tracking-tight text-white">PlantControl</h1>
            <p className="text-[10px] font-semibold text-[#00d4aa]/80 uppercase tracking-[0.14em] mt-0.5">Operations ERP</p>
          </div>
        )}
      </div>

      {!collapsed && (
        <div className="px-3.5 pb-3">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-white/35" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Jump to module..."
              className="w-full pl-8 pr-3 py-2 rounded-lg border border-white/10 bg-white/[0.05] text-[12px] text-white/90 placeholder:text-white/35 focus:outline-none focus:ring-1 focus:ring-[#00d4aa]/50 focus:border-[#00d4aa]/50 focus:bg-white/[0.08] transition-colors"
            />
          </div>
        </div>
      )}

      <nav className="flex-1 px-3 py-1.5 overflow-y-auto scrollbar-thin">
        {canAccessPath(profile?.role, '/', profile) && (
          <NavLink
            to="/"
            end
            onClick={onMobileMenuClose}
            className={({ isActive }) =>
              `flex items-center gap-2.5 px-3 py-2 mb-1 rounded-lg text-[13.5px] transition-all ${
                isActive
                  ? 'bg-[#00d4aa]/15 text-white font-semibold ring-1 ring-inset ring-[#00d4aa]/30'
                  : 'text-white/80 hover:text-white hover:bg-white/[0.05]'
              }`
            }
          >
            {({ isActive }) => (
              <>
                <LayoutDashboard className={`w-4 h-4 flex-shrink-0 ${isActive ? 'text-[#00d4aa]' : 'text-white/50'}`} />
                {!collapsed && <span className="truncate">Dashboard</span>}
              </>
            )}
          </NavLink>
        )}

        {/* Grouped Navigation */}
        {visibleGroups.map((group) => {
          const GroupIcon = group.icon;
          const containsActive = group.items.some((item) =>
            item.to === '/requests'
              ? location.pathname === '/requests' || location.pathname.startsWith('/requests/')
              : location.pathname === item.to
          );
          const isExpanded = normalizedQuery ? true : expandedGroup === group.label || containsActive;
          return (
            <div key={group.label} className="mt-2.5">
              {!collapsed && (
                <button
                  type="button"
                  onClick={() => toggleGroup(group.label)}
                  className={`flex items-center justify-between w-full px-2.5 py-1.5 mb-1 rounded-md text-[11px] uppercase tracking-[0.08em] font-bold transition-colors ${
                    containsActive
                      ? 'text-[#00d4aa] bg-white/[0.03]'
                      : 'text-white/45 hover:text-white/75 hover:bg-white/[0.03]'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <GroupIcon className="w-3.5 h-3.5 shrink-0 opacity-80" />
                    <span className="truncate">{group.label}</span>
                  </span>
                  <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`} />
                </button>
              )}
              {collapsed && <div className="h-px bg-white/10 my-2" />}
              {isExpanded && !collapsed && (
                <div className="space-y-0.5 pl-1">
                  {group.items.map((item) => {
                    const ItemIcon = item.icon;
                    return (
                      <NavLink
                        key={item.to}
                        to={item.to}
                        end={item.to === '/requests' || item.to === '/'}
                        onClick={onMobileMenuClose}
                        className={({ isActive }) =>
                          `flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] transition-all ${
                            isActive
                              ? 'bg-[#00d4aa]/15 text-white font-semibold ring-1 ring-inset ring-[#00d4aa]/25 shadow-2xs'
                              : 'text-white/70 hover:text-white hover:bg-white/[0.05]'
                          }`
                        }
                      >
                        {({ isActive }) => (
                          <>
                            <ItemIcon className={`w-3.5 h-3.5 flex-shrink-0 ${isActive ? 'text-[#00d4aa]' : 'text-white/45'}`} />
                            <span className="truncate">{item.label}</span>
                          </>
                        )}
                      </NavLink>
                    );
                  })}
                </div>
              )}
              {isExpanded && collapsed && (
                <div className="space-y-0.5">
                  {group.items.map((item) => (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.to === '/requests' || item.to === '/'}
                      onClick={onMobileMenuClose}
                      title={item.label}
                      className={({ isActive }) =>
                        `flex items-center justify-center px-2 py-2 rounded-lg transition-colors ${
                          isActive ? 'bg-[#00d4aa]/15 text-[#00d4aa]' : 'text-white/50 hover:text-white/80 hover:bg-white/[0.05]'
                        }`
                      }
                    >
                      <item.icon className="w-4 h-4" />
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* User profile + sign out */}
      <div className="p-3 border-t border-white/[0.08] bg-black/15 flex-shrink-0">
        {!collapsed ? (
          <div className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-white/[0.04] border border-white/[0.06]">
            <div className="w-8 h-8 bg-[#00d4aa]/20 ring-1 ring-[#00d4aa]/30 rounded-lg flex items-center justify-center text-[12px] font-bold text-[#00d4aa] flex-shrink-0">
              {initials}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-[12.5px] font-semibold text-white truncate">{profile?.full_name || profile?.email || 'User'}</p>
              <p className="text-[10.5px] text-white/55 capitalize truncate">{(profile?.role || 'Operator').replace(/_/g, ' ')}</p>
            </div>
            <button
              onClick={doSignOut || signOut}
              title="Sign out"
              className="p-1.5 rounded-lg text-white/40 hover:text-rose-300 hover:bg-rose-500/15 transition-colors flex-shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <div className="w-8 h-8 bg-[#00d4aa]/20 ring-1 ring-[#00d4aa]/30 rounded-lg flex items-center justify-center text-[11px] font-bold text-[#00d4aa]">
              {initials}
            </div>
            <button
              onClick={doSignOut || signOut}
              title="Sign out"
              className="p-1.5 rounded-lg text-white/40 hover:text-rose-300 hover:bg-rose-500/15 transition-colors"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        )}
        <button
          onClick={onToggle}
          className="hidden lg:flex items-center justify-center w-full py-1.5 mt-1.5 rounded-lg text-white/35 hover:text-white/80 hover:bg-white/[0.05] transition-all"
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
        </button>
      </div>
    </aside>
  );
}
