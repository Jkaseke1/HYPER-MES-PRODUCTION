-- Ensure PLD0050 (Packaging Layer Developer 50kg) and all other active Sage packaging bags
-- exist in public.packaging_skus and use unit = 'units' in public.raw_materials
-- so they appear consistently in Formulas, Production Orders, Packaging Declaration, GRN, and Material Transfers.
--
-- Strictly additive & non-destructive (preserves raw_materials_category_check).

UPDATE public.raw_materials
SET unit = 'units',
    updated_at = now()
WHERE is_active IS TRUE
  AND upper(COALESCE(NULLIF(sage_code, ''), code)) <> 'PARA500'
  AND (
    upper(COALESCE(NULLIF(sage_code, ''), code)) = 'PLD0050'
    OR lower(COALESCE(name, '')) LIKE '%packaging%'
    OR lower(COALESCE(name, '')) LIKE '%packadging%'
  )
  AND lower(COALESCE(unit, '')) <> 'units';

INSERT INTO public.packaging_skus (
  sku_code,
  description,
  bag_size_kg,
  is_active,
  sage_stock_code
)
SELECT
  upper(btrim(COALESCE(NULLIF(rm.sage_code, ''), rm.code))) AS sku_code,
  regexp_replace(btrim(rm.name), '\s+', ' ', 'g') AS description,
  CASE
    WHEN rm.name ~* '\b90\s*kg\b' OR upper(rm.code) ~ '90$' THEN 90.00
    WHEN rm.name ~* '\b50\s*kg\b' OR upper(rm.code) ~ '50$' THEN 50.00
    WHEN rm.name ~* '\b40\s*kg\b' OR upper(rm.code) ~ '40$' THEN 40.00
    WHEN rm.name ~* '\b25\s*kg\b' OR upper(rm.code) ~ '25$' THEN 25.00
    WHEN rm.name ~* '\b20\s*kg\b' OR upper(rm.code) ~ '20$' THEN 20.00
    WHEN rm.name ~* '\b10\s*kg\b' OR upper(rm.code) ~ '10$' THEN 10.00
    WHEN rm.name ~* '\b8\s*kg\b'  OR upper(rm.code) ~ '0?8$' THEN 8.00
    WHEN rm.name ~* '\b5\s*kg\b'  OR upper(rm.code) ~ '0?5$' THEN 5.00
    ELSE 50.00
  END AS bag_size_kg,
  true AS is_active,
  upper(btrim(COALESCE(NULLIF(rm.sage_code, ''), rm.code))) AS sage_stock_code
FROM public.raw_materials rm
WHERE rm.is_active IS TRUE
  AND upper(COALESCE(NULLIF(rm.sage_code, ''), rm.code)) <> 'PARA500'
  AND (
    upper(COALESCE(NULLIF(rm.sage_code, ''), rm.code)) = 'PLD0050'
    OR lower(COALESCE(rm.name, '')) LIKE '%packaging%'
    OR lower(COALESCE(rm.name, '')) LIKE '%packadging%'
  )
ON CONFLICT (sku_code)
DO UPDATE SET
  description = EXCLUDED.description,
  sage_stock_code = EXCLUDED.sage_stock_code,
  is_active = true,
  updated_at = now();
