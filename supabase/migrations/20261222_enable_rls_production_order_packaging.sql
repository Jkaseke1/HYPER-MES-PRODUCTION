-- Fix Supabase Security Advisor Error: RLS Disabled in Public on public.production_order_packaging
-- Enables Row Level Security, revokes anonymous/public access, and grants safe role-based
-- access for authenticated PlantControl users (service_role bypasses RLS automatically).

ALTER TABLE public.production_order_packaging ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.production_order_packaging FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.production_order_packaging TO authenticated;

DROP POLICY IF EXISTS production_order_packaging_select_auth ON public.production_order_packaging;
DROP POLICY IF EXISTS production_order_packaging_insert_ops ON public.production_order_packaging;
DROP POLICY IF EXISTS production_order_packaging_update_ops ON public.production_order_packaging;
DROP POLICY IF EXISTS production_order_packaging_delete_admin ON public.production_order_packaging;

-- 1. Authenticated users can view production order packaging allocations
CREATE POLICY production_order_packaging_select_auth
  ON public.production_order_packaging
  FOR SELECT
  TO authenticated
  USING (auth.uid() IS NOT NULL);

-- 2. Production, warehouse, finance, and admin roles can insert packaging lines on orders
CREATE POLICY production_order_packaging_insert_ops
  ON public.production_order_packaging
  FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role IN (
          'admin',
          'md',
          'finance',
          'accountant',
          'operations_manager',
          'production_manager',
          'production_officer',
          'supervisor',
          'production_operator',
          'operator',
          'warehouse_manager',
          'raw_material_manager',
          'rm_manager'
        )
    )
  );

-- 3. Production, warehouse, finance, and admin roles can update packaging quantities/costs
CREATE POLICY production_order_packaging_update_ops
  ON public.production_order_packaging
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role IN (
          'admin',
          'md',
          'finance',
          'accountant',
          'operations_manager',
          'production_manager',
          'production_officer',
          'supervisor',
          'production_operator',
          'operator',
          'warehouse_manager',
          'raw_material_manager',
          'rm_manager'
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role IN (
          'admin',
          'md',
          'finance',
          'accountant',
          'operations_manager',
          'production_manager',
          'production_officer',
          'supervisor',
          'production_operator',
          'operator',
          'warehouse_manager',
          'raw_material_manager',
          'rm_manager'
        )
    )
  );

-- 4. Only Admin, Finance, or Production Manager can delete packaging lines
CREATE POLICY production_order_packaging_delete_admin
  ON public.production_order_packaging
  FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role IN ('admin', 'md', 'finance', 'production_manager')
    )
  );

NOTIFY pgrst, 'reload schema';
