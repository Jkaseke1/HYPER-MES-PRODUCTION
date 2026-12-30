export type MesRole = string | null | undefined;

const fullAccessRoles = new Set(['admin', 'md']);
const adminOnlyPaths: string[] = [];

const rolePaths: Record<string, string[]> = {
  weighbridge: ['/weigh-bridge', '/goods-received', '/material-transfer', '/warehouse', '/reports/intake-movement', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position'],
  weigh_bridge: ['/weigh-bridge', '/reports/intake-movement', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position'],
  production_receiver: ['/incoming-materials', '/production-warehouse', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position'],
  warehouse_clerk: ['/weigh-bridge', '/goods-received', '/material-transfer', '/warehouse', '/reports/intake-movement', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position'],
  raw_material_manager: ['/weigh-bridge', '/goods-received', '/quality-inspection', '/warehouse', '/stock-take', '/material-transfer', '/rm-stock-dashboard', '/rm-receipts-matrix', '/rm-issues-matrix', '/rm-history', '/rm-prices', '/inbound-transport', '/reports/intake-movement', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position'],
  warehouse_manager: ['/goods-received', '/quality-inspection', '/warehouse', '/stock-take', '/material-transfer', '/rm-stock-dashboard', '/rm-receipts-matrix', '/rm-issues-matrix', '/rm-history', '/rm-prices', '/reports/intake-movement', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position'],
  production_manager: ['/weigh-bridge', '/goods-received', '/formulations', '/production-planning', '/production-orders', '/production-costs', '/production-control', '/incoming-materials', '/production-warehouse', '/macropack', '/finished-goods', '/branch-ordering', '/shift-reports', '/daily-production-report', '/production-efficiency', '/production-report', '/reports/process-loss', '/reports/macropack-reconciliation', '/reports/sold-tonnage', '/reports/intake-movement', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position'],
  production_officer: ['/formulations', '/production-planning', '/production-orders', '/production-control', '/incoming-materials', '/production-warehouse', '/macropack', '/finished-goods', '/shift-reports', '/daily-production-report', '/production-efficiency', '/production-report', '/reports/process-loss', '/reports/macropack-reconciliation'],
  supervisor: ['/formulations', '/production-planning', '/production-orders', '/production-control', '/incoming-materials', '/production-warehouse', '/macropack', '/finished-goods', '/shift-reports', '/daily-production-report', '/production-efficiency', '/production-report', '/reports/process-loss', '/reports/macropack-reconciliation', '/reports/sold-tonnage', '/reports/intake-movement', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position'],
  operator: ['/formulations', '/production-planning', '/production-orders', '/production-control', '/incoming-materials', '/production-warehouse', '/macropack', '/finished-goods', '/shift-reports', '/daily-production-report', '/production-efficiency', '/production-report', '/reports/process-loss', '/reports/macropack-reconciliation', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position'],
  logistics: ['/dispatch', '/branch-ordering', '/finished-goods', '/dispatch-planning', '/fleet', '/reports/sold-tonnage', '/reports/intake-movement', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/crm', '/quotations'],
  merchandiser: ['/quotations'],
  sales_rep: ['/quotations', '/crm'],
  sales_manager: ['/quotations', '/crm', '/reports/sold-tonnage'],
  finance: ['/quotations', '/crm', '/weigh-bridge', '/goods-received', '/quality-inspection', '/warehouse', '/stock-take', '/material-transfer', '/rm-stock-dashboard', '/rm-receipts-matrix', '/rm-issues-matrix', '/rm-history', '/rm-prices', '/production-costs', '/formulations', '/production-orders', '/production-control', '/incoming-materials', '/production-warehouse', '/finished-goods', '/branch-ordering', '/reports/gross-margin', '/production-report', '/daily-production-report', '/reports/process-loss', '/reports/macropack-reconciliation', '/reports/rm-reconciliation', '/reports/sold-tonnage', '/reports/intake-movement', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position', '/reconciliation'],
  finance_viewer: ['/quotations', '/weigh-bridge', '/goods-received', '/quality-inspection', '/warehouse', '/stock-take', '/material-transfer', '/rm-stock-dashboard', '/rm-receipts-matrix', '/rm-issues-matrix', '/rm-history', '/rm-prices', '/production-costs', '/formulations', '/production-orders', '/production-control', '/incoming-materials', '/production-warehouse', '/finished-goods', '/reports/gross-margin', '/production-report', '/daily-production-report', '/reports/process-loss', '/reports/macropack-reconciliation', '/reports/rm-reconciliation', '/reports/intake-movement', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position', '/reconciliation'],
  accountant: ['/quotations', '/goods-received', '/stock-take', '/production-costs', '/formulations', '/production-orders', '/production-control', '/incoming-materials', '/production-warehouse', '/finished-goods', '/reports/gross-margin', '/production-report', '/daily-production-report', '/reports/process-loss', '/reports/macropack-reconciliation', '/reports/rm-reconciliation', '/reports/sold-tonnage', '/reports/intake-movement', '/reports/stock-movement-drs', '/reports/logistics-stock-movement', '/reports/bulk-rm-position', '/reconciliation'],
  maintenance_tech: ['/maintenance', '/maintenance-procurement', '/maintenance-work-orders', '/maintenance-schedules', '/spare-parts', '/maintenance-transactions', '/maintenance-low-stock'],
  maintenance: ['/maintenance', '/maintenance-procurement', '/maintenance-work-orders', '/maintenance-schedules', '/spare-parts', '/maintenance-transactions', '/maintenance-low-stock'],
  hr: ['/'],
  department_manager: ['/'],
  procurement: ['/maintenance-procurement'],
};

const roleLandingPaths: Record<string, string> = {
  weighbridge: '/weigh-bridge', weigh_bridge: '/weigh-bridge', production_receiver: '/incoming-materials', warehouse_clerk: '/goods-received', raw_material_manager: '/warehouse', warehouse_manager: '/warehouse', production_manager: '/production-orders', production_officer: '/production-orders', supervisor: '/production-orders', operator: '/production-orders', logistics: '/dispatch', merchandiser: '/quotations', sales_rep: '/quotations', sales_manager: '/crm', finance: '/goods-received', finance_viewer: '/goods-received', accountant: '/goods-received', maintenance_tech: '/maintenance', maintenance: '/maintenance', hr: '/', department_manager: '/', procurement: '/maintenance-procurement',
};

export function isFullAccessRole(role: MesRole): boolean {
  return fullAccessRoles.has(role ?? '');
}

export function defaultPathForRole(role: MesRole): string {
  return roleLandingPaths[role ?? ''] ?? '/';
}

export interface AccessProfile {
  role?: MesRole;
  email?: string | null;
  full_name?: string | null;
}

const INVENTORY_SECTION_PATHS = [
  '/weigh-bridge',
  '/inbound-transport',
  '/goods-received',
  '/quality-inspection',
  '/warehouse',
  '/raw-materials',
  '/stock-take',
  '/material-transfer',
  '/rm-stock-dashboard',
  '/rm-receipts-matrix',
  '/rm-issues-matrix',
  '/rm-history',
  '/rm-prices',
  '/production-costs',
  '/reports/bulk-rm-position',
  '/reports/intake-movement',
  '/reports/stock-movement-drs',
  '/reports/logistics-stock-movement',
];

const WAREHOUSE_DISPATCH_SECTION_PATHS = [
  '/finished-goods',
  '/branch-ordering',
  '/dispatch',
  '/dispatch-planning',
  '/fleet',
  '/reports/logistics-stock-movement',
];

const MATERIAL_TRANSFER_CREATOR_ROLES = new Set([
  'admin',
  'md',
  'production_manager',
  'supervisor',
  'warehouse_manager',
  'warehouse_clerk',
  'raw_material_manager',
  'rm_manager',
  'logistics',
  'weighbridge',
]);

export function isMatthewJongaInventoryUser(profile?: AccessProfile | null): boolean {
  const email = String(profile?.email || '').trim().toLowerCase();
  const fullName = String(profile?.full_name || '').trim().toLowerCase();
  if (email === 'accounts05@hyperfeeds.co.zw') {
    return true;
  }
  if (fullName.includes('matthew') && fullName.includes('jonga')) {
    return true;
  }
  return false;
}

export function canCreateMaterialTransfer(profile?: AccessProfile | null): boolean {
  const role = String(profile?.role || '').trim().toLowerCase();
  return MATERIAL_TRANSFER_CREATOR_ROLES.has(role) || isMatthewJongaInventoryUser(profile);
}

export function canAccessProductionNotices(profile?: AccessProfile | null): boolean {
  const role = String(profile?.role || '').trim().toLowerCase();
  const email = String(profile?.email || '').trim().toLowerCase();
  const fullName = String(profile?.full_name || '').trim().toLowerCase();
  if (role === 'admin' || role === 'administrator' || role === 'md' || role === 'managing_director') {
    return true;
  }
  if (email.includes('jonga') || email.includes('matthew') || fullName.includes('matthew') || fullName.includes('jonga')) {
    return true;
  }
  return false;
}

export function canAccessRequestsHub(profile?: AccessProfile | null): boolean {
  const role = String(profile?.role || '').trim().toLowerCase();
  if (role === 'admin' || role === 'administrator') {
    return true;
  }
  if (isMatthewJongaInventoryUser(profile)) {
    return true;
  }
  return false;
}

export function canAccessPath(role: MesRole, path: string, profile?: AccessProfile | null): boolean {
  const cleanPath = path.split('?')[0];
  // Requests & Approvals is strictly restricted to Admin and Matthew Jonga only.
  if (cleanPath === '/requests' || cleanPath.startsWith('/requests/')) {
    return canAccessRequestsHub(profile ? { ...profile, role: profile.role ?? role } : { role });
  }
  // Dashboard access never implies access to any other module; merchandisers go straight to Quotations.
  if (cleanPath === '/') return String(role || '').toLowerCase() !== 'merchandiser';
  if (cleanPath === '/production-notices' || cleanPath.startsWith('/production-notices/')) {
    return canAccessProductionNotices(profile ? { ...profile, role: profile.role ?? role } : { role });
  }
  if (adminOnlyPaths.some((adminPath) => cleanPath === adminPath || cleanPath.startsWith(`${adminPath}/`))) {
    return role === 'admin';
  }
  if (isFullAccessRole(role)) return true;
  if (
    isMatthewJongaInventoryUser(profile) &&
    [...INVENTORY_SECTION_PATHS, ...WAREHOUSE_DISPATCH_SECTION_PATHS].some(
      (allowedPath) => cleanPath === allowedPath || cleanPath.startsWith(`${allowedPath}/`)
    )
  ) {
    return true;
  }
  const allowedPaths = rolePaths[role ?? ''];

  // Unknown legacy roles retain the dashboard until their role is assigned.
  if (!allowedPaths) return cleanPath === '/';

  return allowedPaths.some((allowedPath) => cleanPath === allowedPath || cleanPath.startsWith(`${allowedPath}/`));
}
