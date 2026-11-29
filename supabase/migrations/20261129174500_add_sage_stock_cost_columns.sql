-- Add verified Sage average unit cost, cost sync timestamp, and currency code to sage_stock_balances
ALTER TABLE public.sage_stock_balances
  ADD COLUMN IF NOT EXISTS average_unit_cost numeric,
  ADD COLUMN IF NOT EXISTS cost_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS cost_currency text;
