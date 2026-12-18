-- Production Officer (Subordinates of Production Manager)
-- Full Production & Manufacturing rights (planning, production orders, manufacturing,
-- production warehouse, macropack manufacturing, shift/production reports),
-- with NO access to Formulations (BOMs) and NO access to Production Notices.

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_role_check CHECK (role IN (
    'admin', 'administrator', 'md', 'managing_director',
    'production_manager', 'production_officer', 'supervisor', 'operator',
    'warehouse_manager', 'warehouse_clerk', 'raw_material_manager', 'rm_manager',
    'finance', 'finance_viewer', 'accountant', 'logistics',
    'sales_manager', 'sales_rep', 'merchandiser',
    'weighbridge', 'weigh_bridge', 'procurement', 'quality_controller',
    'maintenance_tech', 'chick_manager', 'driver', 'branch_manager',
    'production_receiver', 'viewer'
  ));

INSERT INTO public.roles (code, name, description, is_system, is_active)
VALUES (
  'production_officer',
  'Production Officer',
  'Subordinates of the Production Manager: full Production & Manufacturing rights (planning, orders, manufacturing, PD warehouse, macropacks, reports) without Formulations or Production Notices.',
  true,
  true
)
ON CONFLICT (code) DO UPDATE
SET name = EXCLUDED.name,
    description = EXCLUDED.description,
    is_active = true,
    updated_at = now();

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN (
  'dashboard.view',
  'raw_materials.view',
  'planning.view', 'planning.create', 'planning.edit',
  'production.view', 'production.create', 'production.edit', 'production.start', 'production.complete',
  'warehouse.view',
  'reports.view'
)
WHERE r.code = 'production_officer'
ON CONFLICT DO NOTHING;
