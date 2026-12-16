-- Live Sage Evolution Selling Price Lists for PlantControl Quotations
CREATE TABLE IF NOT EXISTS public.sage_selling_prices (
  price_list_id integer NOT NULL,
  price_list_name text NOT NULL,
  item_code text NOT NULL,
  description text,
  excl_price numeric(14, 4) NOT NULL DEFAULT 0,
  incl_price numeric(14, 4) NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (price_list_id, item_code)
);

CREATE INDEX IF NOT EXISTS idx_sage_selling_prices_code
  ON public.sage_selling_prices (item_code);

CREATE INDEX IF NOT EXISTS idx_sage_selling_prices_list
  ON public.sage_selling_prices (price_list_id, item_code);

ALTER TABLE public.sage_selling_prices ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'sage_selling_prices'
      AND policyname = 'sage_selling_prices_select_authenticated'
  ) THEN
    CREATE POLICY sage_selling_prices_select_authenticated
      ON public.sage_selling_prices FOR SELECT TO authenticated USING (true);
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
