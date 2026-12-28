-- ============================================================================
-- PlantControl Requests & Approvals Platform
-- Migration: 20261228143000_requests_and_approvals_platform.sql
-- Scope: Additive schema, RBAC, workflow engine, immutable audit trail,
--        notifications, leave balance validation, fuel variance, Sage status
--        tracking (read-safe / no auto-posting), storage bucket & RLS.
-- ============================================================================

-- 1. Private helper schema for RLS-safe internal lookups
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

-- 2. Additive updates to public.profiles for departments & approval authority
-- Dynamically preserves any existing role values already present in LIVE profiles.
DO $$
DECLARE
  v_allowed text[];
BEGIN
  SELECT array_agg(DISTINCT r ORDER BY r)
  INTO v_allowed
  FROM (
    SELECT unnest(ARRAY[
      'admin','administrator','md','managing_director',
      'production_manager','production_officer','supervisor','operator',
      'warehouse_manager','warehouse_clerk','raw_material_manager','rm_manager',
      'finance','finance_viewer','accountant','logistics',
      'sales_manager','sales_rep','merchandiser',
      'weighbridge','weigh_bridge','procurement','quality_controller',
      'maintenance','maintenance_tech','chick_manager','driver','branch_manager',
      'production_receiver','viewer',
      'hr','department_manager'
    ]::text[]) AS r
    UNION
    SELECT role FROM public.profiles WHERE role IS NOT NULL
  ) all_roles;

  ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
  EXECUTE format(
    'ALTER TABLE public.profiles ADD CONSTRAINT profiles_role_check CHECK (role = ANY (%L::text[]))',
    v_allowed
  );
END $$;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS department text DEFAULT 'Operations',
  ADD COLUMN IF NOT EXISTS cost_centre text DEFAULT 'CC-OPS-001',
  ADD COLUMN IF NOT EXISTS approval_limit_usd numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS manager_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_department ON public.profiles(department);
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);

-- Set sensible baseline authority limits on existing admin/finance/manager profiles if still 0
UPDATE public.profiles SET approval_limit_usd = 1000000 WHERE role IN ('admin', 'administrator', 'md', 'managing_director') AND approval_limit_usd = 0;
UPDATE public.profiles SET approval_limit_usd = 25000   WHERE role IN ('finance', 'accountant') AND approval_limit_usd = 0;
UPDATE public.profiles SET approval_limit_usd = 5000    WHERE role IN ('department_manager', 'production_manager', 'warehouse_manager', 'procurement', 'hr', 'logistics', 'maintenance', 'sales_manager', 'branch_manager', 'raw_material_manager') AND approval_limit_usd = 0;
UPDATE public.profiles SET approval_limit_usd = 1500    WHERE role IN ('supervisor', 'maintenance_tech', 'production_officer') AND approval_limit_usd = 0;

-- 3. Seed missing operational roles & Requests/Approvals permissions
INSERT INTO public.roles (code, name, description, is_system, is_active) VALUES
  ('hr',                 'Human Resources',      'HR leave, employee records and HR approvals', true, true),
  ('logistics',          'Logistics & Fleet',    'Fleet, fuel, dispatch and transport approvals', true, true),
  ('maintenance',        'Maintenance Manager',  'Plant maintenance requests, work orders and spares', true, true),
  ('department_manager', 'Department Manager',   'Department head with team queue visibility and approval authority', true, true),
  ('accountant',         'Accountant',           'Finance review, GL validation and Sage reconciliation', true, true),
  ('raw_material_manager','Raw Material Manager','Raw materials intake, storage and transfers', true, true),
  ('production_receiver','Production Receiver',  'Production warehouse material receiving', true, true),
  ('weighbridge',        'Weighbridge Operator', 'Weighbridge ticketing and intake verification', true, true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.permissions (code, name, description, module) VALUES
  ('requests.view',                 'View Requests',                 'View own and permitted operational requests', 'requests'),
  ('requests.create',               'Create Requests',               'Create and submit operational requests', 'requests'),
  ('requests.approve',              'Approve Requests',              'Review, approve, reject or return assigned requests', 'requests'),
  ('requests.reassign',             'Reassign Approvals',            'Reassign approval steps to another approver', 'requests'),
  ('requests.view_all_departments', 'View All Department Queues',    'View requests across all company departments', 'requests'),
  ('requests.manage_templates',     'Manage Request Templates',      'Configure request templates and document requirements', 'requests'),
  ('requests.manage_rules',         'Manage Approval Rules',         'Configure routing rules, thresholds and authority matrix', 'requests'),
  ('requests.view_reports',         'View Requests Reports',         'Access operational request analytics, audit trail and exports', 'requests'),
  ('requests.manage_sage',          'Manage Sage Request Status',    'Update Sage references, payment status and resolve exceptions', 'requests')
ON CONFLICT (code) DO NOTHING;

-- Map permissions to roles (purely additive, preserves all existing role_permissions)
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON (
  (r.code IN ('admin', 'administrator', 'md', 'managing_director') AND p.module = 'requests')
  OR (r.code IN ('finance', 'accountant') AND p.code IN (
    'requests.view', 'requests.create', 'requests.approve', 'requests.reassign',
    'requests.view_all_departments', 'requests.view_reports', 'requests.manage_sage'
  ))
  OR (r.code = 'finance_viewer' AND p.code IN (
    'requests.view', 'requests.create', 'requests.view_all_departments', 'requests.view_reports'
  ))
  OR (r.code = 'hr' AND p.code IN (
    'requests.view', 'requests.create', 'requests.approve', 'requests.reassign',
    'requests.view_all_departments', 'requests.view_reports'
  ))
  OR (r.code IN ('department_manager', 'production_manager', 'maintenance', 'logistics', 'warehouse_manager', 'procurement', 'supervisor', 'sales_manager', 'branch_manager', 'raw_material_manager') AND p.code IN (
    'requests.view', 'requests.create', 'requests.approve', 'requests.reassign', 'requests.view_reports'
  ))
  OR (r.code IN ('operator', 'maintenance_tech', 'quality_controller', 'production_officer', 'production_receiver', 'warehouse_clerk', 'weighbridge', 'merchandiser', 'sales_rep', 'driver', 'chick_manager', 'viewer') AND p.code IN (
    'requests.view', 'requests.create'
  ))
)
ON CONFLICT DO NOTHING;

-- 4. Master Departments & Cost Centres
CREATE TABLE IF NOT EXISTS public.request_departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL UNIQUE,
  cost_centre text NOT NULL,
  default_gl_prefix text,
  manager_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Request Templates (configurable per request type)
CREATE TABLE IF NOT EXISTS public.request_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_type text NOT NULL UNIQUE CHECK (request_type IN ('leave', 'payment', 'fuel', 'maintenance', 'procurement', 'expense')),
  name text NOT NULL,
  description text NOT NULL,
  category text NOT NULL DEFAULT 'Operations',
  icon text NOT NULL DEFAULT 'FileText',
  default_sla_hours integer NOT NULL DEFAULT 48 CHECK (default_sla_hours > 0),
  requires_attachment boolean NOT NULL DEFAULT false,
  attachment_required_above_usd numeric(14,2),
  required_document_labels text[] NOT NULL DEFAULT '{}',
  sage_connected boolean NOT NULL DEFAULT false,
  default_currency text NOT NULL DEFAULT 'USD',
  field_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 6. Configurable Approval Rules Engine
CREATE TABLE IF NOT EXISTS public.request_approval_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text,
  request_type text NOT NULL CHECK (request_type IN ('leave', 'payment', 'fuel', 'maintenance', 'procurement', 'expense')),
  department text,               -- NULL means applies to all departments
  cost_centre text,              -- NULL means applies to all cost centres
  plant_area text,               -- NULL means applies to all plant areas
  requester_role text,           -- NULL means applies to all requester roles
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE SET NULL,
  min_amount_usd numeric(14,2) NOT NULL DEFAULT 0,
  max_amount_usd numeric(14,2),  -- NULL means unbounded
  priority_order integer NOT NULL DEFAULT 100,
  allow_self_approval boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  -- Ordered JSON array: [{ step_order, step_name, approver_role, approver_user_id, min_authority_limit_usd, sla_hours, escalation_role }]
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_request_approval_rules_lookup
  ON public.request_approval_rules (request_type, is_active, priority_order);

-- 7. Operational Request Sequence & Core Requests Table
CREATE SEQUENCE IF NOT EXISTS public.operational_request_number_seq START WITH 1001 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS public.operational_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number text NOT NULL UNIQUE,
  request_type text NOT NULL CHECK (request_type IN ('leave', 'payment', 'fuel', 'maintenance', 'procurement', 'expense')),
  template_id uuid REFERENCES public.request_templates(id) ON DELETE SET NULL,
  matched_rule_id uuid REFERENCES public.request_approval_rules(id) ON DELETE SET NULL,

  -- PlantControl Workflow Status (strictly separate from Sage status)
  status text NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft',
    'submitted',
    'under_review',
    'approved',
    'rejected',
    'returned_for_changes',
    'processing',
    'partially_completed',
    'completed',
    'cancelled'
  )),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'critical')),

  -- Core descriptive & organizational fields
  title text NOT NULL,
  description text,
  department text NOT NULL DEFAULT 'Operations',
  cost_centre text,
  plant_area text,
  gl_account text,
  branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,

  -- People
  requester_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  employee_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  employee_name text,
  handover_person_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,

  -- Financial / Quantitative summary
  amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  currency text NOT NULL DEFAULT 'USD',
  amount_usd numeric(14,2) NOT NULL DEFAULT 0 CHECK (amount_usd >= 0),
  quantity numeric(14,3),
  unit text,

  -- Dates & SLA
  required_by_date date,
  start_date date,
  end_date date,
  due_at timestamptz,
  submitted_at timestamptz,
  approved_at timestamptz,
  completed_at timestamptz,

  -- Current routing state
  current_step_order integer NOT NULL DEFAULT 0,
  total_steps integer NOT NULL DEFAULT 0,
  current_approver_role text,
  current_approver_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  rejection_reason text,
  return_reason text,

  -- Duplicate submission protection
  idempotency_key text,
  duplicate_fingerprint text,

  -- PlantControl Module Links
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE SET NULL,
  supplier_name text,
  machine_id uuid REFERENCES public.machines(id) ON DELETE SET NULL,
  linked_work_order_id uuid REFERENCES public.maintenance_work_orders(id) ON DELETE SET NULL,
  linked_po_id uuid REFERENCES public.purchase_orders(id) ON DELETE SET NULL,
  linked_grn_id uuid REFERENCES public.goods_received_notes(id) ON DELETE SET NULL,
  linked_production_order_id uuid REFERENCES public.production_orders(id) ON DELETE SET NULL,
  linked_dispatch_order_id uuid REFERENCES public.dispatch_orders(id) ON DELETE SET NULL,
  parent_request_id uuid REFERENCES public.operational_requests(id) ON DELETE SET NULL,

  -- Sage Integration Status (strictly separated from PlantControl workflow status; never auto-posted)
  sage_document_id text,
  sage_transaction_type text,
  sage_supplier_code text,
  sage_supplier_name text,
  sage_amount numeric(14,2),
  sage_currency text,
  sage_posting_status text NOT NULL DEFAULT 'not_applicable' CHECK (sage_posting_status IN (
    'not_applicable',
    'not_ready',
    'pending_review',
    'queued',
    'posted',
    'failed',
    'exception'
  )),
  sage_payment_status text NOT NULL DEFAULT 'not_applicable' CHECK (sage_payment_status IN (
    'not_applicable',
    'unpaid',
    'scheduled',
    'processing',
    'partially_paid',
    'paid',
    'failed',
    'cancelled'
  )),
  sage_last_sync_at timestamptz,
  sage_error_message text,

  -- Type-specific structured details (leave, payment, fuel, maintenance, procurement, expense)
  details jsonb NOT NULL DEFAULT '{}'::jsonb,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_operational_requests_idempotency_key
  ON public.operational_requests (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_operational_requests_requester ON public.operational_requests (requester_id, status);
CREATE INDEX IF NOT EXISTS idx_operational_requests_type_status ON public.operational_requests (request_type, status);
CREATE INDEX IF NOT EXISTS idx_operational_requests_dept_status ON public.operational_requests (department, status);
CREATE INDEX IF NOT EXISTS idx_operational_requests_approver ON public.operational_requests (current_approver_role, current_approver_id, status);
CREATE INDEX IF NOT EXISTS idx_operational_requests_due ON public.operational_requests (due_at) WHERE status IN ('submitted', 'under_review', 'processing');
CREATE INDEX IF NOT EXISTS idx_operational_requests_sage ON public.operational_requests (sage_posting_status, sage_payment_status);
CREATE INDEX IF NOT EXISTS idx_operational_requests_fingerprint ON public.operational_requests (requester_id, duplicate_fingerprint) WHERE status NOT IN ('cancelled', 'rejected');
CREATE INDEX IF NOT EXISTS idx_operational_requests_supplier ON public.operational_requests (supplier_id);
CREATE INDEX IF NOT EXISTS idx_operational_requests_machine ON public.operational_requests (machine_id);
CREATE INDEX IF NOT EXISTS idx_operational_requests_created_at ON public.operational_requests (created_at DESC);

-- Auto-assign request_number and updated_at
CREATE OR REPLACE FUNCTION public.trg_operational_requests_defaults()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.request_number IS NULL OR btrim(NEW.request_number) = '' THEN
    NEW.request_number := 'REQ-' || to_char(now(), 'YYYY') || '-' ||
      lpad(nextval('public.operational_request_number_seq')::text, 5, '0');
  END IF;
  IF NEW.amount_usd IS NULL OR NEW.amount_usd = 0 THEN
    NEW.amount_usd := COALESCE(NEW.amount, 0);
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_operational_requests_before_write ON public.operational_requests;
CREATE TRIGGER trg_operational_requests_before_write
  BEFORE INSERT OR UPDATE ON public.operational_requests
  FOR EACH ROW EXECUTE FUNCTION public.trg_operational_requests_defaults();

-- 8. Per-Request Approval Steps
CREATE TABLE IF NOT EXISTS public.request_approval_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.operational_requests(id) ON DELETE CASCADE,
  step_order integer NOT NULL CHECK (step_order > 0),
  step_name text NOT NULL,
  approver_role text NOT NULL,
  assigned_to uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reassigned_from uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  min_authority_limit_usd numeric(14,2) DEFAULT 0,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN (
    'waiting',
    'pending',
    'approved',
    'rejected',
    'returned',
    'skipped',
    'cancelled'
  )),
  acted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  acted_at timestamptz,
  decision_comment text,
  sla_hours integer NOT NULL DEFAULT 24,
  sla_due_at timestamptz,
  escalated boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (request_id, step_order)
);

CREATE INDEX IF NOT EXISTS idx_request_approval_steps_request ON public.request_approval_steps (request_id, step_order);
CREATE INDEX IF NOT EXISTS idx_request_approval_steps_pending ON public.request_approval_steps (approver_role, assigned_to, status) WHERE status = 'pending';

-- 9. Request Comments
CREATE TABLE IF NOT EXISTS public.request_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.operational_requests(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  body text NOT NULL CHECK (char_length(btrim(body)) > 0),
  is_internal boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_request_comments_request ON public.request_comments (request_id, created_at);

-- 10. Request Attachments
CREATE TABLE IF NOT EXISTS public.request_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.operational_requests(id) ON DELETE CASCADE,
  category text NOT NULL DEFAULT 'supporting_doc' CHECK (category IN (
    'quote', 'invoice', 'proof_of_payment', 'receipt', 'medical_note', 'photo', 'supporting_doc', 'work_order_doc'
  )),
  file_name text NOT NULL,
  storage_path text NOT NULL UNIQUE,
  mime_type text,
  file_size bigint NOT NULL DEFAULT 0,
  uploaded_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_request_attachments_request ON public.request_attachments (request_id, created_at DESC);

-- 11. Immutable Audit History
CREATE TABLE IF NOT EXISTS public.request_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.operational_requests(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_name text,
  actor_role text,
  action text NOT NULL,
  from_status text,
  to_status text,
  comment text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_request_audit_logs_request ON public.request_audit_logs (request_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_request_audit_logs_created ON public.request_audit_logs (created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_request_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'request_audit_logs is immutable and cannot be modified or deleted';
END;
$$;

DROP TRIGGER IF EXISTS trg_request_audit_immutable ON public.request_audit_logs;
CREATE TRIGGER trg_request_audit_immutable
  BEFORE UPDATE OR DELETE ON public.request_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_request_audit_mutation();

-- 12. In-App Notifications Centre
CREATE TABLE IF NOT EXISTS public.request_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  request_id uuid REFERENCES public.operational_requests(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN (
    'approval_assigned',
    'returned_for_changes',
    'request_approved',
    'request_rejected',
    'request_overdue',
    'sage_posting_failed',
    'payment_completed',
    'maintenance_escalated',
    'comment_added'
  )),
  title text NOT NULL,
  message text NOT NULL,
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical', 'success')),
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_request_notifications_dedupe
  ON public.request_notifications (recipient_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_request_notifications_recipient
  ON public.request_notifications (recipient_id, is_read, created_at DESC);

-- 13. Employee Leave Balances
CREATE TABLE IF NOT EXISTS public.employee_leave_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  leave_year integer NOT NULL DEFAULT EXTRACT(YEAR FROM now())::integer,
  leave_type text NOT NULL CHECK (leave_type IN (
    'annual', 'sick', 'family_responsibility', 'study', 'unpaid', 'maternity_paternity', 'compassionate'
  )),
  entitled_days numeric(6,2) NOT NULL DEFAULT 22,
  carried_over_days numeric(6,2) NOT NULL DEFAULT 0,
  taken_days numeric(6,2) NOT NULL DEFAULT 0,
  pending_days numeric(6,2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, leave_year, leave_type)
);

CREATE INDEX IF NOT EXISTS idx_employee_leave_balances_emp ON public.employee_leave_balances (employee_id, leave_year);

-- 14. Fuel Issue & Variance Ledger
CREATE TABLE IF NOT EXISTS public.fuel_issue_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.operational_requests(id) ON DELETE CASCADE,
  voucher_number text NOT NULL,
  vehicle_or_equipment text NOT NULL,
  driver_or_operator text,
  fuel_type text NOT NULL,
  requested_litres numeric(12,2) NOT NULL DEFAULT 0,
  issued_litres numeric(12,2) NOT NULL DEFAULT 0,
  variance_litres numeric(12,2) GENERATED ALWAYS AS (issued_litres - requested_litres) STORED,
  variance_pct numeric(8,2) GENERATED ALWAYS AS (
    CASE WHEN requested_litres > 0 THEN round(((issued_litres - requested_litres) / requested_litres) * 100, 2) ELSE 0 END
  ) STORED,
  unit_price numeric(12,4) NOT NULL DEFAULT 0,
  total_cost numeric(14,2) GENERATED ALWAYS AS (round(issued_litres * unit_price, 2)) STORED,
  currency text NOT NULL DEFAULT 'USD',
  previous_odometer numeric(12,1),
  current_odometer numeric(12,1),
  distance_or_hours numeric(12,1) GENERATED ALWAYS AS (
    CASE WHEN previous_odometer IS NOT NULL AND current_odometer IS NOT NULL AND current_odometer >= previous_odometer
      THEN current_odometer - previous_odometer ELSE NULL END
  ) STORED,
  expected_kml numeric(8,2),
  actual_kml numeric(8,2) GENERATED ALWAYS AS (
    CASE WHEN previous_odometer IS NOT NULL AND current_odometer IS NOT NULL AND current_odometer > previous_odometer AND issued_litres > 0
      THEN round((current_odometer - previous_odometer) / issued_litres, 2) ELSE NULL END
  ) STORED,
  pump_station text,
  issued_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fuel_issue_records_request ON public.fuel_issue_records (request_id, issued_at DESC);

-- ============================================================================
-- 15. Private RLS Helper Functions (non-exposed schema, strict auth.uid() checks)
-- ============================================================================
CREATE OR REPLACE FUNCTION private.current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT role FROM public.profiles WHERE id = (SELECT auth.uid());
$$;

CREATE OR REPLACE FUNCTION private.current_user_department()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT department FROM public.profiles WHERE id = (SELECT auth.uid());
$$;

CREATE OR REPLACE FUNCTION private.user_is_request_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((SELECT role FROM public.profiles WHERE id = (SELECT auth.uid())) IN ('admin', 'md'), false);
$$;

CREATE OR REPLACE FUNCTION private.user_can_manage_sage()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((SELECT role FROM public.profiles WHERE id = (SELECT auth.uid())) IN ('admin', 'md', 'finance', 'accountant'), false);
$$;

CREATE OR REPLACE FUNCTION private.user_can_view_request(p_request_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.operational_requests r
    JOIN public.profiles me ON me.id = (SELECT auth.uid())
    WHERE r.id = p_request_id
      AND (
        me.role IN ('admin', 'md')
        OR r.requester_id = me.id
        OR r.employee_id = me.id
        OR r.handover_person_id = me.id
        OR r.current_approver_id = me.id
        -- Cross-department functional reviewers
        OR (me.role IN ('finance', 'accountant') AND r.request_type IN ('payment', 'procurement', 'expense', 'fuel', 'maintenance'))
        OR (me.role = 'hr' AND r.request_type IN ('leave', 'expense'))
        OR (me.role IN ('maintenance', 'maintenance_tech') AND r.request_type IN ('maintenance', 'procurement'))
        OR (me.role = 'logistics' AND r.request_type IN ('fuel', 'maintenance', 'procurement'))
        OR (me.role = 'procurement' AND r.request_type IN ('procurement', 'payment', 'maintenance'))
        -- Department-level visibility for managers/supervisors
        OR (me.role IN ('department_manager', 'production_manager', 'warehouse_manager', 'supervisor') AND r.department = me.department)
        -- Explicit step assignment or role match on active/historical step
        OR EXISTS (
          SELECT 1 FROM public.request_approval_steps s
          WHERE s.request_id = r.id
            AND (s.assigned_to = me.id OR s.approver_role = me.role)
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION private.current_user_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.current_user_department() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.user_is_request_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.user_can_manage_sage() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.user_can_view_request(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION private.current_user_role() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.current_user_department() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.user_is_request_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.user_can_manage_sage() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.user_can_view_request(uuid) TO authenticated, service_role;

-- ============================================================================
-- 16. Row-Level Security Policies (TO authenticated, cached auth.uid())
-- ============================================================================
ALTER TABLE public.request_departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_approval_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_approval_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.request_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_leave_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fuel_issue_records ENABLE ROW LEVEL SECURITY;

-- request_departments
DROP POLICY IF EXISTS "departments_select_auth" ON public.request_departments;
CREATE POLICY "departments_select_auth" ON public.request_departments
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "departments_admin_write" ON public.request_departments;
DROP POLICY IF EXISTS "departments_admin_insert" ON public.request_departments;
DROP POLICY IF EXISTS "departments_admin_update" ON public.request_departments;
DROP POLICY IF EXISTS "departments_admin_delete" ON public.request_departments;
CREATE POLICY "departments_admin_insert" ON public.request_departments FOR INSERT TO authenticated WITH CHECK ((SELECT private.user_is_request_admin()));
CREATE POLICY "departments_admin_update" ON public.request_departments FOR UPDATE TO authenticated USING ((SELECT private.user_is_request_admin())) WITH CHECK ((SELECT private.user_is_request_admin()));
CREATE POLICY "departments_admin_delete" ON public.request_departments FOR DELETE TO authenticated USING ((SELECT private.user_is_request_admin()));

-- request_templates
DROP POLICY IF EXISTS "templates_select_auth" ON public.request_templates;
CREATE POLICY "templates_select_auth" ON public.request_templates
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "templates_admin_write" ON public.request_templates;
DROP POLICY IF EXISTS "templates_admin_insert" ON public.request_templates;
DROP POLICY IF EXISTS "templates_admin_update" ON public.request_templates;
DROP POLICY IF EXISTS "templates_admin_delete" ON public.request_templates;
CREATE POLICY "templates_admin_insert" ON public.request_templates FOR INSERT TO authenticated WITH CHECK ((SELECT private.user_is_request_admin()));
CREATE POLICY "templates_admin_update" ON public.request_templates FOR UPDATE TO authenticated USING ((SELECT private.user_is_request_admin())) WITH CHECK ((SELECT private.user_is_request_admin()));
CREATE POLICY "templates_admin_delete" ON public.request_templates FOR DELETE TO authenticated USING ((SELECT private.user_is_request_admin()));

-- request_approval_rules
DROP POLICY IF EXISTS "rules_select_auth" ON public.request_approval_rules;
CREATE POLICY "rules_select_auth" ON public.request_approval_rules
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "rules_admin_write" ON public.request_approval_rules;
DROP POLICY IF EXISTS "rules_admin_insert" ON public.request_approval_rules;
DROP POLICY IF EXISTS "rules_admin_update" ON public.request_approval_rules;
DROP POLICY IF EXISTS "rules_admin_delete" ON public.request_approval_rules;
CREATE POLICY "rules_admin_insert" ON public.request_approval_rules FOR INSERT TO authenticated WITH CHECK ((SELECT private.user_is_request_admin()));
CREATE POLICY "rules_admin_update" ON public.request_approval_rules FOR UPDATE TO authenticated USING ((SELECT private.user_is_request_admin())) WITH CHECK ((SELECT private.user_is_request_admin()));
CREATE POLICY "rules_admin_delete" ON public.request_approval_rules FOR DELETE TO authenticated USING ((SELECT private.user_is_request_admin()));

CREATE OR REPLACE FUNCTION private.user_can_view_request_scope(
  p_request_id uuid,
  p_request_type text,
  p_department text
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles me
    WHERE me.id = (SELECT auth.uid())
      AND (
        me.role IN ('admin', 'md')
        OR (me.role IN ('finance', 'accountant') AND p_request_type IN ('payment', 'procurement', 'expense', 'fuel', 'maintenance'))
        OR (me.role = 'hr' AND p_request_type IN ('leave', 'expense'))
        OR (me.role IN ('maintenance', 'maintenance_tech') AND p_request_type IN ('maintenance', 'procurement'))
        OR (me.role = 'logistics' AND p_request_type IN ('fuel', 'maintenance', 'procurement'))
        OR (me.role = 'procurement' AND p_request_type IN ('procurement', 'payment', 'maintenance'))
        OR (me.role IN ('department_manager', 'production_manager', 'warehouse_manager', 'supervisor') AND p_department = me.department)
        OR EXISTS (
          SELECT 1 FROM public.request_approval_steps s
          WHERE s.request_id = p_request_id
            AND (s.assigned_to = me.id OR s.approver_role = me.role)
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION private.user_can_view_request_scope(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.user_can_view_request_scope(uuid, text, text) TO authenticated, service_role;

-- operational_requests
DROP POLICY IF EXISTS "requests_select_visible" ON public.operational_requests;
CREATE POLICY "requests_select_visible" ON public.operational_requests
  FOR SELECT TO authenticated
  USING (
    requester_id = (SELECT auth.uid())
    OR employee_id = (SELECT auth.uid())
    OR handover_person_id = (SELECT auth.uid())
    OR current_approver_id = (SELECT auth.uid())
    OR (SELECT private.user_can_view_request_scope(id, request_type, department))
  );

DROP POLICY IF EXISTS "requests_insert_own" ON public.operational_requests;
CREATE POLICY "requests_insert_own" ON public.operational_requests
  FOR INSERT TO authenticated
  WITH CHECK (requester_id = (SELECT auth.uid()) AND status IN ('draft', 'submitted'));

DROP POLICY IF EXISTS "requests_update_draft_or_admin" ON public.operational_requests;
CREATE POLICY "requests_update_draft_or_admin" ON public.operational_requests
  FOR UPDATE TO authenticated
  USING (
    (requester_id = (SELECT auth.uid()) AND status IN ('draft', 'returned_for_changes'))
    OR (SELECT private.user_is_request_admin())
  )
  WITH CHECK (
    (requester_id = (SELECT auth.uid()) AND status IN ('draft', 'returned_for_changes', 'cancelled'))
    OR (SELECT private.user_is_request_admin())
  );

DROP POLICY IF EXISTS "requests_delete_draft_only" ON public.operational_requests;
CREATE POLICY "requests_delete_draft_only" ON public.operational_requests
  FOR DELETE TO authenticated
  USING (requester_id = (SELECT auth.uid()) AND status = 'draft');

-- request_approval_steps
DROP POLICY IF EXISTS "steps_select_visible" ON public.request_approval_steps;
CREATE POLICY "steps_select_visible" ON public.request_approval_steps
  FOR SELECT TO authenticated
  USING ((SELECT private.user_can_view_request(request_id)));

-- request_comments
DROP POLICY IF EXISTS "comments_select_visible" ON public.request_comments;
CREATE POLICY "comments_select_visible" ON public.request_comments
  FOR SELECT TO authenticated
  USING ((SELECT private.user_can_view_request(request_id)));

DROP POLICY IF EXISTS "comments_insert_visible" ON public.request_comments;
CREATE POLICY "comments_insert_visible" ON public.request_comments
  FOR INSERT TO authenticated
  WITH CHECK (
    author_id = (SELECT auth.uid())
    AND (SELECT private.user_can_view_request(request_id))
  );

-- request_attachments
DROP POLICY IF EXISTS "attachments_select_visible" ON public.request_attachments;
CREATE POLICY "attachments_select_visible" ON public.request_attachments
  FOR SELECT TO authenticated
  USING ((SELECT private.user_can_view_request(request_id)));

DROP POLICY IF EXISTS "attachments_insert_visible" ON public.request_attachments;
CREATE POLICY "attachments_insert_visible" ON public.request_attachments
  FOR INSERT TO authenticated
  WITH CHECK (
    uploaded_by = (SELECT auth.uid())
    AND (SELECT private.user_can_view_request(request_id))
  );

DROP POLICY IF EXISTS "attachments_delete_owner_draft" ON public.request_attachments;
CREATE POLICY "attachments_delete_owner_draft" ON public.request_attachments
  FOR DELETE TO authenticated
  USING (
    (uploaded_by = (SELECT auth.uid()) AND EXISTS (
      SELECT 1 FROM public.operational_requests r
      WHERE r.id = request_id AND r.status IN ('draft', 'returned_for_changes')
    ))
    OR (SELECT private.user_is_request_admin())
  );

-- request_audit_logs (SELECT + INSERT only; UPDATE/DELETE blocked by RLS + trigger)
DROP POLICY IF EXISTS "audit_select_visible" ON public.request_audit_logs;
CREATE POLICY "audit_select_visible" ON public.request_audit_logs
  FOR SELECT TO authenticated
  USING ((SELECT private.user_can_view_request(request_id)));

DROP POLICY IF EXISTS "audit_insert_visible" ON public.request_audit_logs;
CREATE POLICY "audit_insert_visible" ON public.request_audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    actor_id = (SELECT auth.uid())
    AND (SELECT private.user_can_view_request(request_id))
  );

-- request_notifications
DROP POLICY IF EXISTS "notifications_select_own" ON public.request_notifications;
CREATE POLICY "notifications_select_own" ON public.request_notifications
  FOR SELECT TO authenticated
  USING (recipient_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "notifications_update_own" ON public.request_notifications;
CREATE POLICY "notifications_update_own" ON public.request_notifications
  FOR UPDATE TO authenticated
  USING (recipient_id = (SELECT auth.uid()))
  WITH CHECK (recipient_id = (SELECT auth.uid()));

-- employee_leave_balances
DROP POLICY IF EXISTS "leave_balances_select" ON public.employee_leave_balances;
CREATE POLICY "leave_balances_select" ON public.employee_leave_balances
  FOR SELECT TO authenticated
  USING (
    employee_id = (SELECT auth.uid())
    OR (SELECT private.current_user_role()) IN ('admin', 'md', 'hr', 'department_manager', 'production_manager', 'supervisor')
  );

DROP POLICY IF EXISTS "leave_balances_manage_hr_admin" ON public.employee_leave_balances;
DROP POLICY IF EXISTS "leave_balances_insert_hr_admin" ON public.employee_leave_balances;
DROP POLICY IF EXISTS "leave_balances_update_hr_admin" ON public.employee_leave_balances;
DROP POLICY IF EXISTS "leave_balances_delete_hr_admin" ON public.employee_leave_balances;
CREATE POLICY "leave_balances_insert_hr_admin" ON public.employee_leave_balances FOR INSERT TO authenticated WITH CHECK ((SELECT private.current_user_role()) IN ('admin', 'md', 'hr'));
CREATE POLICY "leave_balances_update_hr_admin" ON public.employee_leave_balances FOR UPDATE TO authenticated USING ((SELECT private.current_user_role()) IN ('admin', 'md', 'hr')) WITH CHECK ((SELECT private.current_user_role()) IN ('admin', 'md', 'hr'));
CREATE POLICY "leave_balances_delete_hr_admin" ON public.employee_leave_balances FOR DELETE TO authenticated USING ((SELECT private.current_user_role()) IN ('admin', 'md', 'hr'));

-- fuel_issue_records
DROP POLICY IF EXISTS "fuel_issues_select_visible" ON public.fuel_issue_records;
CREATE POLICY "fuel_issues_select_visible" ON public.fuel_issue_records
  FOR SELECT TO authenticated
  USING ((SELECT private.user_can_view_request(request_id)));

-- Explicit grants for Data API exposure
GRANT SELECT, INSERT, UPDATE, DELETE ON public.request_departments TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.request_templates TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.request_approval_rules TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.operational_requests TO authenticated;
GRANT SELECT ON public.request_approval_steps TO authenticated;
GRANT SELECT, INSERT ON public.request_comments TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.request_attachments TO authenticated;
GRANT SELECT, INSERT ON public.request_audit_logs TO authenticated;
GRANT SELECT, UPDATE ON public.request_notifications TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.employee_leave_balances TO authenticated;
GRANT SELECT ON public.fuel_issue_records TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.operational_request_number_seq TO authenticated;

-- ============================================================================
-- 17. Storage Bucket & Storage Access Control (private bucket)
-- ============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'request-attachments',
  'request-attachments',
  false,
  15728640, -- 15MB
  ARRAY[
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'text/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/msword'
  ]
)
ON CONFLICT (id) DO NOTHING;

-- Storage paths follow: <request_id>/<timestamp>_<filename>
DROP POLICY IF EXISTS "req_att_storage_select" ON storage.objects;
CREATE POLICY "req_att_storage_select" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'request-attachments'
    AND (
      owner = (SELECT auth.uid())
      OR (
        split_part(name, '/', 1) ~* '^[0-9a-f-]{36}$'
        AND (SELECT private.user_can_view_request(split_part(name, '/', 1)::uuid))
      )
    )
  );

DROP POLICY IF EXISTS "req_att_storage_insert" ON storage.objects;
CREATE POLICY "req_att_storage_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'request-attachments'
    AND split_part(name, '/', 1) ~* '^[0-9a-f-]{36}$'
    AND (SELECT private.user_can_view_request(split_part(name, '/', 1)::uuid))
  );

DROP POLICY IF EXISTS "req_att_storage_update" ON storage.objects;
CREATE POLICY "req_att_storage_update" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'request-attachments'
    AND owner = (SELECT auth.uid())
  )
  WITH CHECK (
    bucket_id = 'request-attachments'
    AND owner = (SELECT auth.uid())
  );

DROP POLICY IF EXISTS "req_att_storage_delete" ON storage.objects;
CREATE POLICY "req_att_storage_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'request-attachments'
    AND (owner = (SELECT auth.uid()) OR (SELECT private.user_is_request_admin()))
  );

-- ============================================================================
-- 18. Workflow Engine Server-Side RPCs
-- ============================================================================

-- Helper: Write immutable audit entry (internal)
CREATE OR REPLACE FUNCTION private.log_request_audit(
  p_request_id uuid,
  p_actor_id uuid,
  p_action text,
  p_from_status text,
  p_to_status text,
  p_comment text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_name text;
  v_role text;
BEGIN
  SELECT full_name, role INTO v_name, v_role FROM public.profiles WHERE id = p_actor_id;
  INSERT INTO public.request_audit_logs (
    request_id, actor_id, actor_name, actor_role, action, from_status, to_status, comment, metadata
  ) VALUES (
    p_request_id, p_actor_id, COALESCE(v_name, 'System'), COALESCE(v_role, 'system'),
    p_action, p_from_status, p_to_status, p_comment, COALESCE(p_metadata, '{}'::jsonb)
  );
END;
$$;

-- Helper: Notify specific user or all users of a role (internal)
CREATE OR REPLACE FUNCTION private.notify_request_event(
  p_request_id uuid,
  p_event_type text,
  p_title text,
  p_message text,
  p_severity text DEFAULT 'info',
  p_recipient_id uuid DEFAULT NULL,
  p_recipient_role text DEFAULT NULL,
  p_exclude_user_id uuid DEFAULT NULL,
  p_dedupe_key text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_recipient_id IS NOT NULL THEN
    IF p_exclude_user_id IS NULL OR p_recipient_id <> p_exclude_user_id THEN
      INSERT INTO public.request_notifications (
        recipient_id, request_id, event_type, title, message, severity, dedupe_key
      ) VALUES (
        p_recipient_id, p_request_id, p_event_type, p_title, p_message, p_severity, p_dedupe_key
      )
      ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
    END IF;
  ELSIF p_recipient_role IS NOT NULL THEN
    INSERT INTO public.request_notifications (
      recipient_id, request_id, event_type, title, message, severity, dedupe_key
    )
    SELECT p.id, p_request_id, p_event_type, p_title, p_message, p_severity, p_dedupe_key
    FROM public.profiles p
    WHERE (p.role = p_recipient_role OR (p_recipient_role = 'finance' AND p.role = 'accountant'))
      AND (p_exclude_user_id IS NULL OR p.id <> p_exclude_user_id)
    ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.log_request_audit(uuid, uuid, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.notify_request_event(uuid, text, text, text, text, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;

-- 18A. Leave Balance & Overlap Validation RPC
CREATE OR REPLACE FUNCTION public.validate_leave_request(
  p_employee_id uuid,
  p_leave_type text,
  p_start_date date,
  p_end_date date,
  p_days numeric,
  p_exclude_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_year integer := COALESCE(EXTRACT(YEAR FROM p_start_date)::integer, EXTRACT(YEAR FROM now())::integer);
  v_entitled numeric := 22;
  v_carried numeric := 0;
  v_taken numeric := 0;
  v_pending numeric := 0;
  v_available numeric := 0;
  v_overlaps jsonb := '[]'::jsonb;
  v_errors text[] := '{}';
  v_warnings text[] := '{}';
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_start_date IS NULL OR p_end_date IS NULL THEN
    v_errors := array_append(v_errors, 'Start date and end date are required.');
  ELSIF p_end_date < p_start_date THEN
    v_errors := array_append(v_errors, 'End date cannot be earlier than start date.');
  END IF;

  IF COALESCE(p_days, 0) <= 0 THEN
    v_errors := array_append(v_errors, 'Number of leave days must be greater than zero.');
  END IF;

  -- Ensure a default balance record exists for this employee & leave type/year
  INSERT INTO public.employee_leave_balances (employee_id, leave_year, leave_type, entitled_days)
  VALUES (
    p_employee_id,
    v_year,
    p_leave_type,
    CASE p_leave_type
      WHEN 'annual' THEN 22
      WHEN 'sick' THEN 15
      WHEN 'family_responsibility' THEN 5
      WHEN 'study' THEN 10
      WHEN 'compassionate' THEN 5
      WHEN 'maternity_paternity' THEN 90
      ELSE 30
    END
  )
  ON CONFLICT (employee_id, leave_year, leave_type) DO NOTHING;

  SELECT entitled_days, carried_over_days, taken_days, pending_days
  INTO v_entitled, v_carried, v_taken, v_pending
  FROM public.employee_leave_balances
  WHERE employee_id = p_employee_id AND leave_year = v_year AND leave_type = p_leave_type;

  v_available := COALESCE(v_entitled, 0) + COALESCE(v_carried, 0) - COALESCE(v_taken, 0) - COALESCE(v_pending, 0);

  IF p_leave_type <> 'unpaid' AND COALESCE(p_days, 0) > v_available THEN
    v_errors := array_append(
      v_errors,
      format('Insufficient %s leave balance: requested %s day(s), available %s day(s).',
        replace(p_leave_type, '_', ' '), p_days, v_available)
    );
  END IF;

  -- Check overlapping leave requests
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'request_number', r.request_number,
    'status', r.status,
    'start_date', r.start_date,
    'end_date', r.end_date
  )), '[]'::jsonb)
  INTO v_overlaps
  FROM public.operational_requests r
  WHERE r.request_type = 'leave'
    AND COALESCE(r.employee_id, r.requester_id) = p_employee_id
    AND (p_exclude_request_id IS NULL OR r.id <> p_exclude_request_id)
    AND r.status IN ('submitted', 'under_review', 'approved', 'processing', 'completed')
    AND r.start_date IS NOT NULL
    AND r.end_date IS NOT NULL
    AND p_start_date IS NOT NULL
    AND p_end_date IS NOT NULL
    AND daterange(r.start_date, r.end_date, '[]') && daterange(p_start_date, p_end_date, '[]');

  IF jsonb_array_length(v_overlaps) > 0 THEN
    v_errors := array_append(
      v_errors,
      format('Leave dates overlap with %s existing request(s).', jsonb_array_length(v_overlaps))
    );
  END IF;

  IF p_leave_type = 'sick' AND COALESCE(p_days, 0) > 2 THEN
    v_warnings := array_append(v_warnings, 'Medical certificate / supporting document is required for sick leave exceeding 2 days.');
  END IF;

  RETURN jsonb_build_object(
    'valid', array_length(v_errors, 1) IS NULL,
    'leave_year', v_year,
    'leave_type', p_leave_type,
    'entitled_days', v_entitled,
    'carried_over_days', v_carried,
    'taken_days', v_taken,
    'pending_days', v_pending,
    'available_days', v_available,
    'overlapping_requests', v_overlaps,
    'errors', to_jsonb(v_errors),
    'warnings', to_jsonb(v_warnings)
  );
END;
$$;

-- 18B. Submit Operational Request RPC
CREATE OR REPLACE FUNCTION public.submit_operational_request(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_req public.operational_requests%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_template public.request_templates%ROWTYPE;
  v_rule public.request_approval_rules%ROWTYPE;
  v_att_count integer;
  v_dup_number text;
  v_leave_check jsonb;
  v_steps jsonb;
  v_step jsonb;
  v_step_order integer;
  v_first_role text;
  v_first_assignee uuid;
  v_first_sla integer;
  v_prev_status text;
  v_fingerprint text;
  v_leave_type text;
  v_leave_days numeric;
  v_leave_emp uuid;
  v_leave_year integer;
  v_total_steps integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  SELECT * INTO v_req FROM public.operational_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found';
  END IF;

  IF v_req.requester_id <> v_uid AND v_profile.role NOT IN ('admin', 'md') THEN
    RAISE EXCEPTION 'Only the requester or an administrator can submit this request';
  END IF;

  IF v_req.status NOT IN ('draft', 'returned_for_changes') THEN
    RAISE EXCEPTION 'Request % cannot be submitted from status %', v_req.request_number, v_req.status;
  END IF;

  v_prev_status := v_req.status;

  -- Compute duplicate fingerprint and check for active duplicates
  v_fingerprint := md5(
    COALESCE(v_req.request_type, '') || '|' ||
    lower(btrim(COALESCE(v_req.title, ''))) || '|' ||
    COALESCE(v_req.amount::text, '0') || '|' ||
    COALESCE(v_req.currency, 'USD') || '|' ||
    COALESCE(v_req.supplier_id::text, COALESCE(v_req.supplier_name, '')) || '|' ||
    COALESCE(v_req.start_date::text, '') || '|' ||
    COALESCE(v_req.end_date::text, '') || '|' ||
    COALESCE(v_req.required_by_date::text, '')
  );

  SELECT r.request_number INTO v_dup_number
  FROM public.operational_requests r
  WHERE r.id <> v_req.id
    AND r.requester_id = v_req.requester_id
    AND r.duplicate_fingerprint = v_fingerprint
    AND r.status IN ('submitted', 'under_review', 'approved', 'processing')
    AND r.created_at >= now() - interval '7 days'
  LIMIT 1;

  IF v_dup_number IS NOT NULL THEN
    RAISE EXCEPTION 'DUPLICATE_SUBMISSION: An active identical request (%) already exists for this requester within the last 7 days.', v_dup_number;
  END IF;

  -- Load template and check required supporting documents
  SELECT * INTO v_template FROM public.request_templates WHERE request_type = v_req.request_type;
  SELECT count(*) INTO v_att_count FROM public.request_attachments WHERE request_id = v_req.id;

  IF v_template.id IS NOT NULL THEN
    IF v_template.requires_attachment AND v_att_count = 0 THEN
      RAISE EXCEPTION 'ATTACHMENT_REQUIRED: % requires at least one supporting document before submission.', v_template.name;
    END IF;
    IF v_template.attachment_required_above_usd IS NOT NULL
       AND COALESCE(v_req.amount_usd, 0) >= v_template.attachment_required_above_usd
       AND v_att_count = 0 THEN
      RAISE EXCEPTION 'ATTACHMENT_REQUIRED: Requests of USD % or more require supporting documentation before submission.', v_template.attachment_required_above_usd;
    END IF;
  END IF;

  -- Leave-specific balance, overlap, and sick-leave medical note validation
  IF v_req.request_type = 'leave' THEN
    v_leave_emp := COALESCE(v_req.employee_id, v_req.requester_id);
    v_leave_type := COALESCE(v_req.details->>'leave_type', 'annual');
    v_leave_days := COALESCE((v_req.details->>'days')::numeric, v_req.quantity, 0);
    v_leave_year := COALESCE(EXTRACT(YEAR FROM v_req.start_date)::integer, EXTRACT(YEAR FROM now())::integer);

    IF v_leave_type = 'sick' AND v_leave_days > 2 AND v_att_count = 0 THEN
      RAISE EXCEPTION 'ATTACHMENT_REQUIRED: Sick leave exceeding 2 days requires a medical certificate attachment.';
    END IF;

    v_leave_check := public.validate_leave_request(
      v_leave_emp, v_leave_type, v_req.start_date, v_req.end_date, v_leave_days, v_req.id
    );
    IF NOT COALESCE((v_leave_check->>'valid')::boolean, false) THEN
      RAISE EXCEPTION 'LEAVE_VALIDATION_FAILED: %', (SELECT string_agg(val, ' ') FROM jsonb_array_elements_text(v_leave_check->'errors') AS val);
    END IF;

    -- Reserve pending days
    UPDATE public.employee_leave_balances
    SET pending_days = pending_days + v_leave_days, updated_at = now()
    WHERE employee_id = v_leave_emp AND leave_year = v_leave_year AND leave_type = v_leave_type;
  END IF;

  -- Match best configurable approval rule
  SELECT * INTO v_rule
  FROM public.request_approval_rules r
  WHERE r.is_active = true
    AND r.request_type = v_req.request_type
    AND (r.department IS NULL OR lower(r.department) = lower(v_req.department))
    AND (r.cost_centre IS NULL OR lower(r.cost_centre) = lower(COALESCE(v_req.cost_centre, '')))
    AND (r.plant_area IS NULL OR lower(r.plant_area) = lower(COALESCE(v_req.plant_area, '')))
    AND (r.requester_role IS NULL OR r.requester_role = v_profile.role)
    AND (r.supplier_id IS NULL OR r.supplier_id = v_req.supplier_id)
    AND COALESCE(v_req.amount_usd, 0) >= r.min_amount_usd
    AND (r.max_amount_usd IS NULL OR COALESCE(v_req.amount_usd, 0) <= r.max_amount_usd)
  ORDER BY
    (CASE WHEN r.supplier_id IS NOT NULL THEN 1 ELSE 0 END +
     CASE WHEN r.plant_area IS NOT NULL THEN 1 ELSE 0 END +
     CASE WHEN r.cost_centre IS NOT NULL THEN 1 ELSE 0 END +
     CASE WHEN r.department IS NOT NULL THEN 1 ELSE 0 END +
     CASE WHEN r.requester_role IS NOT NULL THEN 1 ELSE 0 END) DESC,
    r.priority_order ASC,
    r.min_amount_usd DESC
  LIMIT 1;

  IF v_rule.id IS NOT NULL AND jsonb_array_length(v_rule.steps) > 0 THEN
    v_steps := v_rule.steps;
  ELSE
    -- Safe fallback approval step if no custom rule matched
    v_steps := jsonb_build_array(
      jsonb_build_object(
        'step_order', 1,
        'step_name', 'Department / Management Approval',
        'approver_role', 'department_manager',
        'sla_hours', COALESCE(v_template.default_sla_hours, 48),
        'min_authority_limit_usd', 0
      )
    );
  END IF;

  -- Rebuild approval steps cleanly (supports resubmission after return_for_changes)
  DELETE FROM public.request_approval_steps WHERE request_id = v_req.id;

  v_total_steps := jsonb_array_length(v_steps);

  FOR v_step IN SELECT * FROM jsonb_array_elements(v_steps) ORDER BY (value->>'step_order')::integer ASC
  LOOP
    v_step_order := COALESCE((v_step->>'step_order')::integer, 1);
    INSERT INTO public.request_approval_steps (
      request_id,
      step_order,
      step_name,
      approver_role,
      assigned_to,
      min_authority_limit_usd,
      status,
      sla_hours,
      sla_due_at
    ) VALUES (
      v_req.id,
      v_step_order,
      COALESCE(v_step->>'step_name', 'Approval Step ' || v_step_order),
      COALESCE(v_step->>'approver_role', 'department_manager'),
      NULLIF(v_step->>'approver_user_id', '')::uuid,
      COALESCE((v_step->>'min_authority_limit_usd')::numeric, 0),
      CASE WHEN v_step_order = 1 THEN 'pending' ELSE 'waiting' END,
      COALESCE((v_step->>'sla_hours')::integer, COALESCE(v_template.default_sla_hours, 48)),
      CASE WHEN v_step_order = 1
        THEN now() + make_interval(hours => COALESCE((v_step->>'sla_hours')::integer, COALESCE(v_template.default_sla_hours, 48)))
        ELSE NULL END
    );

    IF v_step_order = 1 THEN
      v_first_role := COALESCE(v_step->>'approver_role', 'department_manager');
      v_first_assignee := NULLIF(v_step->>'approver_user_id', '')::uuid;
      v_first_sla := COALESCE((v_step->>'sla_hours')::integer, COALESCE(v_template.default_sla_hours, 48));
    END IF;
  END LOOP;

  -- Update operational request header
  UPDATE public.operational_requests
  SET
    status = 'under_review',
    template_id = COALESCE(template_id, v_template.id),
    matched_rule_id = v_rule.id,
    submitted_at = COALESCE(submitted_at, now()),
    due_at = now() + make_interval(hours => COALESCE(v_first_sla, 48)),
    current_step_order = 1,
    total_steps = v_total_steps,
    current_approver_role = v_first_role,
    current_approver_id = v_first_assignee,
    duplicate_fingerprint = v_fingerprint,
    return_reason = NULL,
    sage_posting_status = CASE
      WHEN COALESCE(v_template.sage_connected, false) THEN 'not_ready'
      ELSE 'not_applicable'
    END,
    sage_payment_status = CASE
      WHEN request_type IN ('payment', 'expense') THEN 'unpaid'
      WHEN request_type = 'procurement' THEN 'unpaid'
      ELSE 'not_applicable'
    END,
    updated_at = now()
  WHERE id = v_req.id;

  -- Immutable audit log
  PERFORM private.log_request_audit(
    v_req.id,
    v_uid,
    CASE WHEN v_prev_status = 'returned_for_changes' THEN 'resubmitted' ELSE 'submitted' END,
    v_prev_status,
    'under_review',
    format('Submitted for %s-step approval via rule: %s', v_total_steps, COALESCE(v_rule.name, 'Default Routing')),
    jsonb_build_object('rule_id', v_rule.id, 'rule_name', v_rule.name, 'first_approver_role', v_first_role)
  );

  -- Emit approval_assigned notification
  PERFORM private.notify_request_event(
    v_req.id,
    'approval_assigned',
    format('Approval Required: %s', v_req.request_number),
    format('%s (%s) submitted "%s" for %s approval.', COALESCE(v_profile.full_name, v_profile.email), v_req.department, v_req.title, replace(v_first_role, '_', ' ')),
    CASE WHEN v_req.priority IN ('high', 'critical') THEN 'warning' ELSE 'info' END,
    v_first_assignee,
    CASE WHEN v_first_assignee IS NULL THEN v_first_role ELSE NULL END,
    v_req.requester_id,
    format('step:%s:1:%s', v_req.id, extract(epoch FROM now())::bigint)
  );

  RETURN jsonb_build_object(
    'request_id', v_req.id,
    'request_number', v_req.request_number,
    'status', 'under_review',
    'matched_rule', COALESCE(v_rule.name, 'Default Routing'),
    'total_steps', v_total_steps,
    'current_approver_role', v_first_role
  );
END;
$$;

-- 18C. Act on Operational Request RPC (approve / reject / return_for_changes / reassign / escalate / processing / partially_completed / completed / cancel)
CREATE OR REPLACE FUNCTION public.act_on_operational_request(
  p_request_id uuid,
  p_action text,
  p_comment text DEFAULT NULL,
  p_reassign_to uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_profile public.profiles%ROWTYPE;
  v_req public.operational_requests%ROWTYPE;
  v_step public.request_approval_steps%ROWTYPE;
  v_next_step public.request_approval_steps%ROWTYPE;
  v_rule public.request_approval_rules%ROWTYPE;
  v_template public.request_templates%ROWTYPE;
  v_allow_self boolean := false;
  v_new_status text;
  v_prev_status text;
  v_can_act boolean := false;
  v_leave_emp uuid;
  v_leave_type text;
  v_leave_days numeric;
  v_leave_year integer;
  v_assignee_name text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  SELECT * INTO v_req FROM public.operational_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found';
  END IF;

  v_prev_status := v_req.status;

  IF v_req.matched_rule_id IS NOT NULL THEN
    SELECT * INTO v_rule FROM public.request_approval_rules WHERE id = v_req.matched_rule_id;
    v_allow_self := COALESCE(v_rule.allow_self_approval, false);
  END IF;
  SELECT * INTO v_template FROM public.request_templates WHERE request_type = v_req.request_type;

  -- Fetch current pending step if under review
  SELECT * INTO v_step
  FROM public.request_approval_steps
  WHERE request_id = v_req.id AND status = 'pending'
  ORDER BY step_order ASC
  LIMIT 1
  FOR UPDATE;

  -- Action: CANCEL (by requester or admin before completion)
  IF p_action = 'cancel' THEN
    IF v_req.requester_id <> v_uid AND v_profile.role NOT IN ('admin', 'md') THEN
      RAISE EXCEPTION 'Only the requester or an administrator can cancel this request';
    END IF;
    IF v_req.status IN ('completed', 'cancelled') THEN
      RAISE EXCEPTION 'Request % is already %', v_req.request_number, v_req.status;
    END IF;

    -- Release pending leave days if previously submitted
    IF v_req.request_type = 'leave' AND v_req.status IN ('submitted', 'under_review') THEN
      v_leave_emp := COALESCE(v_req.employee_id, v_req.requester_id);
      v_leave_type := COALESCE(v_req.details->>'leave_type', 'annual');
      v_leave_days := COALESCE((v_req.details->>'days')::numeric, v_req.quantity, 0);
      v_leave_year := COALESCE(EXTRACT(YEAR FROM v_req.start_date)::integer, EXTRACT(YEAR FROM now())::integer);
      UPDATE public.employee_leave_balances
      SET pending_days = GREATEST(0, pending_days - v_leave_days), updated_at = now()
      WHERE employee_id = v_leave_emp AND leave_year = v_leave_year AND leave_type = v_leave_type;
    END IF;

    UPDATE public.request_approval_steps
    SET status = 'cancelled', updated_at = now()
    WHERE request_id = v_req.id AND status IN ('pending', 'waiting');

    UPDATE public.operational_requests
    SET status = 'cancelled', current_approver_role = NULL, current_approver_id = NULL, updated_at = now()
    WHERE id = v_req.id;

    PERFORM private.log_request_audit(v_req.id, v_uid, 'cancelled', v_prev_status, 'cancelled', p_comment);
    RETURN jsonb_build_object('request_id', v_req.id, 'status', 'cancelled');
  END IF;

  -- Action: ESCALATE (e.g., critical maintenance or overdue SLA)
  IF p_action = 'escalate' THEN
    IF NOT private.user_can_view_request(v_req.id) THEN
      RAISE EXCEPTION 'Access denied';
    END IF;
    IF v_step.id IS NOT NULL THEN
      UPDATE public.request_approval_steps
      SET escalated = true, approver_role = 'md', assigned_to = NULL, updated_at = now()
      WHERE id = v_step.id;
      UPDATE public.operational_requests
      SET current_approver_role = 'md', current_approver_id = NULL, priority = 'critical', updated_at = now()
      WHERE id = v_req.id;
    END IF;

    PERFORM private.log_request_audit(v_req.id, v_uid, 'escalated', v_prev_status, v_req.status, COALESCE(p_comment, 'Escalated for urgent management review'));
    PERFORM private.notify_request_event(
      v_req.id,
      CASE WHEN v_req.request_type = 'maintenance' THEN 'maintenance_escalated' ELSE 'approval_assigned' END,
      format('Escalated: %s', v_req.request_number),
      format('"%s" was escalated by %s. %s', v_req.title, COALESCE(v_profile.full_name, v_profile.email), COALESCE(p_comment, '')),
      'critical',
      NULL,
      'admin',
      v_uid,
      NULL
    );
    PERFORM private.notify_request_event(
      v_req.id,
      CASE WHEN v_req.request_type = 'maintenance' THEN 'maintenance_escalated' ELSE 'approval_assigned' END,
      format('Escalated: %s', v_req.request_number),
      format('"%s" was escalated by %s. %s', v_req.title, COALESCE(v_profile.full_name, v_profile.email), COALESCE(p_comment, '')),
      'critical',
      NULL,
      'md',
      v_uid,
      NULL
    );
    RETURN jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'escalated', true);
  END IF;

  -- Actions: FULFILMENT LIFECYCLE (mark_processing, mark_partially_completed, mark_completed)
  IF p_action IN ('mark_processing', 'mark_partially_completed', 'mark_completed') THEN
    IF v_profile.role NOT IN ('admin', 'md', 'finance', 'accountant', 'hr', 'maintenance', 'logistics', 'procurement', 'department_manager', 'production_manager', 'warehouse_manager') THEN
      RAISE EXCEPTION 'Your role (%) is not permitted to update fulfilment status', v_profile.role;
    END IF;
    IF v_req.status NOT IN ('approved', 'processing', 'partially_completed') THEN
      RAISE EXCEPTION 'Request must be approved before fulfilment updates (current status: %)', v_req.status;
    END IF;

    v_new_status := CASE p_action
      WHEN 'mark_processing' THEN 'processing'
      WHEN 'mark_partially_completed' THEN 'partially_completed'
      ELSE 'completed'
    END;

    UPDATE public.operational_requests
    SET
      status = v_new_status,
      completed_at = CASE WHEN v_new_status = 'completed' THEN now() ELSE completed_at END,
      sage_payment_status = CASE
        WHEN v_new_status = 'completed' AND request_type IN ('payment', 'expense') AND sage_payment_status = 'unpaid' THEN 'paid'
        ELSE sage_payment_status
      END,
      updated_at = now()
    WHERE id = v_req.id;

    PERFORM private.log_request_audit(v_req.id, v_uid, p_action, v_prev_status, v_new_status, p_comment);

    IF v_new_status = 'completed' AND v_req.request_type IN ('payment', 'expense') THEN
      PERFORM private.notify_request_event(
        v_req.id,
        'payment_completed',
        format('Payment Completed: %s', v_req.request_number),
        format('Payment/reimbursement for "%s" (%s %s) has been marked completed.', v_req.title, v_req.currency, v_req.amount),
        'success',
        v_req.requester_id,
        NULL,
        NULL,
        NULL
      );
    END IF;

    RETURN jsonb_build_object('request_id', v_req.id, 'status', v_new_status);
  END IF;

  -- Remaining actions require an active pending approval step
  IF v_req.status NOT IN ('submitted', 'under_review') OR v_step.id IS NULL THEN
    RAISE EXCEPTION 'Request % has no active approval step awaiting action (status: %)', v_req.request_number, v_req.status;
  END IF;

  -- Authorization check for step action
  v_can_act := (
    v_profile.role IN ('admin', 'md')
    OR (v_step.assigned_to IS NOT NULL AND v_step.assigned_to = v_uid)
    OR (v_step.assigned_to IS NULL AND (
      v_profile.role = v_step.approver_role
      OR (v_step.approver_role = 'finance' AND v_profile.role = 'accountant')
      OR (v_step.approver_role = 'department_manager' AND v_profile.role IN ('production_manager', 'warehouse_manager', 'supervisor') AND v_profile.department = v_req.department)
      OR (v_step.approver_role = 'maintenance' AND v_profile.role = 'maintenance_tech')
    ))
  );

  IF NOT v_can_act THEN
    RAISE EXCEPTION 'UNAUTHORIZED_APPROVER: This step requires role "%" or the explicitly assigned approver.', replace(v_step.approver_role, '_', ' ');
  END IF;

  -- Action: REASSIGN
  IF p_action = 'reassign' THEN
    IF p_reassign_to IS NULL THEN
      RAISE EXCEPTION 'A target approver must be selected to reassign this step.';
    END IF;
    IF p_reassign_to = v_req.requester_id AND NOT v_allow_self THEN
      RAISE EXCEPTION 'SELF_APPROVAL_BLOCKED: Cannot reassign approval step to the requester unless self-approval is enabled on the rule.';
    END IF;

    SELECT full_name INTO v_assignee_name FROM public.profiles WHERE id = p_reassign_to;
    IF v_assignee_name IS NULL THEN
      RAISE EXCEPTION 'Target approver profile not found.';
    END IF;

    UPDATE public.request_approval_steps
    SET reassigned_from = COALESCE(assigned_to, v_uid), assigned_to = p_reassign_to, updated_at = now()
    WHERE id = v_step.id;

    UPDATE public.operational_requests
    SET current_approver_id = p_reassign_to, updated_at = now()
    WHERE id = v_req.id;

    PERFORM private.log_request_audit(
      v_req.id, v_uid, 'reassigned', v_prev_status, v_req.status,
      COALESCE(p_comment, format('Reassigned step "%s" to %s', v_step.step_name, v_assignee_name)),
      jsonb_build_object('step_id', v_step.id, 'reassigned_to', p_reassign_to, 'assignee_name', v_assignee_name)
    );

    PERFORM private.notify_request_event(
      v_req.id,
      'approval_assigned',
      format('Approval Reassigned to You: %s', v_req.request_number),
      format('%s reassigned "%s" (%s) to you for review.', COALESCE(v_profile.full_name, v_profile.email), v_req.title, v_step.step_name),
      'info',
      p_reassign_to,
      NULL,
      v_uid,
      NULL
    );

    RETURN jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'reassigned_to', p_reassign_to);
  END IF;

  -- Prevent self-approval unless rule explicitly allows it
  IF v_req.requester_id = v_uid AND NOT v_allow_self THEN
    RAISE EXCEPTION 'SELF_APPROVAL_BLOCKED: Users cannot approve, reject, or return their own requests unless an administrator explicitly enables self-approval on the matching approval rule.';
  END IF;

  -- Action: REJECT (mandatory reason)
  IF p_action = 'reject' THEN
    IF p_comment IS NULL OR char_length(btrim(p_comment)) < 3 THEN
      RAISE EXCEPTION 'REJECTION_REASON_REQUIRED: A rejection reason is mandatory.';
    END IF;

    UPDATE public.request_approval_steps
    SET status = 'rejected', acted_by = v_uid, acted_at = now(), decision_comment = btrim(p_comment), updated_at = now()
    WHERE id = v_step.id;

    UPDATE public.request_approval_steps
    SET status = 'skipped', updated_at = now()
    WHERE request_id = v_req.id AND status = 'waiting';

    UPDATE public.operational_requests
    SET
      status = 'rejected',
      rejection_reason = btrim(p_comment),
      current_approver_role = NULL,
      current_approver_id = NULL,
      updated_at = now()
    WHERE id = v_req.id;

    -- Release pending leave days
    IF v_req.request_type = 'leave' THEN
      v_leave_emp := COALESCE(v_req.employee_id, v_req.requester_id);
      v_leave_type := COALESCE(v_req.details->>'leave_type', 'annual');
      v_leave_days := COALESCE((v_req.details->>'days')::numeric, v_req.quantity, 0);
      v_leave_year := COALESCE(EXTRACT(YEAR FROM v_req.start_date)::integer, EXTRACT(YEAR FROM now())::integer);
      UPDATE public.employee_leave_balances
      SET pending_days = GREATEST(0, pending_days - v_leave_days), updated_at = now()
      WHERE employee_id = v_leave_emp AND leave_year = v_leave_year AND leave_type = v_leave_type;
    END IF;

    PERFORM private.log_request_audit(v_req.id, v_uid, 'rejected', v_prev_status, 'rejected', btrim(p_comment), jsonb_build_object('step_order', v_step.step_order, 'step_name', v_step.step_name));

    PERFORM private.notify_request_event(
      v_req.id,
      'request_rejected',
      format('Request Rejected: %s', v_req.request_number),
      format('%s rejected "%s": %s', COALESCE(v_profile.full_name, v_profile.email), v_req.title, btrim(p_comment)),
      'critical',
      v_req.requester_id,
      NULL,
      NULL,
      NULL
    );

    RETURN jsonb_build_object('request_id', v_req.id, 'status', 'rejected');
  END IF;

  -- Action: RETURN FOR CHANGES (mandatory reason)
  IF p_action = 'return_for_changes' THEN
    IF p_comment IS NULL OR char_length(btrim(p_comment)) < 3 THEN
      RAISE EXCEPTION 'RETURN_REASON_REQUIRED: Please specify what changes are required before returning the request.';
    END IF;

    UPDATE public.request_approval_steps
    SET status = 'returned', acted_by = v_uid, acted_at = now(), decision_comment = btrim(p_comment), updated_at = now()
    WHERE id = v_step.id;

    UPDATE public.request_approval_steps
    SET status = 'skipped', updated_at = now()
    WHERE request_id = v_req.id AND status = 'waiting';

    UPDATE public.operational_requests
    SET
      status = 'returned_for_changes',
      return_reason = btrim(p_comment),
      current_approver_role = NULL,
      current_approver_id = NULL,
      updated_at = now()
    WHERE id = v_req.id;

    -- Release pending leave days until resubmitted
    IF v_req.request_type = 'leave' THEN
      v_leave_emp := COALESCE(v_req.employee_id, v_req.requester_id);
      v_leave_type := COALESCE(v_req.details->>'leave_type', 'annual');
      v_leave_days := COALESCE((v_req.details->>'days')::numeric, v_req.quantity, 0);
      v_leave_year := COALESCE(EXTRACT(YEAR FROM v_req.start_date)::integer, EXTRACT(YEAR FROM now())::integer);
      UPDATE public.employee_leave_balances
      SET pending_days = GREATEST(0, pending_days - v_leave_days), updated_at = now()
      WHERE employee_id = v_leave_emp AND leave_year = v_leave_year AND leave_type = v_leave_type;
    END IF;

    PERFORM private.log_request_audit(v_req.id, v_uid, 'returned_for_changes', v_prev_status, 'returned_for_changes', btrim(p_comment), jsonb_build_object('step_order', v_step.step_order, 'step_name', v_step.step_name));

    PERFORM private.notify_request_event(
      v_req.id,
      'returned_for_changes',
      format('Changes Requested: %s', v_req.request_number),
      format('%s returned "%s" for changes: %s', COALESCE(v_profile.full_name, v_profile.email), v_req.title, btrim(p_comment)),
      'warning',
      v_req.requester_id,
      NULL,
      NULL,
      NULL
    );

    RETURN jsonb_build_object('request_id', v_req.id, 'status', 'returned_for_changes');
  END IF;

  -- Action: APPROVE
  IF p_action = 'approve' THEN
    -- Enforce approval authority limit for financial requests unless admin/md or non-final review step
    IF v_req.request_type IN ('payment', 'procurement', 'expense', 'maintenance', 'fuel')
       AND COALESCE(v_req.amount_usd, 0) > 0
       AND v_profile.role NOT IN ('admin', 'md') THEN
      -- Check if this is the final step OR step requires authority limit
      SELECT * INTO v_next_step
      FROM public.request_approval_steps
      WHERE request_id = v_req.id AND step_order > v_step.step_order AND status = 'waiting'
      ORDER BY step_order ASC
      LIMIT 1;

      IF (v_next_step.id IS NULL OR COALESCE(v_step.min_authority_limit_usd, 0) > 0)
         AND COALESCE(v_profile.approval_limit_usd, 0) < v_req.amount_usd THEN
        RAISE EXCEPTION 'APPROVAL_LIMIT_EXCEEDED: Request value (USD %) exceeds your approval authority limit (USD %). Please escalate or reassign to a higher authority.',
          to_char(v_req.amount_usd, 'FM999,999,990.00'),
          to_char(COALESCE(v_profile.approval_limit_usd, 0), 'FM999,999,990.00');
      END IF;
    END IF;

    UPDATE public.request_approval_steps
    SET status = 'approved', acted_by = v_uid, acted_at = now(), decision_comment = NULLIF(btrim(COALESCE(p_comment, '')), ''), updated_at = now()
    WHERE id = v_step.id;

    -- Find next waiting step
    SELECT * INTO v_next_step
    FROM public.request_approval_steps
    WHERE request_id = v_req.id AND step_order > v_step.step_order AND status = 'waiting'
    ORDER BY step_order ASC
    LIMIT 1
    FOR UPDATE;

    IF v_next_step.id IS NOT NULL THEN
      UPDATE public.request_approval_steps
      SET
        status = 'pending',
        sla_due_at = now() + make_interval(hours => COALESCE(v_next_step.sla_hours, 24)),
        updated_at = now()
      WHERE id = v_next_step.id;

      UPDATE public.operational_requests
      SET
        status = 'under_review',
        current_step_order = v_next_step.step_order,
        current_approver_role = v_next_step.approver_role,
        current_approver_id = v_next_step.assigned_to,
        due_at = now() + make_interval(hours => COALESCE(v_next_step.sla_hours, 24)),
        updated_at = now()
      WHERE id = v_req.id;

      PERFORM private.log_request_audit(
        v_req.id, v_uid, 'step_approved', v_prev_status, 'under_review',
        COALESCE(NULLIF(btrim(COALESCE(p_comment, '')), ''), format('Approved step %s (%s); routed to %s', v_step.step_order, v_step.step_name, v_next_step.step_name)),
        jsonb_build_object('step_order', v_step.step_order, 'next_step_order', v_next_step.step_order, 'next_approver_role', v_next_step.approver_role)
      );

      PERFORM private.notify_request_event(
        v_req.id,
        'approval_assigned',
        format('Approval Required (Step %s/%s): %s', v_next_step.step_order, v_req.total_steps, v_req.request_number),
        format('%s approved "%s". Now awaiting %s.', COALESCE(v_profile.full_name, v_profile.email), v_req.title, v_next_step.step_name),
        CASE WHEN v_req.priority IN ('high', 'critical') THEN 'warning' ELSE 'info' END,
        v_next_step.assigned_to,
        CASE WHEN v_next_step.assigned_to IS NULL THEN v_next_step.approver_role ELSE NULL END,
        v_req.requester_id,
        format('step:%s:%s:%s', v_req.id, v_next_step.step_order, extract(epoch FROM now())::bigint)
      );

      RETURN jsonb_build_object('request_id', v_req.id, 'status', 'under_review', 'next_step', v_next_step.step_order);
    ELSE
      -- Final approval reached!
      UPDATE public.operational_requests
      SET
        status = 'approved',
        approved_at = now(),
        current_approver_role = NULL,
        current_approver_id = NULL,
        -- IMPORTANT: Never auto-post to Sage; transition Sage-connected requests to pending_review
        sage_posting_status = CASE
          WHEN COALESCE(v_template.sage_connected, false) THEN 'pending_review'
          ELSE sage_posting_status
        END,
        updated_at = now()
      WHERE id = v_req.id;

      -- Move leave days from pending to taken
      IF v_req.request_type = 'leave' THEN
        v_leave_emp := COALESCE(v_req.employee_id, v_req.requester_id);
        v_leave_type := COALESCE(v_req.details->>'leave_type', 'annual');
        v_leave_days := COALESCE((v_req.details->>'days')::numeric, v_req.quantity, 0);
        v_leave_year := COALESCE(EXTRACT(YEAR FROM v_req.start_date)::integer, EXTRACT(YEAR FROM now())::integer);
        UPDATE public.employee_leave_balances
        SET
          pending_days = GREATEST(0, pending_days - v_leave_days),
          taken_days = taken_days + v_leave_days,
          updated_at = now()
        WHERE employee_id = v_leave_emp AND leave_year = v_leave_year AND leave_type = v_leave_type;
      END IF;

      PERFORM private.log_request_audit(
        v_req.id, v_uid, 'approved', v_prev_status, 'approved',
        COALESCE(NULLIF(btrim(COALESCE(p_comment, '')), ''), format('Final approval completed at step %s (%s)', v_step.step_order, v_step.step_name)),
        jsonb_build_object('step_order', v_step.step_order, 'sage_posting_status', CASE WHEN COALESCE(v_template.sage_connected, false) THEN 'pending_review' ELSE 'not_applicable' END)
      );

      PERFORM private.notify_request_event(
        v_req.id,
        'request_approved',
        format('Request Approved: %s', v_req.request_number),
        format('"%s" has received final approval from %s.', v_req.title, COALESCE(v_profile.full_name, v_profile.email)),
        'success',
        v_req.requester_id,
        NULL,
        NULL,
        NULL
      );

      RETURN jsonb_build_object('request_id', v_req.id, 'status', 'approved');
    END IF;
  END IF;

  RAISE EXCEPTION 'Unsupported action: %', p_action;
END;
$$;

-- 18D. Update Sage Integration Status RPC (strictly controlled; never auto-posts to Sage)
CREATE OR REPLACE FUNCTION public.update_request_sage_status(
  p_request_id uuid,
  p_sage_document_id text DEFAULT NULL,
  p_sage_transaction_type text DEFAULT NULL,
  p_sage_posting_status text DEFAULT NULL,
  p_sage_payment_status text DEFAULT NULL,
  p_sage_error_message text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_profile public.profiles%ROWTYPE;
  v_req public.operational_requests%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF v_profile.role NOT IN ('admin', 'md', 'finance', 'accountant') THEN
    RAISE EXCEPTION 'Only Finance or Administrators can update Sage integration records.';
  END IF;

  SELECT * INTO v_req FROM public.operational_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found';
  END IF;

  UPDATE public.operational_requests
  SET
    sage_document_id = COALESCE(NULLIF(btrim(p_sage_document_id), ''), sage_document_id),
    sage_transaction_type = COALESCE(NULLIF(btrim(p_sage_transaction_type), ''), sage_transaction_type),
    sage_posting_status = COALESCE(p_sage_posting_status, sage_posting_status),
    sage_payment_status = COALESCE(p_sage_payment_status, sage_payment_status),
    sage_error_message = CASE
      WHEN COALESCE(p_sage_posting_status, sage_posting_status) IN ('posted', 'pending_review', 'not_ready') THEN NULL
      ELSE COALESCE(p_sage_error_message, sage_error_message)
    END,
    sage_last_sync_at = now(),
    updated_at = now()
  WHERE id = v_req.id;

  PERFORM private.log_request_audit(
    v_req.id,
    v_uid,
    'sage_status_updated',
    v_req.status,
    v_req.status,
    format('Sage status updated: posting=%s, payment=%s%s',
      COALESCE(p_sage_posting_status, v_req.sage_posting_status),
      COALESCE(p_sage_payment_status, v_req.sage_payment_status),
      CASE WHEN p_sage_error_message IS NOT NULL AND btrim(p_sage_error_message) <> '' THEN ' | ' || btrim(p_sage_error_message) ELSE '' END
    ),
    jsonb_build_object(
      'sage_document_id', p_sage_document_id,
      'sage_transaction_type', p_sage_transaction_type,
      'sage_posting_status', p_sage_posting_status,
      'sage_payment_status', p_sage_payment_status,
      'sage_error_message', p_sage_error_message
    )
  );

  IF COALESCE(p_sage_posting_status, '') IN ('failed', 'exception') THEN
    PERFORM private.notify_request_event(
      v_req.id,
      'sage_posting_failed',
      format('Sage Exception: %s', v_req.request_number),
      format('Sage reconciliation/posting failed for "%s": %s', v_req.title, COALESCE(p_sage_error_message, 'Unmatched or failed Sage record')),
      'critical',
      NULL,
      'finance',
      NULL,
      NULL
    );
  END IF;

  IF COALESCE(p_sage_payment_status, '') = 'paid' THEN
    PERFORM private.notify_request_event(
      v_req.id,
      'payment_completed',
      format('Payment Paid in Sage: %s', v_req.request_number),
      format('"%s" (%s %s) has been marked Paid (Sage Ref: %s).', v_req.title, v_req.currency, v_req.amount, COALESCE(p_sage_document_id, v_req.sage_document_id, 'Recorded')),
      'success',
      v_req.requester_id,
      NULL,
      NULL,
      NULL
    );
  END IF;

  RETURN jsonb_build_object('request_id', v_req.id, 'sage_posting_status', COALESCE(p_sage_posting_status, v_req.sage_posting_status), 'sage_payment_status', COALESCE(p_sage_payment_status, v_req.sage_payment_status));
END;
$$;

-- 18E. Create Maintenance Work Order from Approved Maintenance Request
CREATE OR REPLACE FUNCTION public.create_work_order_from_request(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_profile public.profiles%ROWTYPE;
  v_req public.operational_requests%ROWTYPE;
  v_wo_id uuid;
  v_wo_num text;
  v_next_seq integer;
  v_work_type text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF v_profile.role NOT IN ('admin', 'md', 'maintenance', 'maintenance_tech', 'production_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Only Maintenance or Operations leads can generate a work order from a request.';
  END IF;

  SELECT * INTO v_req FROM public.operational_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR v_req.request_type <> 'maintenance' THEN
    RAISE EXCEPTION 'Maintenance request not found.';
  END IF;

  IF v_req.linked_work_order_id IS NOT NULL THEN
    RETURN jsonb_build_object('work_order_id', v_req.linked_work_order_id, 'already_exists', true);
  END IF;

  IF v_req.status NOT IN ('approved', 'processing', 'partially_completed') THEN
    RAISE EXCEPTION 'Maintenance request must be approved before generating a Work Order.';
  END IF;

  IF v_req.machine_id IS NULL THEN
    RAISE EXCEPTION 'An asset/machine must be linked on the maintenance request to create a Work Order.';
  END IF;

  SELECT COALESCE(MAX(NULLIF(regexp_replace(wo_number, '[^0-9]', '', 'g'), '')::integer), 0) + 1
  INTO v_next_seq
  FROM public.maintenance_work_orders;

  v_wo_num := 'WO-' || lpad(v_next_seq::text, 5, '0');
  v_work_type := CASE WHEN COALESCE(v_req.details->>'work_category', 'breakdown') = 'planned' THEN 'preventive' ELSE 'breakdown' END;

  INSERT INTO public.maintenance_work_orders (
    wo_number, machine_id, branch_id, work_type, priority, status, title, description,
    reported_by, scheduled_date, estimated_duration_minutes, downtime_minutes, production_impact_qty,
    labor_cost, parts_cost, total_cost, notes
  ) VALUES (
    v_wo_num,
    v_req.machine_id,
    v_req.branch_id,
    v_work_type,
    v_req.priority,
    'open',
    v_req.title,
    COALESCE(v_req.description, ''),
    v_req.requester_id,
    COALESCE(v_req.required_by_date, current_date),
    COALESCE((v_req.details->>'estimated_downtime_hours')::numeric * 60, 60)::integer,
    0,
    0,
    0,
    0,
    COALESCE(v_req.amount, 0),
    format('Generated from PlantControl Request %s (%s)', v_req.request_number, COALESCE(v_req.plant_area, 'Plant'))
  )
  RETURNING id INTO v_wo_id;

  UPDATE public.operational_requests
  SET
    linked_work_order_id = v_wo_id,
    status = CASE WHEN status = 'approved' THEN 'processing' ELSE status END,
    updated_at = now()
  WHERE id = v_req.id;

  PERFORM private.log_request_audit(
    v_req.id, v_uid, 'work_order_created', v_req.status,
    CASE WHEN v_req.status = 'approved' THEN 'processing' ELSE v_req.status END,
    format('Created linked Maintenance Work Order %s', v_wo_num),
    jsonb_build_object('work_order_id', v_wo_id, 'wo_number', v_wo_num)
  );

  RETURN jsonb_build_object('work_order_id', v_wo_id, 'wo_number', v_wo_num, 'already_exists', false);
END;
$$;

-- 18F. Record Fuel Issue & Variance RPC
CREATE OR REPLACE FUNCTION public.record_fuel_issue(
  p_request_id uuid,
  p_issued_litres numeric,
  p_unit_price numeric DEFAULT 0,
  p_current_odometer numeric DEFAULT NULL,
  p_previous_odometer numeric DEFAULT NULL,
  p_voucher_number text DEFAULT NULL,
  p_pump_station text DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_profile public.profiles%ROWTYPE;
  v_req public.operational_requests%ROWTYPE;
  v_issue_id uuid;
  v_requested numeric;
  v_new_status text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF v_profile.role NOT IN ('admin', 'md', 'logistics', 'warehouse_manager', 'supervisor', 'department_manager', 'finance') THEN
    RAISE EXCEPTION 'Your role (%) is not permitted to record fuel issue.', v_profile.role;
  END IF;

  SELECT * INTO v_req FROM public.operational_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR v_req.request_type <> 'fuel' THEN
    RAISE EXCEPTION 'Fuel request not found.';
  END IF;

  IF v_req.status NOT IN ('approved', 'processing', 'partially_completed') THEN
    RAISE EXCEPTION 'Fuel request must be approved before recording fuel issue.';
  END IF;

  v_requested := COALESCE((v_req.details->>'quantity_litres')::numeric, v_req.quantity, 0);

  INSERT INTO public.fuel_issue_records (
    request_id, voucher_number, vehicle_or_equipment, driver_or_operator, fuel_type,
    requested_litres, issued_litres, unit_price, currency,
    previous_odometer, current_odometer, expected_kml, pump_station, issued_by, notes
  ) VALUES (
    v_req.id,
    COALESCE(NULLIF(btrim(p_voucher_number), ''), 'FUEL-' || to_char(now(), 'YYYYMMDD-HH24MI')),
    COALESCE(v_req.details->>'vehicle_or_equipment', v_req.title),
    COALESCE(v_req.details->>'driver_or_operator', v_req.employee_name),
    COALESCE(v_req.details->>'fuel_type', 'diesel'),
    v_requested,
    p_issued_litres,
    COALESCE(p_unit_price, 0),
    v_req.currency,
    COALESCE(p_previous_odometer, NULLIF(v_req.details->>'previous_odometer', '')::numeric),
    COALESCE(p_current_odometer, NULLIF(v_req.details->>'odometer_reading', '')::numeric),
    NULLIF(v_req.details->>'expected_kml', '')::numeric,
    p_pump_station,
    v_uid,
    p_notes
  )
  RETURNING id INTO v_issue_id;

  v_new_status := CASE
    WHEN v_requested > 0 AND p_issued_litres < v_requested THEN 'partially_completed'
    ELSE 'completed'
  END;

  UPDATE public.operational_requests
  SET
    status = v_new_status,
    completed_at = CASE WHEN v_new_status = 'completed' THEN now() ELSE completed_at END,
    details = details || jsonb_build_object(
      'actual_issued_litres', p_issued_litres,
      'fuel_voucher_number', COALESCE(NULLIF(btrim(p_voucher_number), ''), 'FUEL-' || to_char(now(), 'YYYYMMDD-HH24MI')),
      'fuel_variance_litres', (p_issued_litres - v_requested)
    ),
    updated_at = now()
  WHERE id = v_req.id;

  PERFORM private.log_request_audit(
    v_req.id, v_uid, 'fuel_issued', v_req.status, v_new_status,
    format('Issued %s L (requested %s L, variance %s L)', p_issued_litres, v_requested, (p_issued_litres - v_requested)),
    jsonb_build_object('issue_id', v_issue_id, 'issued_litres', p_issued_litres, 'requested_litres', v_requested)
  );

  RETURN jsonb_build_object('issue_id', v_issue_id, 'status', v_new_status, 'variance_litres', (p_issued_litres - v_requested));
END;
$$;

-- 18G. Flag Overdue Requests & Emit Notifications Idempotently
CREATE OR REPLACE FUNCTION public.check_overdue_operational_requests()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_row RECORD;
  v_count integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN 0;
  END IF;

  FOR v_row IN
    SELECT r.id, r.request_number, r.title, r.requester_id, r.current_approver_role, r.current_approver_id, r.due_at
    FROM public.operational_requests r
    WHERE r.status IN ('submitted', 'under_review')
      AND r.due_at IS NOT NULL
      AND r.due_at < now()
    LIMIT 50
  LOOP
    PERFORM private.notify_request_event(
      v_row.id,
      'request_overdue',
      format('Overdue Approval: %s', v_row.request_number),
      format('"%s" passed its SLA due time (%s) and requires attention.', v_row.title, to_char(v_row.due_at, 'DD Mon YYYY HH24:MI')),
      'warning',
      v_row.current_approver_id,
      CASE WHEN v_row.current_approver_id IS NULL THEN v_row.current_approver_role ELSE NULL END,
      NULL,
      format('overdue:%s:%s', v_row.id, to_char(current_date, 'YYYY-MM-DD'))
    );
    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.validate_leave_request(uuid, text, date, date, numeric, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.submit_operational_request(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.act_on_operational_request(uuid, text, text, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.update_request_sage_status(uuid, text, text, text, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.create_work_order_from_request(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.record_fuel_issue(uuid, numeric, numeric, numeric, numeric, text, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.check_overdue_operational_requests() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.validate_leave_request(uuid, text, date, date, numeric, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_operational_request(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.act_on_operational_request(uuid, text, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_request_sage_status(uuid, text, text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_work_order_from_request(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_fuel_issue(uuid, numeric, numeric, numeric, numeric, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.check_overdue_operational_requests() TO authenticated;

-- ============================================================================
-- 19. Reporting & Power BI Views (WITH security_invoker = true)
-- ============================================================================
CREATE OR REPLACE VIEW public.v_requests_reporting_summary
WITH (security_invoker = true) AS
SELECT
  r.id,
  r.request_number,
  r.request_type,
  r.status,
  r.priority,
  r.department,
  r.cost_centre,
  r.plant_area,
  r.gl_account,
  r.title,
  r.amount,
  r.currency,
  r.amount_usd,
  r.requester_id,
  req_p.full_name AS requester_name,
  r.supplier_id,
  COALESCE(s.name, r.supplier_name) AS supplier_name,
  r.machine_id,
  m.name AS machine_name,
  r.sage_document_id,
  r.sage_posting_status,
  r.sage_payment_status,
  r.sage_last_sync_at,
  r.submitted_at,
  r.approved_at,
  r.completed_at,
  r.due_at,
  r.created_at,
  CASE
    WHEN r.submitted_at IS NOT NULL AND r.approved_at IS NOT NULL
      THEN round(EXTRACT(EPOCH FROM (r.approved_at - r.submitted_at)) / 3600.0, 2)
    ELSE NULL
  END AS approval_turnaround_hours,
  (r.status IN ('submitted', 'under_review') AND r.due_at IS NOT NULL AND r.due_at < now()) AS is_overdue
FROM public.operational_requests r
LEFT JOIN public.profiles req_p ON req_p.id = r.requester_id
LEFT JOIN public.suppliers s ON s.id = r.supplier_id
LEFT JOIN public.machines m ON m.id = r.machine_id;

CREATE OR REPLACE VIEW public.v_fuel_variance_report
WITH (security_invoker = true) AS
SELECT
  f.id AS issue_id,
  r.id AS request_id,
  r.request_number,
  r.department,
  r.cost_centre,
  f.voucher_number,
  f.vehicle_or_equipment,
  f.driver_or_operator,
  f.fuel_type,
  f.requested_litres,
  f.issued_litres,
  f.variance_litres,
  f.variance_pct,
  f.total_cost,
  f.currency,
  f.previous_odometer,
  f.current_odometer,
  f.distance_or_hours,
  f.expected_kml,
  f.actual_kml,
  f.issued_at
FROM public.fuel_issue_records f
JOIN public.operational_requests r ON r.id = f.request_id;

CREATE OR REPLACE VIEW public.v_maintenance_cost_by_asset
WITH (security_invoker = true) AS
SELECT
  r.machine_id,
  COALESCE(m.name, 'Unassigned Asset') AS asset_name,
  COALESCE(m.code, 'N/A') AS asset_code,
  COALESCE(r.plant_area, 'General Plant') AS plant_area,
  count(r.id) AS total_requests,
  count(r.id) FILTER (WHERE COALESCE(r.details->>'work_category', 'breakdown') = 'breakdown') AS breakdown_count,
  count(r.id) FILTER (WHERE r.status IN ('submitted', 'under_review', 'approved', 'processing')) AS open_count,
  COALESCE(sum(r.amount_usd), 0) AS total_estimated_cost_usd
FROM public.operational_requests r
LEFT JOIN public.machines m ON m.id = r.machine_id
WHERE r.request_type = 'maintenance'
  AND r.status NOT IN ('draft', 'cancelled', 'rejected')
GROUP BY r.machine_id, m.name, m.code, r.plant_area;

CREATE OR REPLACE VIEW public.v_sage_reconciliation_exceptions
WITH (security_invoker = true) AS
SELECT
  r.id,
  r.request_number,
  r.request_type,
  r.status AS workflow_status,
  r.title,
  r.department,
  r.amount,
  r.currency,
  r.amount_usd,
  COALESCE(s.name, r.supplier_name) AS supplier_name,
  COALESCE(s.sage_code, r.sage_supplier_code) AS sage_supplier_code,
  r.sage_document_id,
  r.sage_transaction_type,
  r.sage_posting_status,
  r.sage_payment_status,
  r.sage_last_sync_at,
  r.sage_error_message,
  r.approved_at,
  r.updated_at
FROM public.operational_requests r
LEFT JOIN public.suppliers s ON s.id = r.supplier_id
WHERE r.sage_posting_status IN ('pending_review', 'failed', 'exception')
   OR r.sage_payment_status = 'failed'
   OR (r.status = 'approved' AND r.request_type IN ('payment', 'procurement', 'expense') AND r.sage_posting_status <> 'posted');

GRANT SELECT ON public.v_requests_reporting_summary TO authenticated;
GRANT SELECT ON public.v_fuel_variance_report TO authenticated;
GRANT SELECT ON public.v_maintenance_cost_by_asset TO authenticated;
GRANT SELECT ON public.v_sage_reconciliation_exceptions TO authenticated;

-- ============================================================================
-- 20. Seed Hyperfeeds Departments, Request Templates & Default Approval Rules
-- ============================================================================
INSERT INTO public.request_departments (code, name, cost_centre, default_gl_prefix) VALUES
  ('ADMIN',  'Administration',       'CC-ADM-001', '6100'),
  ('FIN',    'Finance',              'CC-FIN-001', '6200'),
  ('HR',     'Human Resources',      'CC-HR-001',  '6300'),
  ('PROD',   'Production',           'CC-PRD-001', '5100'),
  ('MAINT',  'Maintenance',          'CC-MNT-001', '5200'),
  ('LOG',    'Logistics & Fleet',    'CC-LOG-001', '5300'),
  ('WHSE',   'Warehouse & Stores',   'CC-WHS-001', '5400'),
  ('PROC',   'Procurement',          'CC-PRC-001', '5500'),
  ('QA',     'Quality Assurance',    'CC-QA-001',  '5600'),
  ('SALES',  'Sales & CRM',          'CC-SLS-001', '6400')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.request_templates (
  request_type, name, description, category, icon, default_sla_hours,
  requires_attachment, attachment_required_above_usd, required_document_labels, sage_connected, default_currency
) VALUES
  (
    'leave', 'Leave Request',
    'Annual, sick, study, family responsibility or unpaid leave with live balance & overlap validation and Supervisor + HR routing.',
    'People & HR', 'CalendarDays', 48,
    false, NULL, ARRAY['Medical Certificate (Sick > 2 days)', 'Study Timetable (Study Leave)'], false, 'USD'
  ),
  (
    'payment', 'Payment Request',
    'Supplier or payee disbursement request with GL account, cost centre, supporting invoice/quote, Finance review, Management approval and Sage payment tracking.',
    'Finance & Payables', 'CreditCard', 48,
    true, 0, ARRAY['Supplier Invoice or Proforma', 'Approved Quote / PO'], true, 'USD'
  ),
  (
    'fuel', 'Fuel Request',
    'Fleet vehicle or plant equipment fuel requisition with odometer/hours capture, Supervisor approval, pump issue logging and variance tracking.',
    'Fleet & Logistics', 'Fuel', 12,
    false, NULL, ARRAY['Trip Sheet / Dispatch Reference'], false, 'USD'
  ),
  (
    'maintenance', 'Maintenance Request',
    'Breakdown or planned plant maintenance requisition linked to Machines, Spares inventory, Work Orders, Procurement and Payment workflows.',
    'Engineering & Plant', 'Wrench', 24,
    false, 2500, ARRAY['Asset Breakdown Photo', 'Contractor Quotation'], false, 'USD'
  ),
  (
    'procurement', 'Procurement Request',
    'Goods or services requisition with multi-supplier quote comparison, budget check, PO & Goods Received linkage and Sage reconciliation.',
    'Supply Chain', 'ShoppingCart', 48,
    false, 1000, ARRAY['Supplier Quotations (min. 2-3)', 'Technical Specification'], true, 'USD'
  ),
  (
    'expense', 'General Expense Claim',
    'Employee business expense reimbursement with mandatory receipt upload, Manager review, Finance verification and payout tracking.',
    'Finance & Staff', 'Receipt', 48,
    true, 0, ARRAY['Tax Invoice / Receipt'], true, 'USD'
  )
ON CONFLICT (request_type) DO NOTHING;

-- Seed default configurable approval rules (idempotent by name)
INSERT INTO public.request_approval_rules (
  name, description, request_type, department, min_amount_usd, max_amount_usd, priority_order, allow_self_approval, steps
)
SELECT v.name, v.description, v.request_type, v.department, v.min_amount_usd, v.max_amount_usd, v.priority_order, false, v.steps
FROM (
  VALUES
    (
      'Leave — Standard Supervisor & HR Approval',
      'All leave requests route first to Department Manager/Supervisor, then HR for balance & compliance sign-off.',
      'leave', NULL, 0::numeric, NULL::numeric, 10,
      '[{"step_order":1,"step_name":"Department Manager Review","approver_role":"department_manager","min_authority_limit_usd":0,"sla_hours":24},{"step_order":2,"step_name":"HR Approval & Register","approver_role":"hr","min_authority_limit_usd":0,"sla_hours":24}]'::jsonb
    ),
    (
      'Payment — Standard (Up to USD 5,000)',
      'Finance verification followed by Department Manager or Finance approval for payments up to USD 5,000.',
      'payment', NULL, 0::numeric, 5000::numeric, 10,
      '[{"step_order":1,"step_name":"Finance Verification & GL Check","approver_role":"finance","min_authority_limit_usd":0,"sla_hours":24},{"step_order":2,"step_name":"Department Manager Approval","approver_role":"department_manager","min_authority_limit_usd":1,"sla_hours":24}]'::jsonb
    ),
    (
      'Payment — High Value (Over USD 5,000)',
      'Payments above USD 5,000 require Finance Review, Department Manager endorsement, and Executive (MD/Admin) sign-off.',
      'payment', NULL, 5000.01::numeric, NULL::numeric, 5,
      '[{"step_order":1,"step_name":"Finance Review & Compliance","approver_role":"finance","min_authority_limit_usd":0,"sla_hours":24},{"step_order":2,"step_name":"Executive / MD Final Approval","approver_role":"md","min_authority_limit_usd":5000,"sla_hours":24}]'::jsonb
    ),
    (
      'Fuel — Logistics & Fleet Approval',
      'Vehicle and plant equipment fuel requisitions route to Logistics / Fleet Supervisor for approval before issue.',
      'fuel', NULL, 0::numeric, NULL::numeric, 10,
      '[{"step_order":1,"step_name":"Logistics / Supervisor Approval","approver_role":"logistics","min_authority_limit_usd":0,"sla_hours":12}]'::jsonb
    ),
    (
      'Maintenance — Operational (Up to USD 2,500)',
      'Routine and breakdown plant maintenance requests route to Maintenance Manager for technical sign-off and work order release.',
      'maintenance', NULL, 0::numeric, 2500::numeric, 10,
      '[{"step_order":1,"step_name":"Maintenance Manager Review","approver_role":"maintenance","min_authority_limit_usd":0,"sla_hours":12}]'::jsonb
    ),
    (
      'Maintenance — Major / Capex (Over USD 2,500)',
      'High-cost plant repairs route to Maintenance Manager followed by Finance cost approval.',
      'maintenance', NULL, 2500.01::numeric, NULL::numeric, 5,
      '[{"step_order":1,"step_name":"Maintenance Technical Sign-off","approver_role":"maintenance","min_authority_limit_usd":0,"sla_hours":12},{"step_order":2,"step_name":"Finance Cost Approval","approver_role":"finance","min_authority_limit_usd":2500,"sla_hours":24}]'::jsonb
    ),
    (
      'Procurement — Standard (Up to USD 5,000)',
      'Department Manager review followed by Finance budget verification for standard procurement.',
      'procurement', NULL, 0::numeric, 5000::numeric, 10,
      '[{"step_order":1,"step_name":"Department Manager Endorsement","approver_role":"department_manager","min_authority_limit_usd":0,"sla_hours":24},{"step_order":2,"step_name":"Finance Budget & PO Approval","approver_role":"finance","min_authority_limit_usd":1,"sla_hours":24}]'::jsonb
    ),
    (
      'Procurement — Major (Over USD 5,000)',
      'Procurement above USD 5,000 routes through Department Manager, Finance review, and Executive (MD/Admin) approval.',
      'procurement', NULL, 5000.01::numeric, NULL::numeric, 5,
      '[{"step_order":1,"step_name":"Department Manager Endorsement","approver_role":"department_manager","min_authority_limit_usd":0,"sla_hours":24},{"step_order":2,"step_name":"Finance Review","approver_role":"finance","min_authority_limit_usd":0,"sla_hours":24},{"step_order":3,"step_name":"Executive / MD Approval","approver_role":"md","min_authority_limit_usd":5000,"sla_hours":24}]'::jsonb
    ),
    (
      'Expense Claim — Manager & Finance Approval',
      'Employee expense claims require Department Manager verification followed by Finance reimbursement approval.',
      'expense', NULL, 0::numeric, NULL::numeric, 10,
      '[{"step_order":1,"step_name":"Line Manager Verification","approver_role":"department_manager","min_authority_limit_usd":0,"sla_hours":24},{"step_order":2,"step_name":"Finance Reimbursement Approval","approver_role":"finance","min_authority_limit_usd":1,"sla_hours":24}]'::jsonb
    )
) AS v(name, description, request_type, department, min_amount_usd, max_amount_usd, priority_order, steps)
WHERE NOT EXISTS (SELECT 1 FROM public.request_approval_rules r WHERE r.name = v.name);
