-- Atomic, collision-free Quotation Number generator (HFQN{YY}{0001})
-- Uses a PostgreSQL advisory transaction lock so concurrent merchandisers
-- raising quotes at the exact same second never collide on crm_quotations_quote_number_key.

CREATE OR REPLACE FUNCTION public.next_hyperfeeds_quote_number()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_yy text := to_char(CURRENT_DATE, 'YY');
  v_prefix text := 'HFQN' || v_yy;
  v_max_seq integer := 0;
BEGIN
  -- Serialize sequence allocation per year prefix within the transaction
  PERFORM pg_advisory_xact_lock(hashtextextended('hyperfeeds_quote_seq_' || v_prefix, 0));

  SELECT COALESCE(
    MAX(
      CASE
        WHEN quote_number ~ ('^' || v_prefix || '[0-9]+$')
          THEN substring(quote_number FROM length(v_prefix) + 1)::integer
        ELSE 0
      END
    ),
    0
  )
  INTO v_max_seq
  FROM public.crm_quotations
  WHERE quote_number LIKE v_prefix || '%';

  RETURN v_prefix || lpad((v_max_seq + 1)::text, 4, '0');
END;
$$;

GRANT EXECUTE ON FUNCTION public.next_hyperfeeds_quote_number() TO authenticated, service_role;
