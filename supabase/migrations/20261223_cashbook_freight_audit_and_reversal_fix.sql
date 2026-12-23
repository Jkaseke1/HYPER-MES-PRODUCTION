-- Close the Cashbook Freight Blind Spot (GL 2300-DEB-2355) & filter reversed CBAP noise
-- 100% read-only against Sage; creates PlantControl audit table and updates exception view.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.inbound_transport_sage_cashbook_freight (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_database text NOT NULL DEFAULT 'Hyperfeeds 2024',
  gl_account text NOT NULL DEFAULT '2300-DEB-2355',
  sage_auto_index bigint NOT NULL,
  transaction_date date NOT NULL,
  transaction_type text NOT NULL DEFAULT 'CB',
  reference text NOT NULL DEFAULT '',
  audit_number text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  debit numeric(18,2) NOT NULL DEFAULT 0,
  credit numeric(18,2) NOT NULL DEFAULT 0,
  net_amount numeric(18,2) GENERATED ALWAYS AS (debit - credit) STORED,
  posting_user text NOT NULL DEFAULT '',
  extracted_at timestamptz NOT NULL DEFAULT now(),
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_database, sage_auto_index)
);

CREATE INDEX IF NOT EXISTS idx_it_sage_cashbook_date
  ON public.inbound_transport_sage_cashbook_freight (transaction_date DESC);

ALTER TABLE public.inbound_transport_sage_cashbook_freight ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inbound_transport_sage_cashbook_freight FROM anon;
GRANT SELECT ON public.inbound_transport_sage_cashbook_freight TO authenticated;

DROP POLICY IF EXISTS inbound_transport_cashbook_freight_read ON public.inbound_transport_sage_cashbook_freight;
CREATE POLICY inbound_transport_cashbook_freight_read
  ON public.inbound_transport_sage_cashbook_freight
  FOR SELECT TO authenticated
  USING (
    public.has_mes_role(ARRAY[
      'admin', 'md', 'finance', 'accountant',
      'raw_material_manager', 'rm_manager', 'warehouse_manager', 'operations_manager'
    ])
  );

-- Rebuild v_inbound_transport_exceptions:
-- 1) Exclude negative CBAP reversals (debit - credit <= 0) and fully cancelled CBAP references
-- 2) Surface direct Cashbook Freight payouts (2300-DEB-2355) that bypassed Supplier AP
CREATE OR REPLACE VIEW public.v_inbound_transport_exceptions
WITH (security_invoker = true) AS
WITH settings AS (
  SELECT coalesce(
    (SELECT monitoring_enabled_from FROM public.inbound_transport_reconciliation_settings WHERE singleton),
    DATE '2026-09-01'
  ) AS monitoring_enabled_from
), claims AS (
  SELECT c.id, c.claim_number, c.status, c.calculated_amount, c.currency_code, c.invoice_number, c.waybill_reference,
    g.grn_number, t.ticket_no, tr.name AS transporter_name, r.charge_allocated, r.payment_allocated, r.outstanding_amount, r.reconciliation_status
  FROM public.inbound_transport_claims c
  JOIN public.goods_received_notes g ON g.id = c.grn_id
  JOIN public.weigh_bridge_tickets t ON t.id = c.weigh_bridge_ticket_id
  JOIN public.inbound_transporters tr ON tr.id = c.transporter_id
  LEFT JOIN public.v_inbound_transport_claim_reconciliation r ON r.claim_id = c.id
), missing_claims AS (
  SELECT g.grn_number, t.ticket_no, tr.name AS transporter_name, t.nett_mass, t.inbound_rate_per_tonne
  FROM public.goods_received_notes g
  JOIN public.weigh_bridge_tickets t ON t.id = g.weigh_bridge_ticket_id
  LEFT JOIN public.inbound_transporters tr ON tr.id = t.inbound_transporter_id
  LEFT JOIN public.inbound_transport_claims c ON c.grn_id = g.id
  WHERE t.inbound_transport_mode = 'company_hired' AND c.id IS NULL
), cbap_ref_nets AS (
  SELECT upper(btrim(supplier_account)) AS acct, upper(btrim(reference)) AS ref_key,
         sum(debit - credit) AS net_ref_amount,
         max(sage_auto_index) AS latest_auto_idx
  FROM public.inbound_transport_sage_history
  WHERE transaction_type = 'CBAP'
  GROUP BY upper(btrim(supplier_account)), upper(btrim(reference))
), cashbook_ref_nets AS (
  SELECT gl_account, upper(btrim(reference)) AS ref_key,
         sum(debit - credit) AS net_ref_amount,
         max(sage_auto_index) AS latest_auto_idx
  FROM public.inbound_transport_sage_cashbook_freight
  WHERE transaction_type = 'CB'
  GROUP BY gl_account, upper(btrim(reference))
)
-- 1. Company-hired GRN missing PlantControl claim
SELECT
  'company_hired_grn_missing_claim'::text AS exception_type,
  'high'::text AS severity,
  grn_number,
  ticket_no,
  transporter_name,
  null::text AS claim_number,
  round((coalesce(nett_mass, 0) / 1000) * coalesce(inbound_rate_per_tonne, 0), 2) AS expected_amount,
  null::numeric AS sage_charge_amount,
  null::numeric AS sage_paid_amount,
  'Company-hired delivery has a GRN but no PlantControl transport claim.'::text AS detail,
  'Raw Materials Manager must review the linked ticket and GRN before any freight is processed.'::text AS action,
  null::date AS sage_transaction_date,
  null::text AS sage_reference,
  null::text AS sage_audit_number,
  null::text AS sage_posting_user
FROM missing_claims

UNION ALL

-- 2. Claims missing supplier invoice or waybill
SELECT
  'claim_missing_supporting_document', 'review', grn_number, ticket_no, transporter_name, claim_number,
  calculated_amount, charge_allocated, payment_allocated,
  'Transport claim has neither supplier invoice nor waybill reference.',
  'Raw Materials Manager must attach a supplier invoice or waybill before submitting the claim.',
  null::date, null::text, null::text, null::text
FROM claims
WHERE status IN ('draft', 'submitted', 'approved')
  AND invoice_number IS NULL AND waybill_reference IS NULL

UNION ALL

-- 3. Approved claim awaiting Sage charge
SELECT
  'approved_claim_awaiting_sage_charge', 'review', grn_number, ticket_no, transporter_name, claim_number,
  calculated_amount, charge_allocated, payment_allocated,
  'Approved expected freight has no matched Sage charge yet.',
  'Admin must match the imported Sage charge or investigate before payment.',
  null::date, null::text, null::text, null::text
FROM claims
WHERE status = 'approved' AND coalesce(reconciliation_status, 'awaiting_sage_charge') = 'awaiting_sage_charge'

UNION ALL

-- 4. Sage charge linked, payment still pending / part-paid
SELECT
  CASE WHEN reconciliation_status = 'part_paid' THEN 'claim_part_paid' ELSE 'charge_awaiting_payment' END,
  'review', grn_number, ticket_no, transporter_name, claim_number,
  calculated_amount, charge_allocated, payment_allocated,
  'Sage charge is linked but the expected delivery value is not fully paid.',
  'Admin must reconcile the remaining Sage payment or record the reason for the balance.',
  null::date, null::text, null::text, null::text
FROM claims
WHERE reconciliation_status IN ('awaiting_payment', 'part_paid')

UNION ALL

-- 5. Unmatched Sage Supplier AP payments (CBAP) — excluding negative reversals & cancelled pairs
SELECT
  'sage_payment_unmatched', 'high', null, null, tr.name, null,
  null, null, h.debit - h.credit,
  'Imported Sage transporter payment (PostAP) is not allocated to a PlantControl delivery.',
  'Admin must reconcile this exact Sage payment to a matching approved claim before treating it as cleared.',
  h.transaction_date, h.reference, h.audit_number, h.posting_user
FROM public.inbound_transport_sage_history h
JOIN public.inbound_transporters tr
  ON upper(btrim(tr.sage_supplier_account)) = upper(btrim(h.supplier_account))
LEFT JOIN cbap_ref_nets rn
  ON rn.acct = upper(btrim(h.supplier_account)) AND rn.ref_key = upper(btrim(h.reference))
WHERE h.transaction_type = 'CBAP'
  AND (h.debit - h.credit) > 0
  AND coalesce(rn.net_ref_amount, h.debit - h.credit) > 0
  AND (rn.latest_auto_idx IS NULL OR h.sage_auto_index IS NULL OR h.sage_auto_index = rn.latest_auto_idx OR h.reference = '')
  AND h.transaction_date >= (SELECT monitoring_enabled_from FROM settings)
  AND NOT EXISTS (
    SELECT 1
    FROM public.inbound_transport_sage_payment_allocations a
    WHERE a.sage_history_id = h.id
  )

UNION ALL

-- 6. Direct Cashbook Freight Payouts (GL 2300-DEB-2355) bypassing Supplier AP
SELECT
  CASE WHEN cb.description ~* 'GRV\s*\d+' THEN 'sage_cashbook_freight_bypass' ELSE 'sage_cashbook_freight_no_grv' END,
  CASE WHEN cb.description ~* 'GRV\s*\d+' THEN 'review' ELSE 'high' END,
  null::text,
  null::text,
  'Direct Cashbook (' || cb.gl_account || ')',
  null::text,
  null::numeric,
  null::numeric,
  cb.debit - cb.credit,
  CASE
    WHEN cb.description ~* 'GRV\s*\d+'
      THEN 'Cashbook freight paid directly to GL ' || cb.gl_account || ' (bypassed Supplier AP): ' || cb.description
    ELSE 'Direct cashbook freight payout with NO GRV number referenced: ' || cb.description
  END,
  CASE
    WHEN cb.description ~* 'GRV\s*\d+'
      THEN 'Create a Sage Vendor for this carrier and verify supporting weighbridge/GRN voucher.'
    ELSE 'HIGH PRIORITY: Request original payment voucher & weighbridge proof from Accounts immediately.'
  END,
  cb.transaction_date,
  cb.reference,
  cb.audit_number,
  cb.posting_user
FROM public.inbound_transport_sage_cashbook_freight cb
LEFT JOIN cashbook_ref_nets cn
  ON cn.gl_account = cb.gl_account AND cn.ref_key = upper(btrim(cb.reference))
WHERE cb.transaction_type = 'CB'
  AND (cb.debit - cb.credit) >= 50
  AND coalesce(cn.net_ref_amount, cb.debit - cb.credit) > 0
  AND (cn.latest_auto_idx IS NULL OR cb.sage_auto_index = cn.latest_auto_idx OR cb.reference = '')
  AND cb.transaction_date >= (SELECT monitoring_enabled_from FROM settings);

GRANT SELECT ON public.v_inbound_transport_exceptions TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
