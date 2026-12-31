-- 363 — The 6 AM freshness gate covers the CompanyCam mirror (2026-12-31).
--
-- The CompanyCam mirror (companycam_projects / companycam_photos) is fed only by the nightly
-- host job systemd.openbrain-companycam-sync (02:15 CT). Its webhooks have delivered nothing
-- since 2026-10-20, so a failed night leaves photos stale with no other path to recover, and
-- coo.v_coo_data_freshness had no CompanyCam arm, so the gate could not see it (12-31: the
-- sync exited 1 after one second and the gate stayed green).
--
-- New arm: companycam, dated by public.companycam_sync_state.last_run_at for the photos
-- stream. The sync writes that row only after a run finishes the photo pass, so it is the
-- last clean sync, not the newest photo (a quiet day still passes). 48 h, like the other
-- nightly feeds: one missed night is tolerated, two consecutive misses fail the gate.
--
-- Re-runnable: returns early once the arm exists. Rollback: re-create the view without the arm.

DO $$
DECLARE
  v_def text := pg_get_viewdef('coo.v_coo_data_freshness'::regclass);
  v_anchor text := 'FROM crm.efforts';
  v_arm text := 'FROM crm.efforts
        UNION ALL
         SELECT ''companycam''::text AS text,
            ''public.companycam_sync_state.last_run_at (photos stream, written on a finished run)''::text AS text,
            max(companycam_sync_state.last_run_at) AS max,
            ''48:00:00''::interval AS "interval",
            ''CompanyCam mirror: last finished nightly sync''::text AS text,
            false,
            false
           FROM public.companycam_sync_state
          WHERE companycam_sync_state.stream = ''photos''::text';
BEGIN
  IF position('companycam_sync_state' IN v_def) > 0 THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'crm.efforts arm anchor not found exactly once in coo.v_coo_data_freshness';
  END IF;
  EXECUTE 'CREATE OR REPLACE VIEW coo.v_coo_data_freshness AS ' || replace(v_def, v_anchor, v_arm);
END $$;
