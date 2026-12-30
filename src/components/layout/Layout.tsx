import { useState, useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import Header from './Header';
import MobileBottomNav from './MobileBottomNav';
import OfflineBanner from '../ui/OfflineBanner';

import { useAuth } from '../../context/AuthContext';
import { logUserAccess } from '../../lib/userAccessLogger';

const pageTitles: Record<string, string> = {
  '/': 'Dashboard',
  '/sales-orders': 'Sales Orders',
  '/formulations': 'Formulations & BOM',
  '/production-planning': 'Production Planning',
  '/raw-materials': 'Raw Materials',
  '/goods-received': 'Goods Received',
  '/quality-inspection': 'Quality Inspection',
  '/material-transfer': 'Material Transfer',
  '/rm-prices': 'Raw Material Prices',
  '/production-costs': 'Production Costs & Product Costing',
  '/production-orders': 'Production Orders',
  '/production-notices': 'Production Notice',
  '/incoming-materials': 'Incoming Materials (RM → PD)',
  '/production-warehouse': 'Production Warehouse (PD · WH 19)',
  '/finished-goods': 'Finished Goods Warehouse',
  '/branch-ordering': 'Branch Ordering',
  '/crm': 'CRM & Sales',
  '/weigh-bridge': 'Weigh Bridge',
  '/stock-take': 'Stock Take',
  '/production-efficiency': 'Production Efficiency Dashboard',
  '/daily-production-report': 'Daily Production Reports',
  '/macropack': 'Macropack Manufacturing',
  '/warehouse': 'Warehouse Management',
  '/dispatch': 'Dispatch Management',
  '/reconciliation': 'Material Reconciliation',
  '/reports/rm-reconciliation': 'Monthly RM Reconciliation',
  '/reports/gross-margin': 'Gross Margin Report',
  '/reports/process-loss': 'Process Loss & Yield Report',
  '/chick': 'Chick Management',
  '/chick-bookings': 'Chick Bookings',
  '/chick-distribution': 'Chick Distribution',
  '/reports': 'Reports & Analytics',
  '/production-report': 'Production Report',
  '/reports/intake-movement': 'Intake & Movement',
  '/reports/bulk-rm-position': 'Bulk RM Position',
  '/maintenance': 'Maintenance Overview',
  '/maintenance-work-orders': 'Maintenance Work Orders',
  '/maintenance-schedules': 'PM Schedules',
  '/spare-parts': 'Spare Parts',
  '/settings': 'Settings',
  '/admin/users': 'User Management',
  '/requests': 'Requests & Approvals',
  '/requests/new': 'New Operational Request',
  '/requests/my-requests': 'My Requests',
  '/requests/approvals': 'My Approvals Queue',
  '/requests/departments': 'Department Queues',
  '/requests/templates': 'Request Templates',
  '/requests/rules': 'Approval Rules',
  '/requests/reports': 'Requests Reports & Audit Trail',
};

export default function Layout() {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const location = useLocation();
  const { user, profile } = useAuth();

  const title =
    pageTitles[location.pathname] ||
    (location.pathname.startsWith('/requests/') ? 'Request Detail & Approval' : 'PlantControl');

  // Record user access log on page view
  useEffect(() => {
    if (user?.email) {
      logUserAccess({
        user_id: user.id,
        user_email: user.email,
        user_name: profile?.full_name || user.email.split('@')[0],
        role: profile?.role || 'user',
        event_type: 'page_view',
        module: title,
        action_details: `Accessed ${title} page (${location.pathname})`,
      });
    }
  }, [location.pathname, user, profile, title]);

  // Close mobile menu on route change
  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  // Close mobile menu on escape key
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, []);

  return (
    <div className="min-h-screen bg-[#f8fafc]">
      {/* Mobile overlay */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px] z-40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Sidebar - hidden on mobile, slide in when menu open */}
      <Sidebar
        collapsed={collapsed}
        onToggle={() => setCollapsed(!collapsed)}
        mobileMenuOpen={mobileMenuOpen}
        onMobileMenuClose={() => setMobileMenuOpen(false)}
      />

      {/* Main content */}
      <div
        className={`transition-all duration-300 ${
          collapsed ? 'lg:ml-[68px]' : 'lg:ml-[244px]'
        }`}
      >
        <OfflineBanner />
        <Header
          title={title}
          onMobileMenuToggle={() => setMobileMenuOpen(!mobileMenuOpen)}
        />
        <main className="px-4 py-6 pb-24 sm:px-7 lg:px-8 lg:pb-10">
          {profile?.role === 'md' && <div role="status" className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">Managing Director: read-only access</div>}
          <Outlet />
        </main>
      </div>

      {/* Native-style Mobile Bottom Tab Bar */}
      <MobileBottomNav
        role={profile?.role}
        onOpenMenu={() => setMobileMenuOpen(true)}
      />
    </div>
  );
}
