-- Dedicated storage for Master Formulas saved in Phase 1 (before BOM pack size / Sage code assignment).
-- Does not alter live `formulations` or `production_orders` tables.

CREATE TABLE IF NOT EXISTS public.saved_master_formulas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  category text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  reference_batch_size numeric NOT NULL DEFAULT 1000 CHECK (reference_batch_size > 0),
  target_protein numeric NOT NULL DEFAULT 0,
  target_fat numeric NOT NULL DEFAULT 0,
  target_fiber numeric NOT NULL DEFAULT 0,
  target_moisture numeric NOT NULL DEFAULT 0,
  ingredients jsonb NOT NULL DEFAULT '[]'::jsonb,
  stage text NOT NULL DEFAULT 'recipe_only' CHECK (stage IN ('recipe_only', 'bom_created')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_saved_master_formulas_updated_at
  ON public.saved_master_formulas (updated_at DESC);

ALTER TABLE public.saved_master_formulas ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saved_master_formulas' AND policyname = 'saved_master_formulas_select_authenticated'
  ) THEN
    CREATE POLICY saved_master_formulas_select_authenticated
      ON public.saved_master_formulas FOR SELECT TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saved_master_formulas' AND policyname = 'saved_master_formulas_insert_authenticated'
  ) THEN
    CREATE POLICY saved_master_formulas_insert_authenticated
      ON public.saved_master_formulas FOR INSERT TO authenticated WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saved_master_formulas' AND policyname = 'saved_master_formulas_update_authenticated'
  ) THEN
    CREATE POLICY saved_master_formulas_update_authenticated
      ON public.saved_master_formulas FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saved_master_formulas' AND policyname = 'saved_master_formulas_delete_authenticated'
  ) THEN
    CREATE POLICY saved_master_formulas_delete_authenticated
      ON public.saved_master_formulas FOR DELETE TO authenticated USING (true);
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
