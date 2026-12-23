-- Allow Raw Materials Manager or Admin to attach a supplier invoice number, waybill reference,
-- and notes onto a draft/rejected inbound transport claim EVEN AFTER Finance has approved the GRN,
-- while keeping financial amount, currency, pricing basis, transporter, and weighbridge evidence locked.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.guard_grn_transport_detail_edit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_status text;
  v_approved_at timestamptz;
  v_financial_changed boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.pricing_basis, NEW.rate_per_tonne, NEW.currency_code, NEW.invoice_number,
      NEW.waybill_reference, NEW.notes, NEW.calculated_amount, NEW.transporter_id,
      NEW.net_mass_kg, NEW.grn_id, NEW.weigh_bridge_ticket_id)
      IS NOT DISTINCT FROM ROW(OLD.pricing_basis, OLD.rate_per_tonne, OLD.currency_code, OLD.invoice_number,
      OLD.waybill_reference, OLD.notes, OLD.calculated_amount, OLD.transporter_id,
      OLD.net_mass_kg, OLD.grn_id, OLD.weigh_bridge_ticket_id) THEN RETURN NEW; END IF;

    IF OLD.status NOT IN ('draft', 'rejected') THEN
      RAISE EXCEPTION 'Transport details are locked after the freight claim is submitted.';
    END IF;

    IF ROW(NEW.transporter_id, NEW.net_mass_kg, NEW.grn_id, NEW.weigh_bridge_ticket_id)
      IS DISTINCT FROM ROW(OLD.transporter_id, OLD.net_mass_kg, OLD.grn_id, OLD.weigh_bridge_ticket_id) THEN
      RAISE EXCEPTION 'The linked transporter and weighbridge evidence cannot be changed.';
    END IF;

    v_financial_changed := ROW(NEW.pricing_basis, NEW.rate_per_tonne, NEW.currency_code, NEW.calculated_amount)
      IS DISTINCT FROM ROW(OLD.pricing_basis, OLD.rate_per_tonne, OLD.currency_code, OLD.calculated_amount);

    -- If ONLY invoice_number / waybill_reference / notes are being attached on a draft/rejected claim,
    -- permit it even after GRN approval so the claim can be documented and submitted to Admin.
    IF NOT v_financial_changed THEN
      RETURN NEW;
    END IF;
  END IF;

  SELECT status, approved_at INTO v_status, v_approved_at FROM public.goods_received_notes WHERE id = NEW.grn_id FOR UPDATE;
  IF NOT FOUND OR v_approved_at IS NOT NULL OR coalesce(v_status, '') NOT IN ('pending', 'pending_costing', 'pending_finance') THEN
    RAISE EXCEPTION 'Transport amount is locked after GRN approval. You can still attach invoice/waybill documents.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.sync_log WHERE reference_id = NEW.grn_id AND event_type = 'grn_confirmed') THEN
    RAISE EXCEPTION 'This GRV has Sage queue history. Reconcile it before correcting amounts.';
  END IF;
  IF NEW.currency_code NOT IN ('USD', 'ZIG', 'ZAR')
    OR NEW.calculated_amount IS NULL OR NEW.calculated_amount <= 0
    OR NEW.calculated_amount::text IN ('NaN', 'Infinity', '-Infinity')
    OR (NEW.pricing_basis = 'per_tonne' AND (NEW.rate_per_tonne IS NULL OR NEW.rate_per_tonne <= 0
      OR NEW.rate_per_tonne::text IN ('NaN', 'Infinity', '-Infinity')))
    OR (NEW.pricing_basis = 'flat' AND NEW.rate_per_tonne IS DISTINCT FROM 0::numeric) THEN
    RAISE EXCEPTION 'Enter a positive transport amount and a supported currency.';
  END IF;
  RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION public.attach_inbound_transport_claim_documents(
  p_claim_id uuid,
  p_invoice_number text,
  p_waybill_reference text,
  p_notes text DEFAULT NULL,
  p_submit boolean DEFAULT false
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_claim public.inbound_transport_claims%ROWTYPE;
  v_inv text := nullif(btrim(p_invoice_number), '');
  v_wb text := nullif(btrim(p_waybill_reference), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_mes_role(ARRAY['admin', 'md', 'raw_material_manager', 'rm_manager', 'warehouse_manager']) THEN
    RAISE EXCEPTION 'Only Raw Materials Manager, Warehouse Manager, or Admin can attach transport documents.';
  END IF;

  SELECT * INTO v_claim FROM public.inbound_transport_claims WHERE id = p_claim_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transport claim not found.'; END IF;
  IF v_claim.status NOT IN ('draft', 'rejected') THEN
    RAISE EXCEPTION 'Only draft or rejected transport claims can be updated.';
  END IF;
  IF v_inv IS NULL AND v_wb IS NULL THEN
    RAISE EXCEPTION 'Enter a supplier invoice number or waybill reference.';
  END IF;

  UPDATE public.inbound_transport_claims
  SET
    invoice_number = v_inv,
    waybill_reference = v_wb,
    notes = coalesce(nullif(btrim(p_notes), ''), notes),
    review_note = NULL,
    updated_at = clock_timestamp()
  WHERE id = p_claim_id;

  IF p_submit THEN
    UPDATE public.inbound_transport_claims
    SET
      status = 'submitted',
      submitted_at = now(),
      submitted_by = auth.uid(),
      updated_at = clock_timestamp()
    WHERE id = p_claim_id;
  END IF;
END; $$;

REVOKE ALL ON FUNCTION public.attach_inbound_transport_claim_documents(uuid, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.attach_inbound_transport_claim_documents(uuid, text, text, text, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
