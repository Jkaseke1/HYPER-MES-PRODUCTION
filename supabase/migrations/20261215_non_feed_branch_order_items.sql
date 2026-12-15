-- Support non-feed items (poultry equipment, vet meds, stationery & cleaning supplies)
-- on branch reorders and dispatch D-Notes without disrupting finished feed bag/kg totals.

ALTER TABLE public.branch_orders
  ADD COLUMN IF NOT EXISTS extra_items jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.dispatch_orders
  ADD COLUMN IF NOT EXISTS extra_items jsonb NOT NULL DEFAULT '[]'::jsonb;

NOTIFY pgrst, 'reload schema';
