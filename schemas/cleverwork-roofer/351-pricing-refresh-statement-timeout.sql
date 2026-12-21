-- 351: give the office pricing refresh cron its own statement timeout.
--
-- Why: cron job refresh-office-pricing-matviews (job 13, 3,18,33,48) runs as
-- postgres, which inherits Supabase's 2 min statement_timeout. Its four
-- REFRESH ... CONCURRENTLY statements took 1 min 37 s to 1 min 47 s every run
-- from 2026-12-20 to 2026-12-21 20:33 UTC. The SRS Billtrust ingest at 20:38 UTC
-- on 2026-12-21 added about 1,400 vendor_invoice_lines, and every run from
-- 20:48 UTC was cancelled at exactly 2 min inside vendor_desc_color_key (called
-- by v_invoice_audit_line while refreshing mv_invoice_audit_line). The matview
-- then went stale, so the feed.mv_invoice_audit_line probe failed too, and the
-- credit-memo sync and reconcile at the end of the job stopped running.
--
-- Change: prefix the job's command with SET statement_timeout = '10min'. The
-- setting lives only in the cron worker's session for this job; no role or
-- database default changes, and PostgREST readers keep their 8 s limit.
-- The view's own cost (about 90 s per refresh) is a separate follow-up.
--
-- Additive and idempotent: cron.alter_job keeps the job id and schedule and
-- only rewrites the command when the prefix is missing.
-- Rollback: SELECT cron.alter_job(13, command := <command without the SET line>).

DO $$
DECLARE
  v_job record;
BEGIN
  SELECT jobid, command INTO v_job
  FROM cron.job
  WHERE jobname = 'refresh-office-pricing-matviews';

  IF FOUND AND v_job.command NOT ILIKE '%statement_timeout%' THEN
    PERFORM cron.alter_job(
      job_id  := v_job.jobid,
      command := E'\n    SET statement_timeout = ''10min'';' || v_job.command
    );
  END IF;
END $$;
