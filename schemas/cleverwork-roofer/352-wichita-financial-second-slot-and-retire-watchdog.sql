-- 352: give Wichita a second hourly financial refresh, and retire the GitHub
-- sync-health watchdog.
--
-- 1. Wichita financials (acculynx-office:wichita, stale_financials).
--    Wichita has about 128 jobs in the AR population, far more than any other
--    office (the next largest has 69). Migration 338 gives each office one
--    110 s financial pass per hour (Wichita at :56). On 2026-12-21 that pass
--    refreshed 78 jobs before its budget stop, so the rest waited for the next
--    hour and some jobs aged past the monitor's 2 hour limit. No job errored;
--    it is a capacity limit. A second Wichita pass at :26 halves the rotation.
--    :26 sits between the Florida (:14), Georgia (:21), Colorado (:27) and
--    Insurance (:28) passes; each pass paces requests at 130 ms, so two or
--    three overlapping passes stay well under AccuLynx's 30 requests per second.
--
-- 2. monitor:github-watchdog (watchdog_stale).
--    The GitHub Actions sync-health watcher has been switched off
--    (SYNC_HEALTH_ENABLED) since 2026-12-18; Better Stack is the only pager
--    (decision 2026-12-21). The monitor still expects a check-in every
--    30 minutes, so it fails every minute. Retiring the component stops it;
--    observe_sync_condition already skips retired components.
--
-- Additive and idempotent. Rollback: cron.alter_job(<wichita job>, schedule :=
-- '56 * * * *'); DELETE the retired row for monitor:github-watchdog.

DO $$
DECLARE
  v_jobid bigint;
BEGIN
  SELECT jobid INTO v_jobid FROM cron.job WHERE jobname = 'acculynx-financial-wichita';
  IF FOUND THEN
    PERFORM cron.alter_job(job_id := v_jobid, schedule := '26,56 * * * *');
  END IF;
END $$;

INSERT INTO public.integration_retired_components(component_key, reason)
VALUES ('monitor:github-watchdog',
        'GitHub sync-health watcher switched off 2026-12-18; Better Stack is the only pager (2026-12-21)')
ON CONFLICT (component_key) DO NOTHING;
