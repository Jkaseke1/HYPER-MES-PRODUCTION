-- 1. Swap BROILER FINISHER MAXIPACK (BFPMAX) -> Broiler Finisher Premix (BFP0001)
--    on un-issued production orders (including MFP011130 & MFP011131) and active/draft BOMs.
-- 2. Deactivate all deleted Sage MAXIPACK raw materials (is_active = false) so they
--    cannot be selected in any Formula, BOM, or Replace Material dropdown going forward,
--    while keeping historical completed batches & GRNs intact.
BEGIN;

DO $$
DECLARE
  v_bfpmax_id uuid;
  v_bfp0001_id uuid;
  v_bfp0001_cost numeric := 0;
BEGIN
  SELECT id INTO v_bfpmax_id
  FROM public.raw_materials
  WHERE upper(trim(code)) = 'BFPMAX'
     OR upper(trim(name)) = 'BROILER FINISHER MAXIPACK'
  LIMIT 1;

  SELECT id, COALESCE(cost_per_unit, 0) INTO v_bfp0001_id, v_bfp0001_cost
  FROM public.raw_materials
  WHERE upper(trim(code)) = 'BFP0001'
     OR upper(trim(sage_code)) = 'BFP0001'
     OR name ILIKE '%Broiler Finisher Premix%'
  ORDER BY (upper(trim(code)) = 'BFP0001') DESC, is_active DESC
  LIMIT 1;

  IF v_bfpmax_id IS NOT NULL AND v_bfp0001_id IS NOT NULL AND v_bfpmax_id <> v_bfp0001_id THEN
    -- Ensure target Broiler Finisher Premix is active
    UPDATE public.raw_materials
    SET is_active = true
    WHERE id = v_bfp0001_id;

    -- Replace on un-issued production orders (e.g. MFP011130, MFP011131) where BFP0001 is not already present
    UPDATE public.production_order_materials pom
    SET raw_material_id = v_bfp0001_id,
        unit_cost = v_bfp0001_cost,
        total_cost = pom.planned_qty * v_bfp0001_cost
    FROM public.production_orders po
    WHERE pom.production_order_id = po.id
      AND pom.raw_material_id = v_bfpmax_id
      AND COALESCE(pom.issued, false) = false
      AND po.status IN ('pending', 'pending_finance')
      AND NOT EXISTS (
        SELECT 1 FROM public.production_order_materials dup
        WHERE dup.production_order_id = pom.production_order_id
          AND dup.raw_material_id = v_bfp0001_id
      );

    -- Replace on BOMs (e.g. RRG50, RRG25) where BFP0001 is not already present
    UPDATE public.formulation_ingredients fi
    SET raw_material_id = v_bfp0001_id
    WHERE fi.raw_material_id = v_bfpmax_id
      AND NOT EXISTS (
        SELECT 1 FROM public.formulation_ingredients dup
        WHERE dup.formulation_id = fi.formulation_id
          AND dup.raw_material_id = v_bfp0001_id
      );

    UPDATE public.formula_spec_lines fsl
    SET raw_material_id = v_bfp0001_id
    WHERE fsl.raw_material_id = v_bfpmax_id
      AND NOT EXISTS (
        SELECT 1 FROM public.formula_spec_lines dup
        WHERE dup.formula_spec_id = fsl.formula_spec_id
          AND dup.raw_material_id = v_bfp0001_id
      );
  END IF;

  -- Deactivate all deleted Sage MAXIPACK items so nobody can select them again
  UPDATE public.raw_materials
  SET is_active = false
  WHERE name ILIKE '%MAXIPACK%'
     OR name ILIKE '%MAXI PACK%'
     OR upper(trim(code)) LIKE '%MAX'
     OR upper(trim(coalesce(sage_code, ''))) LIKE '%MAX';
END $$;

COMMIT;
