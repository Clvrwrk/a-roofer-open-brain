-- 356: AccuLynx Oklahoma account (Chris, 2026-12-22). Additive and idempotent.
--
-- The Edge secret was saved as PE_CC_OAKLAHOMA_ACCULYNX_API_KEY (sic). env_secret_name must
-- match the saved name exactly; account_key is the correctly spelled slug stamped on rows.
-- Key tested read-only before this ran: 44 jobs (43 OK, 1 TX), none already in acculynx_jobs.
INSERT INTO public.acculynx_accounts (account_key, env_secret_name, label, program, state, environment, notes)
VALUES ('oklahoma', 'PE_CC_OAKLAHOMA_ACCULYNX_API_KEY', 'Oklahoma', NULL, 'OK', 'production',
        'Secret name is spelled OAKLAHOMA in Supabase Edge secrets.')
ON CONFLICT (account_key) DO NOTHING;

-- Hourly financial refresh, as migration 338 gives every office. Its slots 0-7 are full, so
-- Oklahoma runs at :00, clear of :56 (wichita) and :04 (full sync).
SELECT cron.schedule('acculynx-financial-oklahoma', '0 * * * *',
  $$SELECT public.trigger_acculynx_sync('{"multiAccount": true, "accountFilter": ["oklahoma"], "financialsOnly": true}'::jsonb)$$);

INSERT INTO public.integration_sync_expectations (component_key, kind, ref, max_age_s)
VALUES ('cron:acculynx-financial-oklahoma', 'pg_cron', 'acculynx-financial-oklahoma', 4500)
ON CONFLICT DO NOTHING;
