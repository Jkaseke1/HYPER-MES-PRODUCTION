import { NavLink, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  Factory,
  Package,
  Store,
  Users,
  Menu,
  Boxes,
  Scale,
} from 'lucide-react';
import { canAccessPath } from '../../lib/roleAccess';

interface MobileBottomNavProps {
  role?: string | null;
  onOpenMenu: () => void;
}

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  matchPrefixes?: string[];
}

const CANDIDATE_TABS: NavItem[] = [
  { to: '/', label: 'Home', icon: LayoutDashboard },
  {
    to: '/production-orders',
    label: 'Production',
    icon: Factory,
    matchPrefixes: ['/production-orders', '/production-planning', '/production-control', '/production-notices', '/formulations'],
  },
  {
    to: '/finished-goods',
    label: 'FG / DEB',
    icon: Package,
    matchPrefixes: ['/finished-goods', '/production-warehouse', '/incoming-materials'],
  },
  {
    to: '/warehouse',
    label: 'RM Stock',
    icon: Boxes,
    matchPrefixes: ['/warehouse', '/goods-received', '/material-transfer', '/stock-take'],
  },
  {
    to: '/weigh-bridge',
    label: 'Weigh',
    icon: Scale,
    matchPrefixes: ['/weigh-bridge'],
  },
  {
    to: '/branch-ordering',
    label: 'Branches',
    icon: Store,
    matchPrefixes: ['/branch-ordering', '/dispatch'],
  },
  {
    to: '/crm',
    label: 'CRM',
    icon: Users,
    matchPrefixes: ['/crm'],
  },
];

export default function MobileBottomNav({ role, onOpenMenu }: MobileBottomNavProps) {
  const location = useLocation();

  // Pick up to 4 role-accessible primary tabs (+ the "Menu" button = 5 clean native tabs)
  const visibleTabs = CANDIDATE_TABS
    .filter((item) => canAccessPath(role, item.to))
    .slice(0, 4);

  const isTabActive = (item: NavItem) => {
    if (item.to === '/') return location.pathname === '/';
    if (location.pathname === item.to) return true;
    return Boolean(item.matchPrefixes?.some((p) => location.pathname.startsWith(p)));
  };

  return (
    <nav
      aria-label="Mobile navigation"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200/90 bg-white/95 backdrop-blur-md shadow-[0_-4px_20px_rgba(15,23,42,0.06)] lg:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div className="mx-auto flex h-16 max-w-lg items-center justify-around px-1">
        {visibleTabs.map((item) => {
          const Icon = item.icon;
          const active = isTabActive(item);
          return (
            <NavLink
              key={item.to}
              to={item.to}
              className={`flex min-w-[58px] flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1.5 transition-colors ${
                active
                  ? 'text-teal-700'
                  : 'text-slate-500 active:bg-slate-100 hover:text-slate-800'
              }`}
            >
              <span
                className={`flex h-7 w-11 items-center justify-center rounded-full transition-colors ${
                  active ? 'bg-teal-50 text-teal-700' : ''
                }`}
              >
                <Icon className="h-[18px] w-[18px]" strokeWidth={active ? 2.4 : 2} />
              </span>
              <span className={`text-[10px] leading-tight ${active ? 'font-bold text-teal-800' : 'font-medium'}`}>
                {item.label}
              </span>
            </NavLink>
          );
        })}

        <button
          type="button"
          onClick={onOpenMenu}
          className="flex min-w-[58px] flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1.5 text-slate-500 transition-colors active:bg-slate-100 hover:text-slate-800"
          aria-label="Open all modules"
        >
          <span className="flex h-7 w-11 items-center justify-center rounded-full">
            <Menu className="h-[18px] w-[18px]" strokeWidth={2} />
          </span>
          <span className="text-[10px] font-medium leading-tight">Menu</span>
        </button>
      </div>
    </nav>
  );
}
