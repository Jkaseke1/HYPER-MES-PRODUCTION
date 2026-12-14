-- Ensure dispatch_orders has all required D-Note, branch confirmation, accounts posting, and reorder link columns
ALTER TABLE public.dispatch_orders
  ADD COLUMN IF NOT EXISTS dispatch_type text NOT NULL DEFAULT 'branch_transfer',
  ADD COLUMN IF NOT EXISTS branch_order_id uuid REFERENCES public.branch_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS driver_phone text,
  ADD COLUMN IF NOT EXISTS is_hired_truck boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS transporter_name text,
  ADD COLUMN IF NOT EXISTS trailer_number text,
  ADD COLUMN IF NOT EXISTS physical_dnote_number text,
  ADD COLUMN IF NOT EXISTS hfdn_reference text,
  ADD COLUMN IF NOT EXISTS order_number text,
  ADD COLUMN IF NOT EXISTS vat_number text,
  ADD COLUMN IF NOT EXISTS delivery_notes text,
  ADD COLUMN IF NOT EXISTS total_value numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS prepared_by uuid,
  ADD COLUMN IF NOT EXISTS branch_confirmation_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS branch_confirmed_by uuid,
  ADD COLUMN IF NOT EXISTS branch_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS branch_confirmation_notes text,
  ADD COLUMN IF NOT EXISTS accounts_posting_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS accounts_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS accounts_approval_notes text;

CREATE INDEX IF NOT EXISTS idx_dispatch_orders_branch_order_id
  ON public.dispatch_orders(branch_order_id)
  WHERE branch_order_id IS NOT NULL;

-- Ensure dispatch_items has bag unit + short/damaged receipt tracking columns
ALTER TABLE public.dispatch_items
  ADD COLUMN IF NOT EXISTS quantity_bags numeric,
  ADD COLUMN IF NOT EXISTS bag_size_kg numeric NOT NULL DEFAULT 50,
  ADD COLUMN IF NOT EXISTS received_qty numeric,
  ADD COLUMN IF NOT EXISTS damaged_qty numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS unit_price numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS line_total numeric DEFAULT 0;

-- Enable realtime on branch_orders for live queue updates
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'branch_orders'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.branch_orders;
  END IF;
END $$;

-- Atomic RPC with transaction-level advisory lock to strictly prevent concurrent / duplicate D-Notes
-- against the same branch_order_id open quantities
CREATE OR REPLACE FUNCTION public.create_dispatch_from_branch_reorder(
  p_branch_order_id uuid,
  p_dispatch_number text,
  p_warehouse_id uuid,
  p_dispatch_date date,
  p_vehicle_number text,
  p_driver_name text,
  p_driver_phone text,
  p_is_hired_truck boolean,
  p_transporter_name text,
  p_trailer_number text,
  p_physical_dnote_number text,
  p_hfdn_reference text,
  p_order_number text,
  p_vat_number text,
  p_delivery_notes text,
  p_prepared_by uuid,
  p_lines jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_reorder public.branch_orders%ROWTYPE;
  v_dispatch_id uuid;
  v_line jsonb;
  v_formulation_id uuid;
  v_req_bags numeric;
  v_line_bags numeric;
  v_line_kg numeric;
  v_bag_size numeric;
  v_committed_bags numeric;
  v_open_bags numeric;
  v_total_weight numeric := 0;
BEGIN
  IF p_branch_order_id IS NULL THEN
    RAISE EXCEPTION 'branch_order_id is required.';
  END IF;

  -- Strictly serialize all dispatches created against this branch reorder
  PERFORM pg_advisory_xact_lock(hashtextextended('branch-reorder-dispatch:' || p_branch_order_id::text, 0));

  SELECT * INTO v_reorder FROM public.branch_orders WHERE id = p_branch_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Branch reorder not found.';
  END IF;
  IF v_reorder.status IN ('requested', 'cancelled') THEN
    RAISE EXCEPTION 'Branch reorder % must be approved before creating a D-Note.', v_reorder.order_number;
  END IF;
  IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'At least one dispatch line is required.';
  END IF;

  -- Validate every line against live committed quantities inside the lock
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
  LOOP
    v_formulation_id := (v_line->>'formulation_id')::uuid;
    v_line_bags := ROUND(COALESCE((v_line->>'quantity_bags')::numeric, 0));
    v_bag_size := GREATEST(1, COALESCE((v_line->>'bag_size_kg')::numeric, 50));
    v_line_kg := COALESCE((v_line->>'quantity')::numeric, v_line_bags * v_bag_size);

    IF v_line_bags <= 0 THEN
      RAISE EXCEPTION 'Dispatch quantity must be positive whole bags.';
    END IF;

    SELECT COALESCE((elem->>'qty_bags')::numeric, 0)
    INTO v_req_bags
    FROM jsonb_array_elements(COALESCE(v_reorder.items, '[]'::jsonb)) elem
    WHERE (elem->>'formulation_id')::uuid = v_formulation_id
    LIMIT 1;

    IF COALESCE(v_req_bags, 0) > 0 THEN
      SELECT COALESCE(SUM(
        CASE
          WHEN d.branch_confirmation_status = 'confirmed' THEN
            GREATEST(
              0,
              ROUND(COALESCE(di.received_qty / GREATEST(1, COALESCE(di.bag_size_kg, v_bag_size)), di.quantity_bags, di.quantity / GREATEST(1, COALESCE(di.bag_size_kg, v_bag_size))))
              - ROUND(COALESCE(di.damaged_qty, 0) / GREATEST(1, COALESCE(di.bag_size_kg, v_bag_size)))
            )
          ELSE
            ROUND(COALESCE(di.quantity_bags, di.quantity / GREATEST(1, COALESCE(di.bag_size_kg, v_bag_size))))
        END
      ), 0)
      INTO v_committed_bags
      FROM public.dispatch_orders d
      JOIN public.dispatch_items di ON di.dispatch_order_id = d.id
      WHERE d.branch_order_id = p_branch_order_id
        AND d.status <> 'cancelled'
        AND di.formulation_id = v_formulation_id;

      v_open_bags := GREATEST(0, ROUND(v_req_bags) - COALESCE(v_committed_bags, 0));
      IF v_line_bags > v_open_bags THEN
        RAISE EXCEPTION 'Blocked concurrent/duplicate dispatch: only % open bag(s) remain on % (attempted %).',
          v_open_bags, v_reorder.order_number, v_line_bags;
      END IF;
    END IF;

    v_total_weight := v_total_weight + v_line_kg;
  END LOOP;

  INSERT INTO public.dispatch_orders (
    dispatch_type,
    branch_id,
    branch_order_id,
    warehouse_id,
    dispatch_number,
    dispatch_date,
    vehicle_number,
    driver_name,
    driver_phone,
    is_hired_truck,
    transporter_name,
    trailer_number,
    physical_dnote_number,
    hfdn_reference,
    order_number,
    vat_number,
    delivery_notes,
    status,
    total_weight,
    total_value,
    prepared_by
  ) VALUES (
    'branch_transfer',
    v_reorder.branch_id,
    p_branch_order_id,
    p_warehouse_id,
    p_dispatch_number,
    COALESCE(p_dispatch_date, CURRENT_DATE),
    NULLIF(TRIM(COALESCE(p_vehicle_number, '')), ''),
    NULLIF(TRIM(COALESCE(p_driver_name, '')), ''),
    NULLIF(TRIM(COALESCE(p_driver_phone, '')), ''),
    COALESCE(p_is_hired_truck, false),
    NULLIF(TRIM(COALESCE(p_transporter_name, '')), ''),
    NULLIF(TRIM(COALESCE(p_trailer_number, '')), ''),
    NULLIF(TRIM(COALESCE(p_physical_dnote_number, '')), ''),
    NULLIF(TRIM(COALESCE(p_hfdn_reference, '')), ''),
    COALESCE(NULLIF(TRIM(COALESCE(p_order_number, '')), ''), v_reorder.order_number),
    NULLIF(TRIM(COALESCE(p_vat_number, '')), ''),
    NULLIF(TRIM(COALESCE(p_delivery_notes, '')), ''),
    'pending',
    v_total_weight,
    0,
    p_prepared_by
  )
  RETURNING id INTO v_dispatch_id;

  INSERT INTO public.dispatch_items (
    dispatch_order_id,
    formulation_id,
    batch_number,
    quantity,
    quantity_bags,
    bag_size_kg,
    unit,
    unit_price,
    line_total
  )
  SELECT
    v_dispatch_id,
    (elem->>'formulation_id')::uuid,
    NULLIF(TRIM(COALESCE(elem->>'batch_number', '')), ''),
    COALESCE((elem->>'quantity')::numeric, 0),
    COALESCE((elem->>'quantity_bags')::numeric, 0),
    GREATEST(1, COALESCE((elem->>'bag_size_kg')::numeric, 50)),
    'kg',
    0,
    0
  FROM jsonb_array_elements(p_lines) elem;

  UPDATE public.branch_orders
  SET dispatch_order_id = v_dispatch_id,
      dispatch_number = p_dispatch_number,
      vehicle_reg = NULLIF(TRIM(COALESCE(p_vehicle_number, '')), ''),
      driver_name = NULLIF(TRIM(COALESCE(p_driver_name, '')), ''),
      status = 'dispatched',
      dispatched_at = now(),
      updated_at = now()
  WHERE id = p_branch_order_id;

  RETURN v_dispatch_id;
END;
$function$;
