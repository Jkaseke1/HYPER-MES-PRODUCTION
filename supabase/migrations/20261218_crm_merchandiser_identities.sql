-- Merchandiser Identity Directory for shared CRM login (crm@hyperfeeds.co.zw)
-- Merchandisers sign in with crm@hyperfeeds.co.zw + password, then create or select
-- their personal Username & Full Name in the CRM Merchandiser Identity popup so every
-- quotation and CRM action is traceable to the exact individual.

CREATE TABLE IF NOT EXISTS public.crm_merchandiser_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL,
  full_name text NOT NULL,
  phone text DEFAULT '',
  branch text DEFAULT '',
  shared_email text NOT NULL DEFAULT 'crm@hyperfeeds.co.zw',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_active_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_merchandiser_username_unique
  ON public.crm_merchandiser_identities (lower(username));

ALTER TABLE public.crm_merchandiser_identities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Auth read crm_merchandiser_identities" ON public.crm_merchandiser_identities;
CREATE POLICY "Auth read crm_merchandiser_identities"
  ON public.crm_merchandiser_identities FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Auth insert crm_merchandiser_identities" ON public.crm_merchandiser_identities;
CREATE POLICY "Auth insert crm_merchandiser_identities"
  ON public.crm_merchandiser_identities FOR INSERT TO authenticated
  WITH CHECK (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Auth update crm_merchandiser_identities" ON public.crm_merchandiser_identities;
CREATE POLICY "Auth update crm_merchandiser_identities"
  ON public.crm_merchandiser_identities FOR UPDATE TO authenticated
  USING (auth.uid() IS NOT NULL);
