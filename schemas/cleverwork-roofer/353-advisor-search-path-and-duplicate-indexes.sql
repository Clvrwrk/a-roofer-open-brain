-- 353: clear two Supabase advisor warnings on the prod SOT.
--
-- 1. function_search_path_mutable (63 functions, all in public).
--    Pin each listed function's search_path to "public, extensions, pg_temp".
--    That is what every caller already resolves today (role defaults are
--    "$user", public, extensions and no role schema exists), so behaviour does
--    not change; it only stops a caller's session search_path from redirecting
--    unqualified names. Functions that already pin a search_path, belong to an
--    extension, or are owned by another role are skipped.
--
-- 2. duplicate_index (5 pairs). Each pair is two identical, non-unique btree
--    indexes that back no constraint; drop one of each pair (DROP INDEX only,
--    no data touched; rollback is the CREATE INDEX line in the comment).
--      call_interactions(geoid):              keep idx_call_interactions_geoid, drop idx_call_geoid
--      price_agreement_items(product_id):     keep idx_pai_product,             drop pai_product_idx
--      sedgwick_property_data(affluence_grade): keep idx_sedgwick_property_affluence, drop idx_sedgwick_affluence
--      sedgwick_property_data(geoid):         keep idx_sedgwick_property_geoid, drop idx_sedgwick_geoid
--      sedgwick_property_data(situs_zip):     keep idx_sedgwick_property_zip,   drop idx_sedgwick_zip
--
-- Not fixable from here (owned by supabase_admin, see 340): RLS on
-- public.spatial_ref_sys and anon EXECUTE on public.st_estimatedextent.
-- Re-runnable.

DO $$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proowner = current_user::regrole
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
      AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%')
      AND p.proname = ANY (ARRAY[
        'abc_compute_staleness_status','abc_display_branch','abc_invoices_resolve_branch','abc_log_change',
        'abc_recompute_review_schedule','abc_refresh_staleness','acculynx_collect_pending','acculynx_fetch',
        'acculynx_fire','acculynx_hydrate_contact','acculynx_job_street','acculynx_sync_contact',
        'agreement_audit_snapshot','agreement_lines','alex_no_price_triage','branch_pricing_ok',
        'bulk_insert_cad','catalog_snapshot','classify_roof_system','county_key','credit_memo_claims_sync',
        'credit_memo_claims_sync_all','credit_memo_reconcile','credit_memo_reconcile_correct_links',
        'cw_block_mutation_communication_events','cw_set_updated_at','enforce_invoice_pricing_gate',
        'fleet_snapshot','ingest_price_list_observations','invoice_audit_process_stamp','invoice_audit_reset',
        'invoice_gate_snapshot','invoice_list','invoice_payment_verification_sweep','invoice_pricing_gate',
        'matview_refresh_allowed','normalize_observation_uom','normalize_street_address','office_for_point',
        'owner_type_from_name','parse_job_name','price_list_snapshot','property_list_date','property_list_num',
        'property_type_from_collin_class','property_type_from_sources','qbo_mirror_table_allowed','qbo_register',
        'refresh_agreement_version_review','refresh_top20_ranking','scope_branches','scope_refs','set_updated_at',
        'silo_assertions','stamp_candidate_office_evidence','territory_snapshot',
        'tg_invoice_pipeline_status_updated_at','vendor_branch_alias_key','vendor_invoice_po_token',
        'vendor_invoices_canonicalize_po','vendor_invoices_resolve_branch','vendor_line_relink',
        'vendor_payment_memo_apply'])
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions, pg_temp', f.sig);
  END LOOP;
END $$;

-- CREATE INDEX idx_call_geoid ON public.call_interactions USING btree (geoid);
DROP INDEX IF EXISTS public.idx_call_geoid;
-- CREATE INDEX pai_product_idx ON public.price_agreement_items USING btree (product_id);
DROP INDEX IF EXISTS public.pai_product_idx;
-- CREATE INDEX idx_sedgwick_affluence ON public.sedgwick_property_data USING btree (affluence_grade);
DROP INDEX IF EXISTS public.idx_sedgwick_affluence;
-- CREATE INDEX idx_sedgwick_geoid ON public.sedgwick_property_data USING btree (geoid);
DROP INDEX IF EXISTS public.idx_sedgwick_geoid;
-- CREATE INDEX idx_sedgwick_zip ON public.sedgwick_property_data USING btree (situs_zip);
DROP INDEX IF EXISTS public.idx_sedgwick_zip;
