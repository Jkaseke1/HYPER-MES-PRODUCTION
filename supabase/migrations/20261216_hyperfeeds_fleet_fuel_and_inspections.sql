-- Hyperfeeds Fleet Management: Diesel/Fuel Logs & Pre-Trip Safety Inspections
CREATE TABLE IF NOT EXISTS public.fleet_fuel_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id text NOT NULL,
  registration_number text NOT NULL,
  driver_name text,
  log_date date NOT NULL DEFAULT CURRENT_DATE,
  route_or_branch text,
  odometer_start_km numeric(12, 1),
  odometer_end_km numeric(12, 1),
  distance_km numeric(12, 1) DEFAULT 0,
  litres_issued numeric(10, 2) NOT NULL DEFAULT 0,
  price_per_litre_usd numeric(8, 3) NOT NULL DEFAULT 1.55,
  total_cost_usd numeric(12, 2) NOT NULL DEFAULT 0,
  actual_kml numeric(8, 2),
  coupon_ref text,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.fleet_pre_trip_inspections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id text NOT NULL,
  registration_number text NOT NULL,
  driver_name text NOT NULL,
  inspection_date date NOT NULL DEFAULT CURRENT_DATE,
  odometer_km numeric(12, 1),
  checks jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'passed',
  remarks text,
  inspected_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.fleet_fuel_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_pre_trip_inspections ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'fleet_fuel_logs' AND policyname = 'fleet_fuel_logs_all_auth') THEN
    CREATE POLICY fleet_fuel_logs_all_auth ON public.fleet_fuel_logs FOR ALL TO authenticated USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'fleet_pre_trip_inspections' AND policyname = 'fleet_pre_trip_all_auth') THEN
    CREATE POLICY fleet_pre_trip_all_auth ON public.fleet_pre_trip_inspections FOR ALL TO authenticated USING (true) WITH CHECK (true);
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
