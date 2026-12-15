-- Merchandiser & Sales Quotation Module Schema Upgrade
-- Safely extends crm_quotations to support both Walk-in/Cash Farmers (e.g. GRA0001)
-- and Registered Sage Customers, plus official Hyperfeeds Quotation print fields,
-- and seeds the 'merchandiser' role for User Management.

CREATE TABLE IF NOT EXISTS public.crm_quotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_number text NOT NULL UNIQUE,
  revision integer NOT NULL DEFAULT 1,
  customer_id uuid NULL,
  rep_id uuid NULL,
  rep_name text NULL,
  status text NOT NULL DEFAULT 'approved',
  credit_check_status text NOT NULL DEFAULT 'passed',
  credit_override_by uuid NULL,
  credit_override_reason text NULL,
  approved_by uuid NULL,
  approved_at timestamptz NULL,
  discount_pct numeric NOT NULL DEFAULT 0,
  subtotal numeric NOT NULL DEFAULT 0,
  discount_amount numeric NOT NULL DEFAULT 0,
  total_amount numeric NOT NULL DEFAULT 0,
  valid_until date NULL,
  notes text NULL,
  lines jsonb NOT NULL DEFAULT '[]'::jsonb,
  opportunity_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Allow walk-in / cash quotations without requiring a pre-registered crm_customers row
ALTER TABLE public.crm_quotations
  ALTER COLUMN customer_id DROP NOT NULL;

-- Add official Hyperfeeds Quotation document fields
ALTER TABLE public.crm_quotations
  ADD COLUMN IF NOT EXISTS customer_name text,
  ADD COLUMN IF NOT EXISTS customer_phone text,
  ADD COLUMN IF NOT EXISTS customer_vat_number text,
  ADD COLUMN IF NOT EXISTS customer_bp_number text,
  ADD COLUMN IF NOT EXISTS ship_to text,
  ADD COLUMN IF NOT EXISTS account_code text DEFAULT 'GRA0001',
  ADD COLUMN IF NOT EXISTS quote_date date NOT NULL DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS order_reference text,
  ADD COLUMN IF NOT EXISTS delivery_note_ref text,
  ADD COLUMN IF NOT EXISTS invoice_ref text,
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS tax_total numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS branch_id uuid NULL,
  ADD COLUMN IF NOT EXISTS banking_details jsonb NOT NULL DEFAULT '{
    "account_name": "Hyperfeeds Animal Nutrition FCA",
    "account_number": "9140000974691",
    "bank": "Stanbic",
    "branch": "Westgate",
    "swift_code": "SBICZWHXXXX",
    "branch_code": "141012"
  }'::jsonb;

-- Enable RLS & ensure authenticated Merchandisers, Sales, Finance, and Admin can operate cleanly
ALTER TABLE public.crm_quotations ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'crm_quotations' AND policyname = 'crm_quotations_select_authenticated'
  ) THEN
    CREATE POLICY crm_quotations_select_authenticated
      ON public.crm_quotations FOR SELECT TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'crm_quotations' AND policyname = 'crm_quotations_insert_authenticated'
  ) THEN
    CREATE POLICY crm_quotations_insert_authenticated
      ON public.crm_quotations FOR INSERT TO authenticated WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'crm_quotations' AND policyname = 'crm_quotations_update_authenticated'
  ) THEN
    CREATE POLICY crm_quotations_update_authenticated
      ON public.crm_quotations FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'crm_quotations' AND policyname = 'crm_quotations_delete_authenticated'
  ) THEN
    CREATE POLICY crm_quotations_delete_authenticated
      ON public.crm_quotations FOR DELETE TO authenticated USING (true);
  END IF;
END $$;

-- Seed 'merchandiser' role in public.roles (if roles table exists) so Admin can assign Merchandisers in User Management
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'roles'
  ) THEN
    INSERT INTO public.roles (code, name, description, is_active)
    SELECT 'merchandiser', 'Merchandiser', 'Field & branch merchandisers authorized to raise and print official customer quotations', true
    WHERE NOT EXISTS (SELECT 1 FROM public.roles WHERE LOWER(code) = 'merchandiser');
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
