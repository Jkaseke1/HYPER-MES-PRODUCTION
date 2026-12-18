-- Support personal Usernames on shared-email Merchandiser accounts
-- Each merchandiser signs up with the shared Hyperfeeds team email + a unique Username
-- (mapped internally via email+username@domain) so Finance & CRM track who did what.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_unique
  ON public.profiles (lower(username))
  WHERE username IS NOT NULL AND btrim(username) <> '';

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
  'merchandiser',
  'Merchandiser',
  'Field Merchandiser: Customer CRM & Official Hyperfeeds Quotations (shared email + personal username).',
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
  'sales.view', 'sales.create', 'sales.edit'
)
WHERE r.code = 'merchandiser'
ON CONFLICT DO NOTHING;
