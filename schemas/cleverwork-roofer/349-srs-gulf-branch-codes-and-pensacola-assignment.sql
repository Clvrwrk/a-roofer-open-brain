-- 349 — SRS branch codes ADGUL, SOMON, SBPMQ, SSWYL; Gulfport and Montgomery price
-- through the Pensacola office (Chris, 2026-12-21). Additive + idempotent.
-- ALREADY APPLIED to prod 2026-12-21 through the Supabase connector; this file records it.
--
-- BRANCH IDENTITY: each code is printed in the "Branch :" field of an SRS invoice whose
-- street address and phone exactly match the vendor_branches row (CDFTW / MWKCK precedent).
--
-- OFFICE: both branches sit outside the Pensacola 120-min ring (docs/126). This is a human
-- ruling, so territory_decided_by is set and assign_branch_territories() leaves it alone.
-- They inherit the SRPEN book (mig 328). SRS branches only.
--
-- ROLLBACK: set the two branches back to pricing_territory_office_id = NULL,
-- pricing_status = 'out_of_boundary', territory_decided_by/at = NULL, and delete the aliases.

INSERT INTO public.vendor_branch_alias
  (vendor_id, alias_key, alias_raw, vendor_branch_id, status, source, decided_by, decided_at, notes)
SELECT v.id, s.code, s.code, vb.id, 'resolved', 'vendor_document', 'Chris Hussey', now(),
       '2026-12-21: SRS prints this code in the "Branch :" field; exact street/phone identity with ' || s.branch || '. Mig 349.'
  FROM (VALUES
    ('ADGUL', 'SBP-GULFPORT',   '11298 Reichold Rd',      '228-687-9990'),
    ('SOMON', 'SBP-MONTGOMERY', '1580 Parallel Street',   '334-557-1534'),
    ('SBPMQ', 'SBP-MESQUITE',   '100 N Sam Houston Road', '945-788-7663'),
    ('SSWYL', 'SBP-WYLIE',      '903 W Kirby St.',        '972-429-5002')
  ) AS s(code, branch, addr, phone)
  JOIN public.vendors v ON v.slug = 'srs'
  JOIN public.vendor_branches vb
    ON vb.vendor_id = v.id AND vb.branch_number = s.branch AND vb.address = s.addr AND vb.phone = s.phone
ON CONFLICT (vendor_id, alias_key) DO NOTHING;

UPDATE public.vendor_branches vb
   SET pricing_territory_office_id = o.id,
       pricing_status = 'covered',
       territory_decided_by = 'Chris Hussey',
       territory_decided_at = now()
  FROM public.vendors v, public.office o
 WHERE v.id = vb.vendor_id AND v.slug = 'srs'
   AND o.name = 'Pensacola, FL' AND o.is_active
   AND vb.branch_number IN ('SBP-GULFPORT', 'SBP-MONTGOMERY')
   AND vb.pricing_territory_office_id IS NULL
   AND vb.territory_decided_by IS NULL;
