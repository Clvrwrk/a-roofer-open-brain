-- 360: retire the int.agentmail connection probe (2026-12-24)
--
-- The Command Center probes https://api.agentmail.to/v0/inboxes with AGENTMAIL_API_KEY every
-- minute. It began failing 2026-12-23 15:39 UTC (the AgentMail API itself is up and answers 401 without a key; the key is
-- unchanged in Coolify since 2026-08-04 and was not re-tested here). Nothing uses AgentMail now: Maya's email
-- intake was retired 2026-10-23 and agent_intake_notices has no row since 2026-09-28.
-- Under the lean-loop rule (no monitoring without a goal behind it) the probe is retired, not fixed.
--
-- Also: record_integration_probe() skips retired components, and the CC runtime registry drops the probe.
-- Re-runnable. Rollback: DELETE FROM public.integration_retired_components WHERE component_key='int.agentmail';
-- If AgentMail is used again: issue a new key, set AGENTMAIL_API_KEY on Coolify app command-center, roll back this row.

INSERT INTO public.integration_retired_components (component_key, reason)
VALUES ('int.agentmail', 'AgentMail unused since Maya intake retired 2026-10-23; probe failing since 2026-12-23 (2026-12-24)')
ON CONFLICT (component_key) DO NOTHING;

-- Probes posted by the Command Center go straight to observe_integration_sync(), which does not
-- check the retired list (only observe_sync_condition() does). Skip retired components here too,
-- so retiring a probe stops its failure count and alerts even while an older build still posts it.
CREATE OR REPLACE FUNCTION public.record_integration_probe(p_component text, p_ok boolean, p_code text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
 IF p_component !~ '^(int|feed|api|page|site)\.[a-zA-Z0-9._/-]{1,120}$' OR p_ok IS NULL OR p_code NOT IN ('probe_unverified','probe_failed') THEN
  RAISE EXCEPTION 'invalid_probe' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT FROM public.integration_retired_components t WHERE t.component_key=p_component) THEN RETURN; END IF;
 PERFORM public.observe_integration_sync(p_component,clock_timestamp(),p_ok,p_code);
END $function$;
