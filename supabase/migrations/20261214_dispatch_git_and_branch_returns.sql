-- 1. Add Goods In Transit (GIT - Sage WH 14) IBT columns to dispatch_orders
ALTER TABLE public.dispatch_orders
  ADD COLUMN IF NOT EXISTS ibt_transit_status text NOT NULL DEFAULT 'not_started',
  ADD COLUMN IF NOT EXISTS ibt_transit_reference text,
  ADD COLUMN IF NOT EXISTS ibt_transit_raised_by uuid,
  ADD COLUMN IF NOT EXISTS ibt_transit_raised_at timestamptz,
  ADD COLUMN IF NOT EXISTS ibt_transit_posted_at timestamptz,
  ADD COLUMN IF NOT EXISTS ibt_transit_sage_response jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 2. Create sequence & table for Branch -> PD (Expired/Issues) and Branch -> DEB (Invoicing Recall) transfers
CREATE SEQUENCE IF NOT EXISTS public.brt_transfer_seq START WITH 1;

CREATE TABLE IF NOT EXISTS public.branch_return_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_number text NOT NULL UNIQUE DEFAULT ('BRT-' || to_char(CURRENT_DATE, 'YYYY') || '-' || lpad(nextval('public.brt_transfer_seq')::text, 6, '0')),
  transfer_type text NOT NULL CHECK (transfer_type IN ('branch_to_pd', 'branch_to_deb')),
  branch_id uuid NOT NULL REFERENCES public.branches(id),
  destination_warehouse_code text NOT NULL CHECK (destination_warehouse_code IN ('PD', 'DEB')),
  formulation_id uuid NOT NULL REFERENCES public.formulations(id),
  quantity_bags numeric NOT NULL CHECK (quantity_bags > 0),
  bag_size_kg numeric NOT NULL DEFAULT 50 CHECK (bag_size_kg > 0),
  quantity_kg numeric NOT NULL CHECK (quantity_kg > 0),
  reason text NOT NULL,
  batch_number text,
  vehicle_number text,
  driver_name text,
  notes text,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'in_transit', 'received_confirmed', 'posting', 'posted', 'failed', 'cancelled')),
  requested_by uuid,
  requested_at timestamptz NOT NULL DEFAULT now(),
  received_by uuid,
  received_at timestamptz,
  received_notes text,
  finance_approved_by uuid,
  finance_approved_at timestamptz,
  posted_at timestamptz,
  sage_response jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.branch_return_transfers ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'branch_return_transfers' AND policyname = 'Authenticated users can read branch_return_transfers'
  ) THEN
    CREATE POLICY "Authenticated users can read branch_return_transfers"
      ON public.branch_return_transfers FOR SELECT TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'branch_return_transfers' AND policyname = 'Authenticated users can insert branch_return_transfers'
  ) THEN
    CREATE POLICY "Authenticated users can insert branch_return_transfers"
      ON public.branch_return_transfers FOR INSERT TO authenticated WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'branch_return_transfers' AND policyname = 'Authenticated users can update branch_return_transfers'
  ) THEN
    CREATE POLICY "Authenticated users can update branch_return_transfers"
      ON public.branch_return_transfers FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
  END IF;
END $$;

-- 3. Trigger to auto-queue Sage bridge sync_log event when Finance approves a Branch Return / Recall (status -> 'posting')
CREATE OR REPLACE FUNCTION public.queue_branch_return_transfer_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.status = 'posting' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'posting') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.sync_log
      WHERE event_type = 'branch_return_transfer'
        AND reference_type = 'branch_return_transfers'
        AND reference_id = NEW.id
        AND status IN ('pending', 'processing')
    ) THEN
      INSERT INTO public.sync_log (event_type, reference_type, reference_id, status, details)
      VALUES (
        'branch_return_transfer',
        'branch_return_transfers',
        NEW.id,
        'pending',
        jsonb_build_object(
          'transfer_number', NEW.transfer_number,
          'transfer_type', NEW.transfer_type,
          'branch_id', NEW.branch_id,
          'destination_warehouse_code', NEW.destination_warehouse_code,
          'formulation_id', NEW.formulation_id,
          'quantity_kg', NEW.quantity_kg,
          'quantity_bags', NEW.quantity_bags
        )
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_queue_branch_return_transfer_sync ON public.branch_return_transfers;
CREATE TRIGGER trg_queue_branch_return_transfer_sync
  AFTER INSERT OR UPDATE OF status ON public.branch_return_transfers
  FOR EACH ROW
  EXECUTE FUNCTION public.queue_branch_return_transfer_sync();

-- Enable realtime for live UI updates
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'branch_return_transfers'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.branch_return_transfers;
  END IF;
END $$;
