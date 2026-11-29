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
