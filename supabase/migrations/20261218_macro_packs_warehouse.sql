-- Macro Packs Warehouse (Sage WarehouseID = 47, Code = 'MP', tracked in kg)
-- Holds manufactured & opening-stock Macro Packs and tracks issues from MP -> Production (PD / WH 19) in kg.

INSERT INTO public.warehouses (
  name, code, type, location, is_active, sage_warehouse_id, sage_warehouse_code
)
VALUES (
  'Macro Packs Warehouse',
  'MP',
  'raw_material',
  'Derbyshire Plant — Premix & Macro Packs Store',
  true,
  47,
  'MP'
)
ON CONFLICT (code) DO UPDATE
SET name = EXCLUDED.name,
    location = EXCLUDED.location,
    is_active = true,
    sage_warehouse_id = 47,
    sage_warehouse_code = 'MP',
    updated_at = now();

CREATE TABLE IF NOT EXISTS public.macropack_warehouse_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_number text NOT NULL,
  source_type text NOT NULL DEFAULT 'manufacture' CHECK (source_type IN ('manufacture', 'opening_stock', 'adjustment')),
  manufacture_order_id uuid REFERENCES public.macropack_manufacture_orders(id) ON DELETE SET NULL,
  macropack_bom_id uuid REFERENCES public.macropack_boms(id) ON DELETE SET NULL,
  macropack_code text NOT NULL,
  macropack_name text NOT NULL,
  quantity_kg numeric(14, 4) NOT NULL CHECK (quantity_kg > 0),
  unit text NOT NULL DEFAULT 'kg',
  unit_cost_usd numeric(14, 4) DEFAULT 0,
  total_cost_usd numeric(14, 4) DEFAULT 0,
  warehouse_code text NOT NULL DEFAULT 'MP',
  sage_warehouse_id integer NOT NULL DEFAULT 47,
  received_date date NOT NULL DEFAULT CURRENT_DATE,
  received_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  notes text DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.macropack_warehouse_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_number text NOT NULL,
  macropack_bom_id uuid REFERENCES public.macropack_boms(id) ON DELETE SET NULL,
  macropack_code text NOT NULL,
  macropack_name text NOT NULL,
  quantity_kg numeric(14, 4) NOT NULL CHECK (quantity_kg > 0),
  unit text NOT NULL DEFAULT 'kg',
  from_warehouse_code text NOT NULL DEFAULT 'MP',
  from_sage_warehouse_id integer NOT NULL DEFAULT 47,
  to_warehouse_code text NOT NULL DEFAULT 'PD',
  to_sage_warehouse_id integer NOT NULL DEFAULT 19,
  production_order_id uuid REFERENCES public.production_orders(id) ON DELETE SET NULL,
  issue_date date NOT NULL DEFAULT CURRENT_DATE,
  issued_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  received_by_name text DEFAULT '',
  reference text DEFAULT '',
  notes text DEFAULT '',
  sage_status text NOT NULL DEFAULT 'pending' CHECK (sage_status IN ('pending', 'posted', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mp_wh_receipts_code ON public.macropack_warehouse_receipts(macropack_code);
CREATE INDEX IF NOT EXISTS idx_mp_wh_receipts_date ON public.macropack_warehouse_receipts(received_date DESC);
CREATE INDEX IF NOT EXISTS idx_mp_wh_issues_code ON public.macropack_warehouse_issues(macropack_code);
CREATE INDEX IF NOT EXISTS idx_mp_wh_issues_date ON public.macropack_warehouse_issues(issue_date DESC);

ALTER TABLE public.macropack_warehouse_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.macropack_warehouse_issues ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Auth read macropack_warehouse_receipts" ON public.macropack_warehouse_receipts;
CREATE POLICY "Auth read macropack_warehouse_receipts"
  ON public.macropack_warehouse_receipts FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Auth insert macropack_warehouse_receipts" ON public.macropack_warehouse_receipts;
CREATE POLICY "Auth insert macropack_warehouse_receipts"
  ON public.macropack_warehouse_receipts FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Auth read macropack_warehouse_issues" ON public.macropack_warehouse_issues;
CREATE POLICY "Auth read macropack_warehouse_issues"
  ON public.macropack_warehouse_issues FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Auth insert macropack_warehouse_issues" ON public.macropack_warehouse_issues;
CREATE POLICY "Auth insert macropack_warehouse_issues"
  ON public.macropack_warehouse_issues FOR INSERT TO authenticated WITH CHECK (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Auth update macropack_warehouse_issues" ON public.macropack_warehouse_issues;
CREATE POLICY "Auth update macropack_warehouse_issues"
  ON public.macropack_warehouse_issues FOR UPDATE TO authenticated USING (auth.uid() IS NOT NULL);
