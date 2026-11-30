-- Allow bridge two-phase status after prepare (before finance posts to Sage)
DO $$
DECLARE
  v_constraint_name text;
BEGIN
  SELECT conname INTO v_constraint_name
  FROM pg_constraint
  WHERE conrelid = 'public.sync_log'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) ILIKE '%status%';

  IF v_constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.sync_log DROP CONSTRAINT %I', v_constraint_name);
  END IF;
END $$;

ALTER TABLE public.sync_log
  ADD CONSTRAINT sync_log_status_check
  CHECK (status IN (
    'pending',
    'processing',
    'pending_finance_review',
    'success',
    'failed',
    'retry'
  )) NOT VALID;

ALTER TABLE public.production_orders DROP CONSTRAINT IF EXISTS production_orders_status_check;
ALTER TABLE public.production_orders
  ADD CONSTRAINT production_orders_status_check
  CHECK (status IN ('pending', 'pending_finance', 'materials_issued', 'in_progress', 'completed', 'cancelled'));

CREATE OR REPLACE FUNCTION public.trigger_order_materials_issued()
RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.sync_log
    WHERE event_type = 'materials_issued'
      AND reference_id = NEW.id
      AND reference_type = 'production_orders'
      AND status IN ('pending', 'processing', 'pending_finance_review', 'success')
  ) THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.sync_log (
    event_type,
    reference_id,
    reference_type,
    status,
    message,
    details
  ) VALUES (
    'materials_issued',
    NEW.id,
    'production_orders',
    'pending',
    'All materials issued for production order - ready for Sage sync',
    json_build_object(
      'production_order_id', NEW.id,
      'batch_number', NEW.batch_number,
      'status', NEW.status
    )
  );

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_order_materials_issued ON public.production_orders;
CREATE TRIGGER on_order_materials_issued
  AFTER UPDATE ON public.production_orders
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'materials_issued')
  EXECUTE FUNCTION public.trigger_order_materials_issued();

DO $$
BEGIN
  IF to_regprocedure('public.record_production_daily_issues_once(uuid)') IS NULL THEN
    CREATE FUNCTION public.record_production_daily_issues_once(
      p_production_order_id uuid
    ) RETURNS integer
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $fn$
    DECLARE
      v_order public.production_orders%ROWTYPE;
      v_issue record;
      v_existing_count integer;
      v_existing_qty numeric;
      v_inserted integer := 0;
    BEGIN
      IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication is required to record production issues.';
      END IF;

      SELECT * INTO v_order
      FROM public.production_orders
      WHERE id = p_production_order_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Production order % not found', p_production_order_id;
      END IF;

      FOR v_issue IN
        SELECT
          pom.raw_material_id,
          rm.name AS raw_material_name,
          SUM(pom.actual_qty) AS quantity_kg
        FROM public.production_order_materials AS pom
        JOIN public.raw_materials AS rm ON rm.id = pom.raw_material_id
        WHERE pom.production_order_id = p_production_order_id
          AND pom.issued IS TRUE
        GROUP BY pom.raw_material_id, rm.name
        ORDER BY pom.raw_material_id
      LOOP
        IF v_issue.quantity_kg IS NULL OR v_issue.quantity_kg <= 0 THEN
          RAISE EXCEPTION 'Issued quantity is invalid for order % and material %.',
            v_order.batch_number, v_issue.raw_material_name;
        END IF;

        SELECT COUNT(*), MAX(issue.quantity_kg)
          INTO v_existing_count, v_existing_qty
        FROM public.rm_daily_issues AS issue
        WHERE issue.production_order_ref = v_order.batch_number
          AND (
            issue.raw_material_id = v_issue.raw_material_id
            OR (
              issue.raw_material_id IS NULL
              AND issue.raw_material_name = v_issue.raw_material_name
            )
          );

        IF v_existing_count > 1 THEN
          RAISE EXCEPTION
            'Duplicate daily issue records already exist for order % and material %; reconcile them before retrying.',
            v_order.batch_number, v_issue.raw_material_name;
        ELSIF v_existing_count = 1 THEN
          IF v_existing_qty IS NULL OR ABS(v_existing_qty - v_issue.quantity_kg) > 0.00005 THEN
            RAISE EXCEPTION
              'Daily issue record for order % and material % does not match the issued quantity; reconcile it before retrying.',
              v_order.batch_number, v_issue.raw_material_name;
          END IF;

          UPDATE public.rm_daily_issues
          SET raw_material_id = v_issue.raw_material_id
          WHERE production_order_ref = v_order.batch_number
            AND raw_material_id IS NULL
            AND raw_material_name = v_issue.raw_material_name;
        ELSE
          INSERT INTO public.rm_daily_issues (
            issue_date,
            raw_material_name,
            raw_material_id,
            quantity_kg,
            production_order_ref,
            created_by
          ) VALUES (
            CURRENT_DATE,
            v_issue.raw_material_name,
            v_issue.raw_material_id,
            v_issue.quantity_kg,
            v_order.batch_number,
            auth.uid()
          );
          v_inserted := v_inserted + 1;
        END IF;
      END LOOP;

      IF v_inserted = 0 AND NOT EXISTS (
        SELECT 1
        FROM public.production_order_materials
        WHERE production_order_id = p_production_order_id
          AND issued IS TRUE
      ) THEN
        RAISE EXCEPTION 'Production order % has no issued materials to record', v_order.batch_number;
      END IF;

      RETURN v_inserted;
    END;
    $fn$;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.approval_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type text NOT NULL CHECK (entity_type IN ('grn', 'quality_inspection', 'production_order', 'dispatch_order', 'work_order', 'reconciliation_period')),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('submitted', 'approved', 'rejected', 'cancelled', 'reopened')),
  previous_status text,
  new_status text NOT NULL,
  approved_by uuid,
  comments text,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_approval_history_entity ON public.approval_history(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_approval_history_approved_by ON public.approval_history(approved_by);
CREATE INDEX IF NOT EXISTS idx_approval_history_created_at ON public.approval_history(created_at DESC);

ALTER TABLE public.approval_history ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view approval history" ON public.approval_history;
CREATE POLICY "Users can view approval history" ON public.approval_history FOR SELECT USING (true);
DO $$
BEGIN
  IF to_regprocedure('auth.uid()') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Authorized users can insert approval history" ON public.approval_history;
    CREATE POLICY "Authorized users can insert approval history" ON public.approval_history FOR INSERT WITH CHECK ((select auth.uid()) IS NOT NULL);
  END IF;
END $$;

DO $$
BEGIN
  IF to_regprocedure('public.log_approval_action(text,uuid,text,text,text,uuid,text)') IS NULL THEN
    CREATE FUNCTION public.log_approval_action(
      p_entity_type text,
      p_entity_id uuid,
      p_action text,
      p_previous_status text,
      p_new_status text,
      p_approved_by uuid,
      p_comments text DEFAULT NULL
    )
    RETURNS uuid AS $fn$
    DECLARE
      history_id uuid;
    BEGIN
      INSERT INTO public.approval_history (entity_type, entity_id, action, previous_status, new_status, approved_by, comments)
      VALUES (p_entity_type, p_entity_id, p_action, p_previous_status, p_new_status, p_approved_by, p_comments)
      RETURNING id INTO history_id;
      RETURN history_id;
    END;
    $fn$ LANGUAGE plpgsql SECURITY DEFINER;
  END IF;
END $$;

-- Retains the Sage manufacturing-process reference allocated for each MES batch.
ALTER TABLE public.production_orders
  ADD COLUMN IF NOT EXISTS sage_mfp_reference TEXT,
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS rejection_reason text;

CREATE OR REPLACE FUNCTION public.enforce_production_workflow()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    ingredient_count integer;
    issued_count integer;
    has_outputs boolean;
BEGIN
    IF NEW.status IN ('pending_finance', 'materials_issued') AND to_regclass('public.production_order_materials') IS NOT NULL THEN
      SELECT COUNT(*), COUNT(*) FILTER (WHERE issued = true)
        INTO ingredient_count, issued_count
        FROM public.production_order_materials
       WHERE production_order_id = COALESCE(NEW.id, OLD.id);
    ELSE
      ingredient_count := 1;
      issued_count := 1;
    END IF;

    has_outputs := false;
    IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM NEW.status THEN
      has_outputs := COALESCE(NULLIF(to_jsonb(NEW)->>'actual_qty', '')::numeric, 0) > 0;
      IF NOT has_outputs AND to_regclass('public.production_outputs') IS NOT NULL THEN
        SELECT EXISTS (
          SELECT 1
            FROM public.production_outputs
           WHERE production_order_id = COALESCE(NEW.id, OLD.id)
             AND quantity_produced IS NOT NULL
             AND quantity_produced > 0
        ) INTO has_outputs;
      END IF;
    END IF;

    IF NEW.status = 'pending_finance' AND OLD.status IS DISTINCT FROM NEW.status THEN
      IF OLD.status IS DISTINCT FROM 'pending' THEN
        RAISE EXCEPTION 'Only a pending production order can be sent to Finance for BOM and formula validation.';
      END IF;
      IF ingredient_count = 0 THEN
        RAISE EXCEPTION 'Cannot send to Finance — no ingredients linked to this order. Please set up the BOM for this formulation first.';
      END IF;
    END IF;

    IF NEW.status = 'materials_issued' AND OLD.status IS DISTINCT FROM NEW.status THEN
      IF OLD.status IS DISTINCT FROM 'pending_finance' THEN
        RAISE EXCEPTION 'Cannot issue materials until Finance has validated the formula and BOM.';
      END IF;
      IF ingredient_count = 0 THEN
        RAISE EXCEPTION 'Cannot issue materials — no ingredients linked to this order. Please set up the BOM for this formulation first.';
      END IF;
      IF issued_count < ingredient_count THEN
        RAISE EXCEPTION 'Cannot mark materials as issued — not all ingredients have been issued individually. Please issue each ingredient separately from the Components tab.';
      END IF;
    END IF;

    IF NEW.status = 'in_progress' AND OLD.status IS DISTINCT FROM NEW.status AND OLD.status != 'materials_issued' THEN
      RAISE EXCEPTION 'Cannot start production — materials must be issued first. Please issue all ingredients before starting production.';
    END IF;

    IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM NEW.status THEN
      IF OLD.status != 'in_progress' THEN
        RAISE EXCEPTION 'Cannot complete production order — production must be in progress first. Please start production before completing.';
      END IF;
      IF NOT has_outputs AND NOT EXISTS (
        SELECT 1
          FROM public.sync_log
         WHERE reference_id = COALESCE(NEW.id, OLD.id)
           AND reference_type = 'production_orders'
           AND event_type = 'production_completed'
           AND status = 'success'
      ) THEN
        RAISE EXCEPTION 'Cannot complete production order — actual output quantities must be recorded first. Please enter production outputs in the Output tab.';
      END IF;
    END IF;

    IF OLD.status IN ('materials_issued', 'in_progress', 'completed') AND NEW.status IN ('pending', 'pending_finance') AND OLD.status != NEW.status THEN
      RAISE EXCEPTION 'Cannot revert production order status from % to % — workflow must move forward only.', OLD.status, NEW.status;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_production_workflow ON public.production_orders;
CREATE TRIGGER trg_enforce_production_workflow
  BEFORE UPDATE OF status ON public.production_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_production_workflow();

CREATE UNIQUE INDEX IF NOT EXISTS idx_production_orders_sage_mfp_reference
  ON public.production_orders (sage_mfp_reference)
  WHERE sage_mfp_reference IS NOT NULL;

-- A claim is never automatically released: a disconnected worker may have
-- committed in Sage even if MES has not recorded the result.
CREATE TABLE public.sage_manufacturing_attempts (
  production_order_id uuid NOT NULL REFERENCES public.production_orders(id),
  event_type text NOT NULL CHECK (event_type IN ('materials_issued', 'production_completed')),
  event_id uuid NOT NULL UNIQUE REFERENCES public.sync_log(id),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (production_order_id, event_type)
);

ALTER TABLE public.sage_manufacturing_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sage_manufacturing_attempts FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.protect_sage_manufacturing_attempt_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.sage_manufacturing_attempts WHERE event_id = OLD.id) THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.reference_id IS DISTINCT FROM OLD.reference_id
       OR NEW.reference_type IS DISTINCT FROM OLD.reference_type OR NEW.event_type IS DISTINCT FROM OLD.event_type THEN
      RAISE EXCEPTION 'A claimed Sage manufacturing event cannot change identity.';
    END IF;
    IF (current_setting('role', true) IN ('anon', 'authenticated') OR session_user IN ('anon', 'authenticated'))
       AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.error_details IS DISTINCT FROM OLD.error_details) THEN
      RAISE EXCEPTION 'A claimed Sage manufacturing event must be reconciled by the bridge.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.protect_sage_manufacturing_attempt_event() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER protect_sage_manufacturing_attempt_event
BEFORE UPDATE ON public.sync_log
FOR EACH ROW EXECUTE FUNCTION public.protect_sage_manufacturing_attempt_event();

CREATE OR REPLACE FUNCTION public.claim_sage_manufacturing_attempt(
  p_event_id uuid, p_order_id uuid, p_event_type text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_event public.sync_log%ROWTYPE;
  v_order_id uuid;
  v_event_type text;
  v_blocked boolean;
  v_message text := 'Reconciliation required: a Sage manufacturing attempt already exists or its outcome is uncertain.';
BEGIN
  SELECT * INTO v_event FROM public.sync_log WHERE id = p_event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sage manufacturing event was not found.';
  END IF;
  IF v_event.event_type NOT IN ('materials_issued', 'production_completed')
     OR v_event.reference_type IS DISTINCT FROM 'production_orders'
     OR v_event.reference_id IS NULL
     OR v_event.reference_id IS DISTINCT FROM p_order_id
     OR v_event.event_type IS DISTINCT FROM p_event_type THEN
    RAISE EXCEPTION 'Expected an order-level Sage manufacturing event.';
  END IF;

  v_order_id := v_event.reference_id;
  v_event_type := v_event.event_type;
  PERFORM pg_advisory_xact_lock(hashtextextended('sage-manufacturing:' || v_order_id::text, 0));
  SELECT * INTO v_event FROM public.sync_log WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sage manufacturing event disappeared while claiming.';
  END IF;
  IF v_event.status IS DISTINCT FROM 'pending' THEN
    RETURN 'not_pending';
  END IF;
  IF v_event.event_type IS DISTINCT FROM v_event_type
     OR v_event.reference_type IS DISTINCT FROM 'production_orders'
     OR v_event.reference_id IS DISTINCT FROM v_order_id THEN
    RAISE EXCEPTION 'Sage manufacturing event identity changed while claiming.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.sage_manufacturing_attempts a
    JOIN public.sync_log s ON s.id = a.event_id
    WHERE a.production_order_id = v_event.reference_id
      AND (a.event_type = v_event.event_type OR s.status IS DISTINCT FROM 'success')
  ) OR EXISTS (
    SELECT 1 FROM public.sync_log s
    WHERE s.reference_id = v_event.reference_id
      AND s.id <> v_event.id
      AND s.event_type IN ('materials_issued', 'production_completed')
      AND (
        (s.event_type = v_event.event_type AND s.status IN ('processing', 'success', 'failed', 'retry', 'pending_finance_review'))
        OR (s.event_type <> v_event.event_type AND
          (s.status = 'processing' OR (s.status = 'failed' AND s.error_details ->> 'postingOutcomeUnknown' = 'true')))
      )
  ) INTO v_blocked;

  IF v_blocked THEN
    UPDATE public.sync_log
    SET status = 'failed', message = v_message,
        error_details = jsonb_build_object('message', v_message, 'postingOutcomeUnknown', true),
        last_failed_at = now(), last_failure_message = v_message,
        last_failure_details = jsonb_build_object('message', v_message),
        next_retry_at = NULL, resolved_at = NULL, updated_at = now()
    WHERE id = v_event.id;
    RETURN 'reconciliation_required';
  END IF;

  INSERT INTO public.sage_manufacturing_attempts (production_order_id, event_type, event_id)
  VALUES (v_event.reference_id, v_event.event_type, v_event.id);
  UPDATE public.sync_log
  SET status = 'processing', message = 'Validating Sage transaction', updated_at = now()
  WHERE id = v_event.id;
  RETURN 'claimed';
END;
$$;

REVOKE ALL ON FUNCTION public.claim_sage_manufacturing_attempt(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_sage_manufacturing_attempt(uuid, uuid, text) TO service_role;
