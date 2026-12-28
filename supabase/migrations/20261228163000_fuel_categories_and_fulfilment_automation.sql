-- ============================================================================
-- PlantControl Requests & Approvals — Fuel Vehicle Categories & Automated Handoffs
-- Migration: 20261228163000_fuel_categories_and_fulfilment_automation.sql
-- Scope: Purely additive & LIVE-safe (ON CONFLICT DO NOTHING, IF NOT EXISTS).
--   1. Supports Company Trucks, Company Small Cars, Personal Cars (Fuel Benefit),
--      and Plant Equipment / Generators on Fuel Requests.
--   2. Adds employee_fuel_allowances table & validate_fuel_benefit_request RPC.
--   3. Adds sub_category matching to request_approval_rules so each fuel type
--      automatically routes to its exact responsible approvers.
--   4. Enhances post-approval automation so approved requests automatically notify
--      the responsible fulfilment owner (Logistics for fuel issue, Finance for
--      payment/expense payout, Maintenance for Work Order execution) until closed.
-- ============================================================================

-- 1. Add optional sub_category condition on request_approval_rules (NULL = applies to all)
ALTER TABLE public.request_approval_rules
  ADD COLUMN IF NOT EXISTS sub_category text;

-- 2. Add vehicle_category & benefit_period to fuel_issue_records
ALTER TABLE public.fuel_issue_records
  ADD COLUMN IF NOT EXISTS vehicle_category text NOT NULL DEFAULT 'company_truck'
    CHECK (vehicle_category IN ('company_truck', 'company_small_car', 'personal_car_benefit', 'plant_equipment')),
  ADD COLUMN IF NOT EXISTS benefit_period text;

CREATE INDEX IF NOT EXISTS idx_fuel_issue_records_category
  ON public.fuel_issue_records (vehicle_category, issued_at DESC);

-- 3. Employee Monthly Fuel Benefit Allowances (for Personal Cars with Fuel Benefit)
CREATE TABLE IF NOT EXISTS public.employee_fuel_allowances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  vehicle_registration text,
  vehicle_make_model text,
  fuel_type text NOT NULL DEFAULT 'petrol' CHECK (fuel_type IN ('diesel', 'petrol', 'lp_gas')),
  monthly_limit_litres numeric(10,2) NOT NULL DEFAULT 150 CHECK (monthly_limit_litres >= 0),
  monthly_limit_usd numeric(12,2),
  is_active boolean NOT NULL DEFAULT true,
  notes text,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id)
);

ALTER TABLE public.employee_fuel_allowances ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "fuel_allowances_select" ON public.employee_fuel_allowances;
CREATE POLICY "fuel_allowances_select" ON public.employee_fuel_allowances
  FOR SELECT TO authenticated
  USING (
    employee_id = (SELECT auth.uid())
    OR (SELECT private.current_user_role()) IN ('admin', 'md', 'hr', 'finance', 'accountant', 'logistics', 'department_manager')
  );

DROP POLICY IF EXISTS "fuel_allowances_insert_admin_hr" ON public.employee_fuel_allowances;
CREATE POLICY "fuel_allowances_insert_admin_hr" ON public.employee_fuel_allowances
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT private.current_user_role()) IN ('admin', 'md', 'hr', 'finance'));

DROP POLICY IF EXISTS "fuel_allowances_update_admin_hr" ON public.employee_fuel_allowances;
CREATE POLICY "fuel_allowances_update_admin_hr" ON public.employee_fuel_allowances
  FOR UPDATE TO authenticated
  USING ((SELECT private.current_user_role()) IN ('admin', 'md', 'hr', 'finance'))
  WITH CHECK ((SELECT private.current_user_role()) IN ('admin', 'md', 'hr', 'finance'));

DROP POLICY IF EXISTS "fuel_allowances_delete_admin" ON public.employee_fuel_allowances;
CREATE POLICY "fuel_allowances_delete_admin" ON public.employee_fuel_allowances
  FOR DELETE TO authenticated
  USING ((SELECT private.user_is_request_admin()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.employee_fuel_allowances TO authenticated;

-- 4. Live Fuel Benefit Allowance Validation RPC
CREATE OR REPLACE FUNCTION public.validate_fuel_benefit_request(
  p_employee_id uuid,
  p_benefit_period text,
  p_requested_litres numeric,
  p_exclude_request_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_period text := COALESCE(NULLIF(btrim(p_benefit_period), ''), to_char(now(), 'YYYY-MM'));
  v_allowance public.employee_fuel_allowances%ROWTYPE;
  v_has_config boolean := false;
  v_limit numeric := 150;
  v_used numeric := 0;
  v_pending numeric := 0;
  v_remaining numeric := 0;
  v_warnings text[] := '{}';
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;

  SELECT * INTO v_allowance
  FROM public.employee_fuel_allowances
  WHERE employee_id = p_employee_id AND is_active = true;

  IF FOUND THEN
    v_has_config := true;
    v_limit := COALESCE(v_allowance.monthly_limit_litres, 150);
  END IF;

  SELECT
    COALESCE(SUM(CASE WHEN r.status IN ('approved', 'processing', 'partially_completed', 'completed')
      THEN COALESCE((r.details->>'actual_issued_litres')::numeric, (r.details->>'quantity_litres')::numeric, r.quantity, 0) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN r.status IN ('submitted', 'under_review')
      THEN COALESCE((r.details->>'quantity_litres')::numeric, r.quantity, 0) ELSE 0 END), 0)
  INTO v_used, v_pending
  FROM public.operational_requests r
  WHERE r.request_type = 'fuel'
    AND COALESCE(r.details->>'vehicle_category', '') = 'personal_car_benefit'
    AND COALESCE(r.employee_id, r.requester_id) = p_employee_id
    AND COALESCE(r.details->>'benefit_period', to_char(r.created_at, 'YYYY-MM')) = v_period
    AND (p_exclude_request_id IS NULL OR r.id <> p_exclude_request_id)
    AND r.status NOT IN ('draft', 'rejected', 'cancelled');

  v_remaining := GREATEST(0, v_limit - v_used - v_pending);

  IF NOT v_has_config THEN
    v_warnings := array_append(v_warnings, 'No custom personal fuel benefit cap configured for this employee; defaulting to 150 L/month (HR/Finance will verify eligibility).');
  END IF;
  IF COALESCE(p_requested_litres, 0) > (v_limit - v_used - v_pending) THEN
    v_warnings := array_append(v_warnings, format('Requested %s L exceeds remaining %s monthly fuel benefit (%s L remaining of %s L cap). Finance/HR approval is required for excess.', p_requested_litres, v_period, v_remaining, v_limit));
  END IF;

  RETURN jsonb_build_object(
    'has_configured_allowance', v_has_config,
    'benefit_period', v_period,
    'vehicle_registration', v_allowance.vehicle_registration,
    'vehicle_make_model', v_allowance.vehicle_make_model,
    'fuel_type', COALESCE(v_allowance.fuel_type, 'petrol'),
    'monthly_limit_litres', v_limit,
    'used_litres', v_used,
    'pending_litres', v_pending,
    'remaining_litres', v_remaining,
    'exceeds_allowance', COALESCE(p_requested_litres, 0) > (v_limit - v_used - v_pending),
    'warnings', to_jsonb(v_warnings)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.validate_fuel_benefit_request(uuid, text, numeric, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.validate_fuel_benefit_request(uuid, text, numeric, uuid) TO authenticated;

-- 5. Update submit_operational_request to match sub_category (e.g. fuel vehicle_category)
CREATE OR REPLACE FUNCTION public.submit_operational_request(p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_req public.operational_requests%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_template public.request_templates%ROWTYPE;
  v_rule public.request_approval_rules%ROWTYPE;
  v_att_count integer; v_dup_number text; v_leave_check jsonb; v_steps jsonb; v_step jsonb;
  v_step_order integer; v_first_role text; v_first_assignee uuid; v_first_sla integer;
  v_prev_status text; v_fingerprint text; v_leave_type text; v_leave_days numeric;
  v_leave_emp uuid; v_leave_year integer; v_total_steps integer := 0;
  v_sub_category text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  SELECT * INTO v_req FROM public.operational_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found'; END IF;
  IF v_req.requester_id <> v_uid AND v_profile.role NOT IN ('admin', 'md') THEN
    RAISE EXCEPTION 'Only the requester or an administrator can submit this request';
  END IF;
  IF v_req.status NOT IN ('draft', 'returned_for_changes') THEN
    RAISE EXCEPTION 'Request % cannot be submitted from status %', v_req.request_number, v_req.status;
  END IF;

  v_prev_status := v_req.status;
  v_sub_category := COALESCE(
    NULLIF(v_req.details->>'vehicle_category', ''),
    NULLIF(v_req.details->>'work_category', ''),
    NULLIF(v_req.details->>'leave_type', ''),
    NULLIF(v_req.details->>'category', '')
  );

  v_fingerprint := md5(
    COALESCE(v_req.request_type, '') || '|' || lower(btrim(COALESCE(v_req.title, ''))) || '|' ||
    COALESCE(v_req.amount::text, '0') || '|' || COALESCE(v_req.currency, 'USD') || '|' ||
    COALESCE(v_req.supplier_id::text, COALESCE(v_req.supplier_name, '')) || '|' ||
    COALESCE(v_req.start_date::text, '') || '|' || COALESCE(v_req.end_date::text, '') || '|' ||
    COALESCE(v_req.required_by_date::text, '')
  );

  SELECT r.request_number INTO v_dup_number
  FROM public.operational_requests r
  WHERE r.id <> v_req.id AND r.requester_id = v_req.requester_id AND r.duplicate_fingerprint = v_fingerprint
    AND r.status IN ('submitted', 'under_review', 'approved', 'processing')
    AND r.created_at >= now() - interval '7 days'
  LIMIT 1;

  IF v_dup_number IS NOT NULL THEN
    RAISE EXCEPTION 'DUPLICATE_SUBMISSION: An active identical request (%) already exists for this requester within the last 7 days.', v_dup_number;
  END IF;

  SELECT * INTO v_template FROM public.request_templates WHERE request_type = v_req.request_type;
  SELECT count(*) INTO v_att_count FROM public.request_attachments WHERE request_id = v_req.id;

  IF v_template.id IS NOT NULL THEN
    IF v_template.requires_attachment AND v_att_count = 0 THEN
      RAISE EXCEPTION 'ATTACHMENT_REQUIRED: % requires at least one supporting document before submission.', v_template.name;
    END IF;
    IF v_template.attachment_required_above_usd IS NOT NULL AND COALESCE(v_req.amount_usd, 0) >= v_template.attachment_required_above_usd AND v_att_count = 0 THEN
      RAISE EXCEPTION 'ATTACHMENT_REQUIRED: Requests of USD % or more require supporting documentation before submission.', v_template.attachment_required_above_usd;
    END IF;
  END IF;

  IF v_req.request_type = 'leave' THEN
    v_leave_emp := COALESCE(v_req.employee_id, v_req.requester_id);
    v_leave_type := COALESCE(v_req.details->>'leave_type', 'annual');
    v_leave_days := COALESCE((v_req.details->>'days')::numeric, v_req.quantity, 0);
    v_leave_year := COALESCE(EXTRACT(YEAR FROM v_req.start_date)::integer, EXTRACT(YEAR FROM now())::integer);

    IF v_leave_type = 'sick' AND v_leave_days > 2 AND v_att_count = 0 THEN
      RAISE EXCEPTION 'ATTACHMENT_REQUIRED: Sick leave exceeding 2 days requires a medical certificate attachment.';
    END IF;

    v_leave_check := public.validate_leave_request(v_leave_emp, v_leave_type, v_req.start_date, v_req.end_date, v_leave_days, v_req.id);
    IF NOT COALESCE((v_leave_check->>'valid')::boolean, false) THEN
      RAISE EXCEPTION 'LEAVE_VALIDATION_FAILED: %', (SELECT string_agg(val, ' ') FROM jsonb_array_elements_text(v_leave_check->'errors') AS val);
    END IF;

    UPDATE public.employee_leave_balances SET pending_days = pending_days + v_leave_days, updated_at = now()
    WHERE employee_id = v_leave_emp AND leave_year = v_leave_year AND leave_type = v_leave_type;
  END IF;

  SELECT * INTO v_rule
  FROM public.request_approval_rules r
  WHERE r.is_active = true AND r.request_type = v_req.request_type
    AND (r.sub_category IS NULL OR lower(r.sub_category) = lower(COALESCE(v_sub_category, '')))
    AND (r.department IS NULL OR lower(r.department) = lower(v_req.department))
    AND (r.cost_centre IS NULL OR lower(r.cost_centre) = lower(COALESCE(v_req.cost_centre, '')))
    AND (r.plant_area IS NULL OR lower(r.plant_area) = lower(COALESCE(v_req.plant_area, '')))
    AND (r.requester_role IS NULL OR r.requester_role = v_profile.role)
    AND (r.supplier_id IS NULL OR r.supplier_id = v_req.supplier_id)
    AND COALESCE(v_req.amount_usd, 0) >= r.min_amount_usd
    AND (r.max_amount_usd IS NULL OR COALESCE(v_req.amount_usd, 0) <= r.max_amount_usd)
  ORDER BY
    (CASE WHEN r.sub_category IS NOT NULL THEN 2 ELSE 0 END +
     CASE WHEN r.supplier_id IS NOT NULL THEN 1 ELSE 0 END + CASE WHEN r.plant_area IS NOT NULL THEN 1 ELSE 0 END +
     CASE WHEN r.cost_centre IS NOT NULL THEN 1 ELSE 0 END + CASE WHEN r.department IS NOT NULL THEN 1 ELSE 0 END +
     CASE WHEN r.requester_role IS NOT NULL THEN 1 ELSE 0 END) DESC,
    r.priority_order ASC, r.min_amount_usd DESC
  LIMIT 1;

  IF v_rule.id IS NOT NULL AND jsonb_array_length(v_rule.steps) > 0 THEN
    v_steps := v_rule.steps;
  ELSE
    v_steps := jsonb_build_array(jsonb_build_object('step_order', 1, 'step_name', 'Department / Management Approval', 'approver_role', 'department_manager', 'sla_hours', COALESCE(v_template.default_sla_hours, 48), 'min_authority_limit_usd', 0));
  END IF;

  DELETE FROM public.request_approval_steps WHERE request_id = v_req.id;
  v_total_steps := jsonb_array_length(v_steps);

  FOR v_step IN SELECT * FROM jsonb_array_elements(v_steps) ORDER BY (value->>'step_order')::integer ASC LOOP
    v_step_order := COALESCE((v_step->>'step_order')::integer, 1);
    INSERT INTO public.request_approval_steps (
      request_id, step_order, step_name, approver_role, assigned_to, min_authority_limit_usd, status, sla_hours, sla_due_at
    ) VALUES (
      v_req.id, v_step_order, COALESCE(v_step->>'step_name', 'Approval Step ' || v_step_order),
      COALESCE(v_step->>'approver_role', 'department_manager'), NULLIF(v_step->>'approver_user_id', '')::uuid,
      COALESCE((v_step->>'min_authority_limit_usd')::numeric, 0),
      CASE WHEN v_step_order = 1 THEN 'pending' ELSE 'waiting' END,
      COALESCE((v_step->>'sla_hours')::integer, COALESCE(v_template.default_sla_hours, 48)),
      CASE WHEN v_step_order = 1 THEN now() + make_interval(hours => COALESCE((v_step->>'sla_hours')::integer, COALESCE(v_template.default_sla_hours, 48))) ELSE NULL END
    );
    IF v_step_order = 1 THEN
      v_first_role := COALESCE(v_step->>'approver_role', 'department_manager');
      v_first_assignee := NULLIF(v_step->>'approver_user_id', '')::uuid;
      v_first_sla := COALESCE((v_step->>'sla_hours')::integer, COALESCE(v_template.default_sla_hours, 48));
    END IF;
  END LOOP;

  UPDATE public.operational_requests
  SET status = 'under_review', template_id = COALESCE(template_id, v_template.id), matched_rule_id = v_rule.id,
    submitted_at = COALESCE(submitted_at, now()), due_at = now() + make_interval(hours => COALESCE(v_first_sla, 48)),
    current_step_order = 1, total_steps = v_total_steps, current_approver_role = v_first_role, current_approver_id = v_first_assignee,
    duplicate_fingerprint = v_fingerprint, return_reason = NULL,
    sage_posting_status = CASE WHEN COALESCE(v_template.sage_connected, false) THEN 'not_ready' ELSE 'not_applicable' END,
    sage_payment_status = CASE WHEN request_type IN ('payment', 'expense', 'procurement') THEN 'unpaid' ELSE 'not_applicable' END,
    updated_at = now()
  WHERE id = v_req.id;

  PERFORM private.log_request_audit(
    v_req.id, v_uid, CASE WHEN v_prev_status = 'returned_for_changes' THEN 'resubmitted' ELSE 'submitted' END,
    v_prev_status, 'under_review', format('Submitted for %s-step approval via rule: %s', v_total_steps, COALESCE(v_rule.name, 'Default Routing')),
    jsonb_build_object('rule_id', v_rule.id, 'rule_name', v_rule.name, 'sub_category', v_sub_category, 'first_approver_role', v_first_role)
  );

  PERFORM private.notify_request_event(
    v_req.id, 'approval_assigned', format('Approval Required: %s', v_req.request_number),
    format('%s (%s) submitted "%s" for %s approval.', COALESCE(v_profile.full_name, v_profile.email), v_req.department, v_req.title, replace(v_first_role, '_', ' ')),
    CASE WHEN v_req.priority IN ('high', 'critical') THEN 'warning' ELSE 'info' END,
    v_first_assignee, CASE WHEN v_first_assignee IS NULL THEN v_first_role ELSE NULL END, v_req.requester_id,
    format('step:%s:1:%s', v_req.id, extract(epoch FROM now())::bigint)
  );

  RETURN jsonb_build_object('request_id', v_req.id, 'request_number', v_req.request_number, 'status', 'under_review', 'matched_rule', COALESCE(v_rule.name, 'Default Routing'), 'total_steps', v_total_steps, 'current_approver_role', v_first_role);
END;
$$;

-- 6. Enhance act_on_operational_request to automatically notify fulfilment owners on final approval
CREATE OR REPLACE FUNCTION public.act_on_operational_request(
  p_request_id uuid, p_action text, p_comment text DEFAULT NULL, p_reassign_to uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_profile public.profiles%ROWTYPE;
  v_req public.operational_requests%ROWTYPE;
  v_step public.request_approval_steps%ROWTYPE;
  v_next_step public.request_approval_steps%ROWTYPE;
  v_rule public.request_approval_rules%ROWTYPE;
  v_template public.request_templates%ROWTYPE;
  v_allow_self boolean := false; v_new_status text; v_prev_status text; v_can_act boolean := false;
  v_leave_emp uuid; v_leave_type text; v_leave_days numeric; v_leave_year integer; v_assignee_name text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  SELECT * INTO v_req FROM public.operational_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found'; END IF;
  v_prev_status := v_req.status;

  IF v_req.matched_rule_id IS NOT NULL THEN
    SELECT * INTO v_rule FROM public.request_approval_rules WHERE id = v_req.matched_rule_id;
    v_allow_self := COALESCE(v_rule.allow_self_approval, false);
  END IF;
  SELECT * INTO v_template FROM public.request_templates WHERE request_type = v_req.request_type;

  SELECT * INTO v_step FROM public.request_approval_steps
  WHERE request_id = v_req.id AND status = 'pending' ORDER BY step_order ASC LIMIT 1 FOR UPDATE;

  IF p_action = 'cancel' THEN
    IF v_req.requester_id <> v_uid AND v_profile.role NOT IN ('admin', 'md') THEN
      RAISE EXCEPTION 'Only the requester or an administrator can cancel this request';
    END IF;
    IF v_req.status IN ('completed', 'cancelled') THEN
      RAISE EXCEPTION 'Request % is already %', v_req.request_number, v_req.status;
    END IF;
    IF v_req.request_type = 'leave' AND v_req.status IN ('submitted', 'under_review') THEN
      v_leave_emp := COALESCE(v_req.employee_id, v_req.requester_id);
      v_leave_type := COALESCE(v_req.details->>'leave_type', 'annual');
      v_leave_days := COALESCE((v_req.details->>'days')::numeric, v_req.quantity, 0);
      v_leave_year := COALESCE(EXTRACT(YEAR FROM v_req.start_date)::integer, EXTRACT(YEAR FROM now())::integer);
      UPDATE public.employee_leave_balances SET pending_days = GREATEST(0, pending_days - v_leave_days), updated_at = now()
      WHERE employee_id = v_leave_emp AND leave_year = v_leave_year AND leave_type = v_leave_type;
    END IF;
    UPDATE public.request_approval_steps SET status = 'cancelled', updated_at = now() WHERE request_id = v_req.id AND status IN ('pending', 'waiting');
    UPDATE public.operational_requests SET status = 'cancelled', current_approver_role = NULL, current_approver_id = NULL, updated_at = now() WHERE id = v_req.id;
    PERFORM private.log_request_audit(v_req.id, v_uid, 'cancelled', v_prev_status, 'cancelled', p_comment);
    RETURN jsonb_build_object('request_id', v_req.id, 'status', 'cancelled');
  END IF;

  IF p_action = 'escalate' THEN
    IF NOT private.user_can_view_request(v_req.id) THEN RAISE EXCEPTION 'Access denied'; END IF;
    IF v_step.id IS NOT NULL THEN
      UPDATE public.request_approval_steps SET escalated = true, approver_role = 'md', assigned_to = NULL, updated_at = now() WHERE id = v_step.id;
      UPDATE public.operational_requests SET current_approver_role = 'md', current_approver_id = NULL, priority = 'critical', updated_at = now() WHERE id = v_req.id;
    END IF;
    PERFORM private.log_request_audit(v_req.id, v_uid, 'escalated', v_prev_status, v_req.status, COALESCE(p_comment, 'Escalated for urgent management review'));
    PERFORM private.notify_request_event(v_req.id, CASE WHEN v_req.request_type = 'maintenance' THEN 'maintenance_escalated' ELSE 'approval_assigned' END, format('Escalated: %s', v_req.request_number), format('"%s" was escalated by %s. %s', v_req.title, COALESCE(v_profile.full_name, v_profile.email), COALESCE(p_comment, '')), 'critical', NULL, 'admin', v_uid, NULL);
    PERFORM private.notify_request_event(v_req.id, CASE WHEN v_req.request_type = 'maintenance' THEN 'maintenance_escalated' ELSE 'approval_assigned' END, format('Escalated: %s', v_req.request_number), format('"%s" was escalated by %s. %s', v_req.title, COALESCE(v_profile.full_name, v_profile.email), COALESCE(p_comment, '')), 'critical', NULL, 'md', v_uid, NULL);
    RETURN jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'escalated', true);
  END IF;

  IF p_action IN ('mark_processing', 'mark_partially_completed', 'mark_completed') THEN
    IF v_profile.role NOT IN ('admin','md','finance','accountant','hr','maintenance','logistics','procurement','department_manager','production_manager','warehouse_manager') THEN
      RAISE EXCEPTION 'Your role (%) is not permitted to update fulfilment status', v_profile.role;
    END IF;
    IF v_req.status NOT IN ('approved', 'processing', 'partially_completed') THEN
      RAISE EXCEPTION 'Request must be approved before fulfilment updates (current status: %)', v_req.status;
    END IF;
    v_new_status := CASE p_action WHEN 'mark_processing' THEN 'processing' WHEN 'mark_partially_completed' THEN 'partially_completed' ELSE 'completed' END;
    UPDATE public.operational_requests
    SET status = v_new_status, completed_at = CASE WHEN v_new_status = 'completed' THEN now() ELSE completed_at END,
      sage_payment_status = CASE WHEN v_new_status = 'completed' AND request_type IN ('payment', 'expense') AND sage_payment_status = 'unpaid' THEN 'paid' ELSE sage_payment_status END,
      updated_at = now()
    WHERE id = v_req.id;
    PERFORM private.log_request_audit(v_req.id, v_uid, p_action, v_prev_status, v_new_status, p_comment);
    IF v_new_status = 'completed' THEN
      PERFORM private.notify_request_event(
        v_req.id,
        CASE WHEN v_req.request_type IN ('payment', 'expense') THEN 'payment_completed' ELSE 'request_approved' END,
        format('Completed: %s', v_req.request_number),
        format('"%s" has been marked completed by %s.', v_req.title, COALESCE(v_profile.full_name, v_profile.email)),
        'success', v_req.requester_id, NULL, NULL, NULL
      );
    END IF;
    RETURN jsonb_build_object('request_id', v_req.id, 'status', v_new_status);
  END IF;

  IF v_req.status NOT IN ('submitted', 'under_review') OR v_step.id IS NULL THEN
    RAISE EXCEPTION 'Request % has no active approval step awaiting action (status: %)', v_req.request_number, v_req.status;
  END IF;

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

  IF p_action = 'reassign' THEN
    IF p_reassign_to IS NULL THEN RAISE EXCEPTION 'A target approver must be selected to reassign this step.'; END IF;
    IF p_reassign_to = v_req.requester_id AND NOT v_allow_self THEN
      RAISE EXCEPTION 'SELF_APPROVAL_BLOCKED: Cannot reassign approval step to the requester unless self-approval is enabled on the rule.';
    END IF;
    SELECT full_name INTO v_assignee_name FROM public.profiles WHERE id = p_reassign_to;
    IF v_assignee_name IS NULL THEN RAISE EXCEPTION 'Target approver profile not found.'; END IF;
    UPDATE public.request_approval_steps SET reassigned_from = COALESCE(assigned_to, v_uid), assigned_to = p_reassign_to, updated_at = now() WHERE id = v_step.id;
    UPDATE public.operational_requests SET current_approver_id = p_reassign_to, updated_at = now() WHERE id = v_req.id;
    PERFORM private.log_request_audit(v_req.id, v_uid, 'reassigned', v_prev_status, v_req.status, COALESCE(p_comment, format('Reassigned step "%s" to %s', v_step.step_name, v_assignee_name)), jsonb_build_object('step_id', v_step.id, 'reassigned_to', p_reassign_to, 'assignee_name', v_assignee_name));
    PERFORM private.notify_request_event(v_req.id, 'approval_assigned', format('Approval Reassigned to You: %s', v_req.request_number), format('%s reassigned "%s" (%s) to you for review.', COALESCE(v_profile.full_name, v_profile.email), v_req.title, v_step.step_name), 'info', p_reassign_to, NULL, v_uid, NULL);
    RETURN jsonb_build_object('request_id', v_req.id, 'status', v_req.status, 'reassigned_to', p_reassign_to);
  END IF;

  IF v_req.requester_id = v_uid AND NOT v_allow_self THEN
    RAISE EXCEPTION 'SELF_APPROVAL_BLOCKED: Users cannot approve, reject, or return their own requests unless an administrator explicitly enables self-approval on the matching approval rule.';
  END IF;

  IF p_action = 'reject' THEN
    IF p_comment IS NULL OR char_length(btrim(p_comment)) < 3 THEN
      RAISE EXCEPTION 'REJECTION_REASON_REQUIRED: A rejection reason is mandatory.';
    END IF;
    UPDATE public.request_approval_steps SET status = 'rejected', acted_by = v_uid, acted_at = now(), decision_comment = btrim(p_comment), updated_at = now() WHERE id = v_step.id;
    UPDATE public.request_approval_steps SET status = 'skipped', updated_at = now() WHERE request_id = v_req.id AND status = 'waiting';
    UPDATE public.operational_requests SET status = 'rejected', rejection_reason = btrim(p_comment), current_approver_role = NULL, current_approver_id = NULL, updated_at = now() WHERE id = v_req.id;
    IF v_req.request_type = 'leave' THEN
      v_leave_emp := COALESCE(v_req.employee_id, v_req.requester_id);
      v_leave_type := COALESCE(v_req.details->>'leave_type', 'annual');
      v_leave_days := COALESCE((v_req.details->>'days')::numeric, v_req.quantity, 0);
      v_leave_year := COALESCE(EXTRACT(YEAR FROM v_req.start_date)::integer, EXTRACT(YEAR FROM now())::integer);
      UPDATE public.employee_leave_balances SET pending_days = GREATEST(0, pending_days - v_leave_days), updated_at = now()
      WHERE employee_id = v_leave_emp AND leave_year = v_leave_year AND leave_type = v_leave_type;
    END IF;
    PERFORM private.log_request_audit(v_req.id, v_uid, 'rejected', v_prev_status, 'rejected', btrim(p_comment), jsonb_build_object('step_order', v_step.step_order, 'step_name', v_step.step_name));
    PERFORM private.notify_request_event(v_req.id, 'request_rejected', format('Request Rejected: %s', v_req.request_number), format('%s rejected "%s": %s', COALESCE(v_profile.full_name, v_profile.email), v_req.title, btrim(p_comment)), 'critical', v_req.requester_id, NULL, NULL, NULL);
    RETURN jsonb_build_object('request_id', v_req.id, 'status', 'rejected');
  END IF;

  IF p_action = 'return_for_changes' THEN
    IF p_comment IS NULL OR char_length(btrim(p_comment)) < 3 THEN
      RAISE EXCEPTION 'RETURN_REASON_REQUIRED: Please specify what changes are required before returning the request.';
    END IF;
    UPDATE public.request_approval_steps SET status = 'returned', acted_by = v_uid, acted_at = now(), decision_comment = btrim(p_comment), updated_at = now() WHERE id = v_step.id;
    UPDATE public.request_approval_steps SET status = 'skipped', updated_at = now() WHERE request_id = v_req.id AND status = 'waiting';
    UPDATE public.operational_requests SET status = 'returned_for_changes', return_reason = btrim(p_comment), current_approver_role = NULL, current_approver_id = NULL, updated_at = now() WHERE id = v_req.id;
    IF v_req.request_type = 'leave' THEN
      v_leave_emp := COALESCE(v_req.employee_id, v_req.requester_id);
      v_leave_type := COALESCE(v_req.details->>'leave_type', 'annual');
      v_leave_days := COALESCE((v_req.details->>'days')::numeric, v_req.quantity, 0);
      v_leave_year := COALESCE(EXTRACT(YEAR FROM v_req.start_date)::integer, EXTRACT(YEAR FROM now())::integer);
      UPDATE public.employee_leave_balances SET pending_days = GREATEST(0, pending_days - v_leave_days), updated_at = now()
      WHERE employee_id = v_leave_emp AND leave_year = v_leave_year AND leave_type = v_leave_type;
    END IF;
    PERFORM private.log_request_audit(v_req.id, v_uid, 'returned_for_changes', v_prev_status, 'returned_for_changes', btrim(p_comment), jsonb_build_object('step_order', v_step.step_order, 'step_name', v_step.step_name));
    PERFORM private.notify_request_event(v_req.id, 'returned_for_changes', format('Changes Requested: %s', v_req.request_number), format('%s returned "%s" for changes: %s', COALESCE(v_profile.full_name, v_profile.email), v_req.title, btrim(p_comment)), 'warning', v_req.requester_id, NULL, NULL, NULL);
    RETURN jsonb_build_object('request_id', v_req.id, 'status', 'returned_for_changes');
  END IF;

  IF p_action = 'approve' THEN
    IF v_req.request_type IN ('payment', 'procurement', 'expense', 'maintenance', 'fuel')
       AND COALESCE(v_req.amount_usd, 0) > 0 AND v_profile.role NOT IN ('admin', 'md') THEN
      SELECT * INTO v_next_step FROM public.request_approval_steps WHERE request_id = v_req.id AND step_order > v_step.step_order AND status = 'waiting' ORDER BY step_order ASC LIMIT 1;
      IF (v_next_step.id IS NULL OR COALESCE(v_step.min_authority_limit_usd, 0) > 0) AND COALESCE(v_profile.approval_limit_usd, 0) < v_req.amount_usd THEN
        RAISE EXCEPTION 'APPROVAL_LIMIT_EXCEEDED: Request value (USD %) exceeds your approval authority limit (USD %). Please escalate or reassign to a higher authority.',
          to_char(v_req.amount_usd, 'FM999,999,990.00'), to_char(COALESCE(v_profile.approval_limit_usd, 0), 'FM999,999,990.00');
      END IF;
    END IF;

    UPDATE public.request_approval_steps SET status = 'approved', acted_by = v_uid, acted_at = now(), decision_comment = NULLIF(btrim(COALESCE(p_comment, '')), ''), updated_at = now() WHERE id = v_step.id;

    SELECT * INTO v_next_step FROM public.request_approval_steps WHERE request_id = v_req.id AND step_order > v_step.step_order AND status = 'waiting' ORDER BY step_order ASC LIMIT 1 FOR UPDATE;

    IF v_next_step.id IS NOT NULL THEN
      UPDATE public.request_approval_steps SET status = 'pending', sla_due_at = now() + make_interval(hours => COALESCE(v_next_step.sla_hours, 24)), updated_at = now() WHERE id = v_next_step.id;
      UPDATE public.operational_requests SET status = 'under_review', current_step_order = v_next_step.step_order, current_approver_role = v_next_step.approver_role, current_approver_id = v_next_step.assigned_to, due_at = now() + make_interval(hours => COALESCE(v_next_step.sla_hours, 24)), updated_at = now() WHERE id = v_req.id;
      PERFORM private.log_request_audit(v_req.id, v_uid, 'step_approved', v_prev_status, 'under_review', COALESCE(NULLIF(btrim(COALESCE(p_comment, '')), ''), format('Approved step %s (%s); routed to %s', v_step.step_order, v_step.step_name, v_next_step.step_name)), jsonb_build_object('step_order', v_step.step_order, 'next_step_order', v_next_step.step_order, 'next_approver_role', v_next_step.approver_role));
      PERFORM private.notify_request_event(v_req.id, 'approval_assigned', format('Approval Required (Step %s/%s): %s', v_next_step.step_order, v_req.total_steps, v_req.request_number), format('%s approved "%s". Now awaiting %s.', COALESCE(v_profile.full_name, v_profile.email), v_req.title, v_next_step.step_name), CASE WHEN v_req.priority IN ('high', 'critical') THEN 'warning' ELSE 'info' END, v_next_step.assigned_to, CASE WHEN v_next_step.assigned_to IS NULL THEN v_next_step.approver_role ELSE NULL END, v_req.requester_id, format('step:%s:%s:%s', v_req.id, v_next_step.step_order, extract(epoch FROM now())::bigint));
      RETURN jsonb_build_object('request_id', v_req.id, 'status', 'under_review', 'next_step', v_next_step.step_order);
    ELSE
      -- Final approval reached: update status and automatically trigger operational fulfilment handoff
      UPDATE public.operational_requests
      SET status = 'approved', approved_at = now(), current_approver_role = NULL, current_approver_id = NULL,
        sage_posting_status = CASE WHEN COALESCE(v_template.sage_connected, false) THEN 'pending_review' ELSE sage_posting_status END,
        updated_at = now()
      WHERE id = v_req.id;

      IF v_req.request_type = 'leave' THEN
        v_leave_emp := COALESCE(v_req.employee_id, v_req.requester_id);
        v_leave_type := COALESCE(v_req.details->>'leave_type', 'annual');
        v_leave_days := COALESCE((v_req.details->>'days')::numeric, v_req.quantity, 0);
        v_leave_year := COALESCE(EXTRACT(YEAR FROM v_req.start_date)::integer, EXTRACT(YEAR FROM now())::integer);
        UPDATE public.employee_leave_balances SET pending_days = GREATEST(0, pending_days - v_leave_days), taken_days = taken_days + v_leave_days, updated_at = now()
        WHERE employee_id = v_leave_emp AND leave_year = v_leave_year AND leave_type = v_leave_type;
      END IF;

      PERFORM private.log_request_audit(v_req.id, v_uid, 'approved', v_prev_status, 'approved', COALESCE(NULLIF(btrim(COALESCE(p_comment, '')), ''), format('Final approval completed at step %s (%s)', v_step.step_order, v_step.step_name)), jsonb_build_object('step_order', v_step.step_order, 'sage_posting_status', CASE WHEN COALESCE(v_template.sage_connected, false) THEN 'pending_review' ELSE 'not_applicable' END));
      PERFORM private.notify_request_event(v_req.id, 'request_approved', format('Request Approved: %s', v_req.request_number), format('"%s" has received final approval from %s.', v_req.title, COALESCE(v_profile.full_name, v_profile.email)), 'success', v_req.requester_id, NULL, NULL, NULL);

      -- Automated post-approval fulfilment handoff notifications to the responsible operational team
      IF v_req.request_type = 'fuel' THEN
        PERFORM private.notify_request_event(v_req.id, 'approval_assigned', format('Fuel Ready for Issue: %s', v_req.request_number), format('Approved fuel requisition (%s L) for "%s" is ready to dispense and log voucher.', COALESCE(v_req.details->>'quantity_litres', v_req.quantity::text, '0'), v_req.title), 'info', NULL, 'logistics', v_uid, format('fulfil:%s', v_req.id));
      ELSIF v_req.request_type IN ('payment', 'expense', 'procurement') THEN
        PERFORM private.notify_request_event(v_req.id, 'approval_assigned', format('Ready for Sage Review & Settlement: %s', v_req.request_number), format('Approved %s "%s" (%s %s) is ready for Finance Sage review and payment processing.', v_req.request_type, v_req.title, v_req.currency, v_req.amount), 'info', NULL, 'finance', v_uid, format('fulfil:%s', v_req.id));
      ELSIF v_req.request_type = 'maintenance' THEN
        PERFORM private.notify_request_event(v_req.id, 'approval_assigned', format('Maintenance Ready for Work Order: %s', v_req.request_number), format('Approved maintenance request "%s" is ready to generate a Work Order and execute.', v_req.title), 'info', NULL, 'maintenance', v_uid, format('fulfil:%s', v_req.id));
      END IF;

      RETURN jsonb_build_object('request_id', v_req.id, 'status', 'approved');
    END IF;
  END IF;

  RAISE EXCEPTION 'Unsupported action: %', p_action;
END;
$$;

-- 7. Update record_fuel_issue to store vehicle_category & benefit_period and notify requester on dispense
CREATE OR REPLACE FUNCTION public.record_fuel_issue(
  p_request_id uuid, p_issued_litres numeric, p_unit_price numeric DEFAULT 0,
  p_current_odometer numeric DEFAULT NULL, p_previous_odometer numeric DEFAULT NULL,
  p_voucher_number text DEFAULT NULL, p_pump_station text DEFAULT NULL, p_notes text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid()); v_profile public.profiles%ROWTYPE;
  v_req public.operational_requests%ROWTYPE; v_issue_id uuid;
  v_requested numeric; v_new_status text; v_voucher text;
  v_veh_cat text; v_benefit_period text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF v_profile.role NOT IN ('admin','md','logistics','warehouse_manager','supervisor','department_manager','finance') THEN RAISE EXCEPTION 'Your role (%) is not permitted to record fuel issue.', v_profile.role; END IF;
  SELECT * INTO v_req FROM public.operational_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR v_req.request_type <> 'fuel' THEN RAISE EXCEPTION 'Fuel request not found.'; END IF;
  IF v_req.status NOT IN ('approved', 'processing', 'partially_completed') THEN RAISE EXCEPTION 'Fuel request must be approved before recording fuel issue.'; END IF;

  v_requested := COALESCE((v_req.details->>'quantity_litres')::numeric, v_req.quantity, 0);
  v_voucher := COALESCE(NULLIF(btrim(p_voucher_number), ''), 'FUEL-' || to_char(now(), 'YYYYMMDD-HH24MI'));
  v_veh_cat := COALESCE(NULLIF(v_req.details->>'vehicle_category', ''), 'company_truck');
  v_benefit_period := NULLIF(v_req.details->>'benefit_period', '');

  INSERT INTO public.fuel_issue_records (
    request_id, voucher_number, vehicle_category, benefit_period, vehicle_or_equipment, driver_or_operator, fuel_type,
    requested_litres, issued_litres, unit_price, currency, previous_odometer, current_odometer, expected_kml, pump_station, issued_by, notes
  ) VALUES (
    v_req.id, v_voucher, v_veh_cat, v_benefit_period, COALESCE(v_req.details->>'vehicle_or_equipment', v_req.title),
    COALESCE(v_req.details->>'driver_or_operator', v_req.employee_name), COALESCE(v_req.details->>'fuel_type', 'diesel'),
    v_requested, p_issued_litres, COALESCE(p_unit_price, 0), v_req.currency,
    COALESCE(p_previous_odometer, NULLIF(v_req.details->>'previous_odometer', '')::numeric),
    COALESCE(p_current_odometer, NULLIF(v_req.details->>'odometer_reading', '')::numeric),
    NULLIF(v_req.details->>'expected_kml', '')::numeric, p_pump_station, v_uid, p_notes
  ) RETURNING id INTO v_issue_id;

  v_new_status := CASE WHEN v_requested > 0 AND p_issued_litres < v_requested THEN 'partially_completed' ELSE 'completed' END;
  UPDATE public.operational_requests
  SET status = v_new_status, completed_at = CASE WHEN v_new_status = 'completed' THEN now() ELSE completed_at END,
    details = details || jsonb_build_object('actual_issued_litres', p_issued_litres, 'fuel_voucher_number', v_voucher, 'fuel_variance_litres', (p_issued_litres - v_requested)),
    updated_at = now()
  WHERE id = v_req.id;

  PERFORM private.log_request_audit(v_req.id, v_uid, 'fuel_issued', v_req.status, v_new_status, format('Issued %s L (%s, voucher %s, variance %s L)', p_issued_litres, replace(v_veh_cat, '_', ' '), v_voucher, (p_issued_litres - v_requested)), jsonb_build_object('issue_id', v_issue_id, 'vehicle_category', v_veh_cat, 'issued_litres', p_issued_litres, 'requested_litres', v_requested));

  PERFORM private.notify_request_event(
    v_req.id, 'request_approved', format('Fuel Issued (%s): %s', v_voucher, v_req.request_number),
    format('%s L dispensed for "%s" (Voucher %s). Status: %s.', p_issued_litres, v_req.title, v_voucher, replace(v_new_status, '_', ' ')),
    'success', v_req.requester_id, NULL, NULL, NULL
  );

  RETURN jsonb_build_object('issue_id', v_issue_id, 'status', v_new_status, 'variance_litres', (p_issued_litres - v_requested), 'vehicle_category', v_veh_cat);
END;
$$;

-- 8. Update v_fuel_variance_report (security_invoker = true) to include vehicle_category & benefit_period
CREATE OR REPLACE VIEW public.v_fuel_variance_report WITH (security_invoker = true) AS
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
  f.issued_at,
  f.vehicle_category,
  f.benefit_period
FROM public.fuel_issue_records f
JOIN public.operational_requests r ON r.id = f.request_id;

GRANT SELECT ON public.v_fuel_variance_report TO authenticated;
REVOKE EXECUTE ON FUNCTION public.submit_operational_request(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.act_on_operational_request(uuid, text, text, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.record_fuel_issue(uuid, numeric, numeric, numeric, numeric, text, text, text) FROM PUBLIC, anon;

-- 9. Seed category-specific Fuel approval rules (purely additive, ON CONFLICT / WHERE NOT EXISTS)
INSERT INTO public.request_approval_rules (
  name, description, request_type, sub_category, department, min_amount_usd, max_amount_usd, priority_order, allow_self_approval, steps
)
SELECT v.name, v.description, v.request_type, v.sub_category, v.department, v.min_amount_usd, v.max_amount_usd, v.priority_order, false, v.steps
FROM (VALUES
  (
    'Fuel — Company Trucks (Fleet & Logistics)',
    'Commercial trucks and haulage fleet route directly to Logistics / Fleet Supervisor for trip verification and fuel release.',
    'fuel', 'company_truck', NULL, 0::numeric, NULL::numeric, 5,
    '[{"step_order":1,"step_name":"Logistics / Fleet Supervisor Approval","approver_role":"logistics","min_authority_limit_usd":0,"sla_hours":12}]'::jsonb
  ),
  (
    'Fuel — Company Small Cars (Pool & Operational)',
    'Company small cars and pool vehicles route to Department Manager for trip verification followed by Logistics for fuel issue.',
    'fuel', 'company_small_car', NULL, 0::numeric, NULL::numeric, 5,
    '[{"step_order":1,"step_name":"Department Manager Verification","approver_role":"department_manager","min_authority_limit_usd":0,"sla_hours":12},{"step_order":2,"step_name":"Logistics Fuel Release","approver_role":"logistics","min_authority_limit_usd":0,"sla_hours":12}]'::jsonb
  ),
  (
    'Fuel — Personal Car Fuel Benefit (HR & Finance)',
    'Staff personal vehicles with fuel benefit route to HR to verify monthly entitlement, then Finance for allowance release before issue.',
    'fuel', 'personal_car_benefit', NULL, 0::numeric, NULL::numeric, 5,
    '[{"step_order":1,"step_name":"HR Fuel Benefit Verification","approver_role":"hr","min_authority_limit_usd":0,"sla_hours":24},{"step_order":2,"step_name":"Finance Fuel Benefit Approval","approver_role":"finance","min_authority_limit_usd":0,"sla_hours":24}]'::jsonb
  ),
  (
    'Fuel — Plant Equipment & Generators',
    'Plant forklifts, loaders and standby generators route to Maintenance / Operations lead for hours check before fuel release.',
    'fuel', 'plant_equipment', NULL, 0::numeric, NULL::numeric, 5,
    '[{"step_order":1,"step_name":"Maintenance / Plant Lead Approval","approver_role":"maintenance","min_authority_limit_usd":0,"sla_hours":12}]'::jsonb
  )
) AS v(name, description, request_type, sub_category, department, min_amount_usd, max_amount_usd, priority_order, steps)
WHERE NOT EXISTS (SELECT 1 FROM public.request_approval_rules r WHERE r.name = v.name);
