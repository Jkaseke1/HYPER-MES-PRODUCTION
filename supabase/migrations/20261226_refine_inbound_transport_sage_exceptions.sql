-- Refine v_inbound_transport_sage_exceptions so exact Sage cashbook reversal
-- pairs (e.g. +300 debit followed by -300 credit reversal on the same supplier
-- and payment reference) are cancelled out before flagging duplicate payments
-- or unmatched negative reversal entries.
-- Preserves security_invoker = true and leaves all tables/configs untouched.

CREATE OR REPLACE VIEW public.v_inbound_transport_sage_exceptions
WITH (security_invoker = true) AS
WITH settings AS (
  SELECT monitoring_enabled_from
  FROM public.inbound_transport_reconciliation_settings
  WHERE singleton
),
cbap_rows AS (
  SELECT
    h.id,
    h.supplier_account,
    h.reference,
    upper(btrim(COALESCE(h.reference, ''))) AS norm_ref,
    h.audit_number,
    h.transaction_date,
    h.debit - h.credit AS net_amount,
    round(abs(h.debit - h.credit), 2) AS abs_amount,
    CASE
      WHEN (h.debit - h.credit) > 0 THEN 1
      WHEN (h.debit - h.credit) < 0 THEN -1
      ELSE 0
    END AS amount_sign
  FROM public.inbound_transport_sage_history h
  WHERE h.transaction_type = 'CBAP'
    AND h.transaction_date >= (SELECT monitoring_enabled_from FROM settings)
),
ranked_cbap AS (
  SELECT
    c.*,
    row_number() OVER (
      PARTITION BY c.supplier_account, c.norm_ref, c.abs_amount, c.amount_sign
      ORDER BY c.audit_number, c.id
    ) AS sign_seq
  FROM cbap_rows c
),
pair_counts AS (
  SELECT
    supplier_account,
    norm_ref,
    abs_amount,
    LEAST(
      count(*) FILTER (WHERE amount_sign = 1),
      count(*) FILTER (WHERE amount_sign = -1)
    ) AS cancelled_pairs
  FROM ranked_cbap
  WHERE norm_ref <> ''
    AND amount_sign <> 0
  GROUP BY supplier_account, norm_ref, abs_amount
),
active_cbap AS (
  SELECT r.*
  FROM ranked_cbap r
  LEFT JOIN pair_counts p
    ON p.supplier_account = r.supplier_account
   AND p.norm_ref = r.norm_ref
   AND p.abs_amount = r.abs_amount
  WHERE r.norm_ref = ''
     OR r.amount_sign = 0
     OR r.sign_seq > COALESCE(p.cancelled_pairs, 0)
),
duplicate_payments AS (
  SELECT
    supplier_account,
    norm_ref AS payment_reference,
    array_agg(audit_number ORDER BY audit_number) AS audit_numbers,
    count(*) AS occurrence_count
  FROM active_cbap
  WHERE norm_ref <> ''
    AND net_amount > 0
  GROUP BY supplier_account, norm_ref
  HAVING count(*) > 1
),
unmatched_payments AS (
  SELECT
    a.id,
    a.supplier_account,
    a.reference,
    a.audit_number,
    a.transaction_date,
    a.net_amount AS amount
  FROM active_cbap a
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.inbound_transport_claims c
    WHERE c.sage_payment_audit_number = a.audit_number
  )
)
SELECT
  'duplicate_sage_payment_reference'::text AS exception_type,
  'high'::text AS severity,
  d.supplier_account,
  d.payment_reference AS reference,
  array_to_string(d.audit_numbers, ', '::text) AS audit_number,
  NULL::date AS transaction_date,
  NULL::numeric AS amount,
  format(
    'Payment reference appears %s net times (excluding reversals) for this transporter. Review payment vouchers and allocations.'::text,
    d.occurrence_count
  ) AS detail
FROM duplicate_payments d
UNION ALL
SELECT
  'sage_payment_awaiting_match'::text AS exception_type,
  'review'::text AS severity,
  p.supplier_account,
  p.reference,
  p.audit_number,
  p.transaction_date,
  p.amount,
  'Imported Sage payment has not yet been matched to an approved PlantControl transport claim.'::text AS detail
FROM unmatched_payments p;
