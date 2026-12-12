-- PEC-805. Read each history subset once across all jobs instead of once per job.
-- CREATE OR REPLACE preserves the existing view owner and grants.
CREATE OR REPLACE VIEW public.v_runtime_pg_cron_status AS
WITH latest AS (
  SELECT DISTINCT ON (jobid) jobid, status, start_time, end_time, left(return_message,400) AS last_message
  FROM cron.job_run_details ORDER BY jobid, start_time DESC, runid DESC
), success AS (
  SELECT DISTINCT ON (jobid) jobid, end_time
  FROM cron.job_run_details WHERE status='succeeded'
  ORDER BY jobid, start_time DESC, runid DESC
), failures AS (
  SELECT r.jobid, count(*) AS n
  FROM cron.job_run_details r LEFT JOIN success s USING (jobid)
  WHERE r.status='failed' AND r.start_time > coalesce(s.end_time,'-infinity'::timestamptz)
  GROUP BY r.jobid
)
SELECT j.jobid, j.jobname, j.schedule, j.active, j.command,
       d.status AS last_status, d.start_time AS last_start, d.end_time AS last_end,
       d.last_message, s.end_time AS last_success_end, coalesce(f.n,0::bigint) AS n_failed_since_success
FROM cron.job j LEFT JOIN latest d USING (jobid)
LEFT JOIN success s USING (jobid) LEFT JOIN failures f USING (jobid);
