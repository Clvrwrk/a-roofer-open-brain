# Self-Healing Loop (every surface, every repo)

Status: **amended 2026-12-21 by the lean incident loop below**; the autofix stages (3-4) are retired
Owner: Chris (CTO) for enablement; Quality Control for changes to this standard
Decision date: 2026-10-21
Related: [CRM A3](https://github.com/Clvrwrk/CRM_PWA/blob/main/docs/proposals/A3-error-autofix-pipeline.md), [A3 for all surfaces](../proposals/a3-self-healing-loop-all-surfaces.md), [20-observability-and-incident-response.md](20-observability-and-incident-response.md), [54-third-party-agent-tool-gate](54-third-party-agent-tool-gate-2026-06-25.md)

## Lean incident loop (Chris, 2026-12-21) — this section wins over the rest of the doc

**Why.** The 2026-12-21 evaluation ([Claude Doc](https://claude.ai/artifact/PiWQTxXXTuyg1dpNJ3PyXZ)) found the loop had negative return: 157 Sentry tickets in two months, none worked after Nov 29, about 49 of them 4xx noise and about 55 sync-health duplicates of 8 root causes, and the autofix agent produced zero real fixes. Chris approved a lean loop aimed at two goals only, with no monitoring or tickets for their own sake.

**Goals.** 99% uptime on every PE front end. Every data feed current by 6 AM CT.

```
Better Stack (the only pager)
  uptime monitor per front end (crm, cc, hr, app2, pm, ds)
  heartbeat per scheduled job (runtime_heartbeats + runtime_heartbeat_pump)
  6 AM data-freshness gate: public.data_freshness_gate() at 12:00 UTC (mig 350, heartbeat 576418)
        │ incident → on-call (email/push) and Slack #pe-cc-dev-team
Sentry (application errors only)
        │ triage gate: user-facing 5xx/unhandled only → Linear ticket with due date
        ▼
Linear ticket  S1/S2 due in 24 h · S3/S4 due in 48 h · older than 48 h = breach
        │ fixed by a human or an on-demand Claude thread: failing test → draft PR → human merge
        ▼
deploy within 24 h of merge (SR-28 checks) → verify-and-close (kept) → Done `verified` or reopened
```

**What changed.**

| Before | Now |
|---|---|
| Every Sentry issue at or above S3 opened a ticket, including 4xx, warnings and provider outages | Triage opens a ticket only for user-facing errors (`ticketGate` in `sentry-to-linear.mjs`); the rest stay in Sentry |
| Sync-health relay sent every incident to Sentry (exhausted the org quota from Dec 6) | Sync health is paged by Better Stack only; the CC relay acknowledges the outbox without a Sentry send |
| Fixable tickets were queued for a scheduled autofix agent | Autofix is retired (`AUTOFIX_RETIRED`); `autofix.yml` and `sync-health.yml` workflows removed |
| No due dates | Due date written on create: 24 h for S1/S2, 48 h for S3/S4 |
| No check on data freshness by a deadline | The 6 AM gate reports stale feeds to Better Stack by name |

**Kept.** Sentry projects and `/healthz` `buildCommit` on every surface, PII scrubbing, dedupe by Sentry id and signature, verify-and-close.

**Runners.** GitHub Actions is off for the account (2026-11-23). Triage and verify-and-close run from Woodpecker only when the repo has the crons `self-heal-triage` and `self-heal-verify` (CRM_PWA, pm, Executive, Courses, mcp); adding the cron is the on switch.

## The loop

```
App (Sentry SDK, release = build commit, PII scrubbed)
   │  1 DETECT        Sentry issue first seen / regressed; alert rules to #pe-cc-dev-team
   ▼
scheduled triage (GitHub Actions, every 15 min)               sentry + linear read keys only
   │  2 ENRICH+TRIAGE dedupe (Sentry id + signature), severity S1–S4, impact gate,
   │                  fixability class, PII strip, Linear bug log with evidence links
   ▼
Linear bug log  ── labels are the state machine ──────────────────────────────────────────┐
   │  3 INVESTIGATE   autofix:queued → agent gets the bug log as a data file (no credentials) │
   │  4 PROPOSE FIX   failing test first → minimal fix → full verify → patch policy →        │
   │                  independent clean-runner verify → draft PR autofix/<ID>               │
   ▼                                                                                      │
human review → merge → normal deploy (nothing auto-merges or auto-deploys)                │
   │  5 REVIEW+SHIP                                                                       │
   ▼                                                                                      │
verify-and-close (hourly)                                     sentry + linear keys, repo read
   │  6 VERIFY+CLOSE  /healthz buildCommit contains the merge → soak 72h →                │
   │                  quiet: resolve Sentry, Linear Done + `verified`                     │
   │                  seen again: Linear reopened + `regressed` + evidence ───────────────┘
   ▼
   7 FEEDBACK         evidence comments on Linear and Sentry; verified issues watched 14 days
```

The shape follows Chris's "Self-Healing Agent App Loop" definition (2026-10-21) with two deliberate differences, both recorded in the A3:

1. **Orchestration is GitHub Actions + Linear labels, not Inngest.** Waits in this loop are hours to days (review, deploy, soak), which a scheduled sweep over Linear state handles with no new vendor, no webhook ingress and no single runtime holding every key. Inngest is `defer` (doc 54) until minute-level reaction is a requirement.
2. **The fixing agent holds no credentials.** Investigation evidence (Sentry context, Seer root cause where available) is gathered by the triage job, which already holds read keys, and handed to the agent as data. The agent never gets Sentry, Linear, PostHog or GitHub write access. This keeps the prompt-injection path from error text to write tokens closed.

PostHog (product signals: funnels, rage clicks, health checks) is **phase 2**, behind its own A3 and the doc 54 gate, because session replay of roofing customers' data needs its own PII review.

## Linear state machine (team PE-CC-DevTeam)

| Label | Meaning | Set by |
|---|---|---|
| `bug`, `source:sentry` / `source:user` | A production defect from Sentry or a staff report | triage |
| `needs-human` | Infra/provider outage, auth boundary, schema, user free text, or the agent could not reproduce | triage / pipeline |
| `autofix:queued` → `autofix:running` → `autofix:pr-open` | Fix-proposal stage | triage / pipeline |
| `verify:pending` | Fix is live; soaking | verify-and-close |
| `verified` | Quiet for the soak window; Sentry resolved; Done | verify-and-close |
| `regressed` | Seen again after the fix shipped; reopened with evidence | verify-and-close |

Human-completed bug logs are verified the same way as agent fixes. Canceled issues are never verified.

## The kit

Canonical source and tests: `Clvrwrk/CRM_PWA` `scripts/triage/` (`lib.mjs`, `sentry-to-linear.mjs`, `verify-and-close.mjs`, `autofix-queue.mjs`, `patch-policy.mjs`). Other repos vendor `lib.mjs`, `sentry-to-linear.mjs` and `verify-and-close.mjs` into `scripts/self-heal/` with a header naming the source commit, plus `.github/workflows/self-heal.yml` (this repo's is the template). Change behaviour in CRM_PWA first, with tests, then re-vendor.

Switches (repository variables, all off by default):

| Variable | Effect |
|---|---|
| `SELF_HEAL_TRIAGE_ENABLED` | Stages 1–2 (CRM uses `AUTOFIX_ENABLED` in `autofix.yml`) |
| `AUTOFIX_AGENT_ENABLED` | Stages 3–4 (CRM only today) |
| `SELF_HEAL_VERIFY_ENABLED` | Stage 6 |
| `AUTOFIX_KILL_SWITCH` | Stops everything |
| `TRIAGE_MIN_SEVERITY` | Impact gate for new bug logs (CRM default `S4`, new surfaces `S3`) |

## Every surface, by default

A surface is not done until it is in the loop. For any new app, service or work surface:

1. Sentry SDK with `release` = build commit, `environment`, `sendDefaultPii: false`, masked replay, and a scrubber; a public `/healthz` that reports `buildCommit`.
2. A Sentry project (or an existing one plus a `surface` tag) named in the repo's `self-heal.yml`.
3. The vendored kit and workflow, triage enabled after a reviewed dry run.
4. Handled errors captured with a route and error code (not just uncaught exceptions).
5. Verify-and-close enabled once the Linear labels and states exist.
6. The fix-proposal stage only after the surface has a deterministic verify chain and branch protection.

## Rollout status (2026-10-21)

| Repo | Sentry project | Triage | Fix proposal | Verify-and-close |
|---|---|---|---|---|
| CRM_PWA | `pwa-crm` | live (Stage 1) | built, off | PR, off |
| a-roofer-open-brain (Command Center) | `cc-proexteriorsus` | kit added, off (thin webhook defers once `SELF_HEAL_TRIAGE_OWNS_LINEAR=true`) | not yet | kit added, off |
| pm.proexteriorsus.net | `pm-scheduler` | kit added, off | not yet | kit added, off |
| PE_CC_EXECUTIVE | `pe-cc-executive` | kit added, off | not yet | kit added, off |
| PE-CC-COURSES | `pe-cc-courses` | kit added, off | not yet | kit added, off |

## What only a human can do

- Create the Sentry projects for pm, Executive and Courses; set DSNs in each runtime.
- Per repo: secrets `SENTRY_AUTH_TOKEN` (internal integration: issue read, comment, resolve) and `LINEAR_API_KEY`; variables for the Linear team, labels and state ids.
- Create Linear labels `verify:pending`, `verified`, `regressed`.
- Branch protection on `main` (human approval + the verify check) before any fix-proposal stage.
- An Anthropic workspace key with a monthly spend cap before any agent stage.
- Flip each switch after a dry run; record the date here.

## Activation hardening — 2026-10-23

Operator authorized enabling the fixing agent, assigning human-review tickets, retiring Maya and repairing Better Stack.
Human reviewer: Christopher Hussey. Every new/refreshed issue is repository-stamped; selection, reporting and production
verification refuse foreign or unstamped tickets. Legacy provenance is stamped only after Sentry confirms the project.
The trusted publisher opens a draft PR and requests `Clvrwrk` (Christopher Hussey); the fixing agent never merges or deploys.
Command Center fixes are limited to application source and synthetic drill fixtures, excluding auth, monitoring and schema.
One active fix per repository, 50 turns and $5 maximum per run; dedicated PE-Self-Heal-Anthropic credential in GitHub Secrets.
Maya timers stopped/disabled on the agent host; principal kill gate enabled in Supabase; application identity and retired
mail/runtime/webhook paths are removed or return 410. Historical accounting evidence remains available for human review.
Better Stack credential repaired from the approved 1Password item. Live API readback: green, 12 monitors and 19 heartbeats.
Local verification: 459 Command Center tests, seven pipeline tests and production build passed.
Full live Sentry-to-Linear-to-agent-to-draft-PR validation remains pending until reviewed implementation PRs are merged.
Rollback: disable AUTOFIX_AGENT_ENABLED or set AUTOFIX_KILL_SWITCH; revert reviewed changes. No automatic merge is permitted.
