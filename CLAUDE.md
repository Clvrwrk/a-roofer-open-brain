# CLAUDE.md — agent instructions for a-roofers-open-brain

This file governs how AI coding tools (Claude Code, Codex, Cursor, etc.) work in this repo. It inherits OB1's guard rails and adds Cleverwork's. **Read [`CONVENTIONS.md`](CONVENTIONS.md) first — it is the contract.**

## What this repo is

The deployable template for a single roofing company's persistent, property-first memory brain. One isolated brain per client, provisioned from this template. The agents are the interface; the brain is the asset. Built on the OB1 memory spine (Supabase + pgvector + containerized MCPs).

## Hard rules (the line stops if you break these)

1. **No destructive SQL.** Never `DROP TABLE`/`DROP COLUMN`/`TRUNCATE` against a client brain. Migrations are additive and idempotent (`ADD COLUMN IF NOT EXISTS`, `CREATE ... IF NOT EXISTS`, `CREATE OR REPLACE`). Archive or deprecate; never delete atoms.
2. **No secrets in code.** No API keys, tokens, service-role keys, or PII in any committed file. Use placeholders mirrored in `config/.env.example`.
3. **MCPs are MCP containers only.** No local stdio MCP servers, no local Node MCPs in `claude_desktop_config`. (OB1 rule, inherited.)
4. **Trust-tier discipline.** Inferred/generated memory is `evidence` by default. `instruction`-grade requires human confirmation or trusted import. Only Quality Control changes a `trust_tier` on an existing atom.
5. **Security boundary.** Historian is internal-only (never the public internet). Researcher is external-only (never the client brain). Keep them separate.
6. **Consent boundary.** Cross-client property atoms move only through the consent-gated read path with anonymization and `atom_access_log` entries. No exceptions.
7. **Property-first.** Atoms about a place carry `property_id`. The property is the primary key; clients and jobs are foreign keys.
8. **Era-aware.** Any atom describing a code, material, or practice carries `era_of_practice` + (where known) `regulatory_snapshot_id`. A future retrieval must be able to tell 2026 practice from 2031 practice.
9. **10x ROI gate.** No new agent skill without an approved A3 (`proposals/`). Mission-grade infrastructure and high-error-cost tasks are the only exemptions.
10. **No profanity. Clean, professional content** in docs, prompts, comments, seed data.
11. **Live ⇄ Dev alignment.** Never start app work on a stale or uncommitted tree, and never let local dev and the deployed `cc.proexteriorsus.net` drift into separate branch lineages. Branch from the deployed branch, commit early, merge features back into it. See **Live ⇄ Dev alignment** below.
12. **Third-party agent tool gate.** No external skill/plugin/MCP/agent wrapper/memory tool/installer becomes part of the brain or global workflow until it has A3 traceability, license/provenance review, egress review, installer/permission review, SkillSpector static scan where applicable, local-MCP compliance, rollback path, and human approval. Current decisions: [`docs/54-third-party-agent-tool-gate-2026-06-25.md`](docs/54-third-party-agent-tool-gate-2026-06-25.md).
13. **QuickBooks Online production is read-only / mirror-only.** Never create, update, delete, void, or pay in live QBO. Extract into Supabase/Open Brain only. Defaults: `QUICKBOOKS_ACCESS_MODE=read_only`, `QUICKBOOKS_WRITE_ENABLED=false`. Use [`integrations/bridges/quickbooks/read-only-client.mjs`](integrations/bridges/quickbooks/read-only-client.mjs). Policy: [`docs/74-quickbooks-production-read-only-guardrails.md`](docs/74-quickbooks-production-read-only-guardrails.md) (PEC-98).

## Licensing & attribution

- This repo is **MIT-licensed** (see `LICENSE`), structured as a fork: all Cleverwork-original work is MIT; the four vendored OB1 base schemas retain their FSL-1.1-MIT notice (auto-converts to MIT on OB1's schedule); Dynamous/InfraNodus are cited concepts, re-expressed, never redistributed. Full map in `LICENSE.md`.
- Vendor only OB1's openly-licensed base schemas, under `schemas/ob1-base/` with `ATTRIBUTION.md`. Carry Nate B. Jones / OB1 provenance naturally (links to natebjones.com and the Substack).
- **Never copy Dynamous or InfraNodus files verbatim.** Re-express concepts in Cleverwork's own words and cite.

## Working style

- **UOM & pricing (read before touching any price comparison):** compare invoice/order prices to agreements in ONE unit — ABC's pricing UOM (`priceQty.uom`, e.g. SQ). Canonical effective price = `abc_invoice_lines.price_per_uom` (`extendedPriceAmount ÷ priceQty.value`); align orders via `v_item_uom_map`; never compare on `quantity`/`uom`/`unit_price`/`effective_unit_price`/`pricePerUnitAmount`. Full contract: [`docs/46-uom-pricing-normalization.md`](docs/46-uom-pricing-normalization.md) and [`CONVENTIONS.md`](CONVENTIONS.md) §10c (migrations 119–122, 2026-06-19).
- **Price-agreement silos (read before touching any pricing join):** a negotiated price may only meet an invoice line if it passes all four gates — **vendor** (never join a branch by bare branch number; branch numbers collide across vendors, mig 208), **office** (resolved from the *invoice's* branch via `pricing_territory_office_id`; agreements are never shared between PE offices, mig 217), **time** (`effective_date <= invoice_date` plus **item-aware** version supersession — a newer version supersedes an older one only for the items it actually prices, so an item a shorter new list omits keeps its last known price; all agreements remain in effect until the vendor provides a new one, mig 277), and **UOM** (the audit refuses rather than converts). The fuzzy arm is always a fallback, and the final tie-break picks the LOWEST price — so simulate before adding or backdating a book into an office that already has one. A price list stays in effect until a **new list supersedes it**; `expiry_date` is documentary, recorded per agreement in `renewal_mode` (`evergreen` default | `expires`, mig 270). Read the audit through **`mv_invoice_audit_line`**, never `v_invoice_audit_line` — the view costs ~8.8s against an 8s `statement_timeout`, so every PostgREST read fails and the surfaces render empty (migs 272–273). Full contract: [`docs/105-price-agreement-silo-rules.md`](docs/105-price-agreement-silo-rules.md) and [`CONVENTIONS.md`](CONVENTIONS.md) §10b.
- **Vendor parity of the audit.** One eval per vendor; they differ **only** where the vendor's process differs. Legitimate differences (docs/81 d13 + open item 1): QXO has no agreements ever ⇒ every line valid as billed; SRS prices off the Level 4 sheet mapped to Richardson TX; PDF/OCR line-sum verification is ABC-only because no PDF source exists for SRS/QXO. Everything else — the four gates, UOM refusal, lowest-price tie-break, fuzzy fallback order, the No-Price `purchases_ytd >= 2` threshold, the credit-memo claim bar — is vendor-agnostic. Never special-case a vendor to make a number look right. Both arms are now at parity (mig 279): item-aware supersession runs on SRS/QXO too (previously absent — a cheaper *older* sheet would have won), and evergreen is one `COALESCE`-guarded predicate on all four arms. `renewal_mode` is `NOT NULL DEFAULT 'evergreen'` on both agreement tables. **Negative total = credit memo, never a payable** — route to `v_credit_memo_tbd` (cross-vendor, mig 280) for matching to its original invoice or a CM TBD line; derive from the amount, never write the flag onto the mirror (the nightly sync overwrites it). **The QB bank export is one file per vendor** — ABC, SRS and QXO keep separate QB bank registers, so a mixed-vendor export posts one vendor's invoices into another's register; `scripts/build-inv-processed-weekly.mjs` refuses to write a mixed file (supersedes docs/81 d2/d14, Chris 2026-08-25). When adding a vendor arm, port all four gates **plus** item-aware supersession. Full table: [`CONVENTIONS.md`](CONVENTIONS.md) §10b.
- **Agent access to the live site:** `cc.proexteriorsus.net` is WorkOS-gated; agents authenticate to `/api/*` routes with `Authorization: Bearer <service-token>` (the HTML dashboards stay human-only). Canonical reference: the **`/workos-agent-auth`** skill (`.claude/skills/workos-agent-auth/`).
- **Design system (read before building or changing any surface, desktop or mobile):** the design system is **https://ds-v2.proexteriorsus.net/** — [`agent-rules.md`](https://ds-v2.proexteriorsus.net/agent-rules.md), [`agents/components.json`](https://ds-v2.proexteriorsus.net/agents/components.json), [`agents/assets.json`](https://ds-v2.proexteriorsus.net/agents/assets.json), verifier kit [Clvrwrk/brand-compliance-kit](https://github.com/Clvrwrk/brand-compliance-kit) (PEC-1111 / PEC-1120). It supersedes the retired v1 design-system host, the CC `/design-system` site, `Design.md`, `config/brand/DESIGN.md`, `standards/design/v1.md`, docs/40 and docs/112, which are now pointers. Use `--pe-*` tokens only, cite the ds-v2 rule ids in the PR, and change ds-v2 (not an app) for a new token or pattern. Old rule ids (`UX-`, `CMP-`, `DSN-` …) are kept in brackets in agent-rules. See [`CONVENTIONS.md`](CONVENTIONS.md) §11.
- Diagram-first docs where it helps: diagram → short explanation → copy-paste setup → deeper reference.
- Keep the customization surface in `config/roofer.config.yaml`. Don't hard-code a specific company anywhere else.
- Parallel agents: one git worktree per workstream. See [`AGENTS.md`](AGENTS.md). The assigned path is the boundary.
- When a decision changes a schema, an MCP contract, a trust policy, a consent path, or a publishing path — record it in `docs/` while it's fresh, not after.
- **Structured source before OCR.** Before building any OCR/parse/extraction step, check whether the vendor's API or `raw` JSON already carries the field — verify against the live DB first. (2026-06-29: the "Commercial" ship-to was already in `abc_invoices.raw->'shipTo'->>'name'`; reading it avoided building a whole invoice-OCR pipeline.)
- **Slack agents:** per-agent bot identities, app IDs, token env vars, and channel IDs live in the **`/slack-agents`** skill (`.claude/skills/slack-agents/`). A Slack *config* token cannot mint/read bot tokens — read the skill before re-investigating.

## Long-list disclosure (app-wide UI rule)

Follow ds-v2 rules **T-01 to T-05** and **F-06** at **https://ds-v2.proexteriorsus.net/** ([`agent-rules.md`](https://ds-v2.proexteriorsus.net/agent-rules.md)): an unbounded list opens at 10 rows behind "Show all N", in a pane that stays the same measured height collapsed and expanded, filtered before paging. Pointer: [`CONVENTIONS.md`](CONVENTIONS.md) §11a.

## Attachment intake (app-wide UI rule, UX-11)

Follow ds rule **E-04** [UX-11]: a placeholder when empty, drag and drop, the device's own tools in one click, and a camera option beside Photo library. Pointer: [`CONVENTIONS.md`](CONVENTIONS.md) §11b.

## Mockup first, never a written spec (app-wide UI rule)

No screen is ever built from a written tech spec (Chris, 2026-11-04). Before any UI code, every screen in the flow has (a) a full mockup, (b) a full brand-alignment audit against https://ds-v2.proexteriorsus.net/, and (c) a full gap analysis between the mockup and what the current data can supply. Chris signs off, then the build starts; the UI PR links all three. Pointer: [`CONVENTIONS.md`](CONVENTIONS.md) §11c.

## Incident loop (every surface, by default)

**Lean incident loop (Chris, 2026-12-21; supersedes the autofix stages).** The loop exists for two goals only: 99% uptime on every PE front end, and every data feed current by 6 AM CT. Better Stack is the only pager: an uptime monitor per front end, a heartbeat per scheduled job, and the 6 AM data-freshness gate (`public.data_freshness_gate()`, migration 350, heartbeat 576418). Sentry carries application errors only; sync-health events are no longer sent to Sentry. Triage (`sentry-to-linear.mjs`) opens a Linear ticket only for a user-facing error (5xx or unhandled; never a 4xx, a warning, a provider outage or a sync-health event) and sets its due date: S1/S2 within 24 h, S3/S4 within 48 h. A bug/UI/UX ticket older than 48 h that is not new build work is a breach. The scheduled autofix agent is retired: a ticket is fixed by a human or an on-demand Claude thread (failing test first, draft PR, human merge), deployed within 24 h of merge, and closed by verify-and-close. A new surface still needs a Sentry project, `/healthz` with `buildCommit`, and a Better Stack monitor. Contract: [`docs/127-self-healing-loop.md`](docs/127-self-healing-loop.md) and [`CONVENTIONS.md`](CONVENTIONS.md) §10d.

## Live ⇄ Dev alignment (the deploy contract)

The "live" Command Center at **https://cc.proexteriorsus.net** and your **local dev** must never drift into separate code lineages. This bit us on 2026-06-17: a full session of work sat **uncommitted on a stale local `main`** while production was actually running a *different* branch (the Google-Maps vendor map + WorkOS auth), so "live" and "dev" were two unrelated trees. Prevent it:

- **Source of truth = GitHub** `Clvrwrk/a-roofer-open-brain` (`origin`). `cc.proexteriorsus.net` deploys from GitHub via **Coolify**, building `app/command-center/Dockerfile` (see `docs/27-hetzner-coolify-agent-host.md`). The shared **prod Supabase** (`rnhmvcpsvtqjlffpsayu`) is one DB for both dev and live, so additive/idempotent migrations applied there are live for both immediately — keep them in `schemas/`, never destructive (rule 1).
- **One canonical LIVE branch deploys.** Confirm which branch/commit Coolify builds **before any app change — do not assume `main`** (local `main` has been stale behind `origin/main`; production app code has lived on `contrib/cleverwork/vendor-territory-map-live` and a local-only `main-perf`). Record the confirmed live branch in the daily log when it changes.
- **Start-of-work protocol (every app change):** `git fetch origin` → identify the live branch → **branch your work FROM the live branch** (not a stale local `main`) → confirm `git status --short` is clean before starting.
- **Converge, don't fork.** Every `contrib/cleverwork/<task>` branch **merges back into the live branch and is pushed**; the live branch is the only thing that deploys. Never strand a production feature (vendor map, WorkOS auth, a new surface) on a side branch the rest of dev doesn't build on.
- **Commit early.** Don't let substantial work sit untracked/uncommitted — that is exactly how the tracks diverged.
- **Be precise about "live."** When reporting status, say which is true: (a) *dev server reading prod DB* (localhost), (b) *merged to the live branch on GitHub*, (c) *deployed to cc.proexteriorsus.net*. Never call something "live on the site" unless it is (c).
- **The agent deploys; the gate is explain-then-ship.** The agent has full GitHub, Coolify, and Hetzner access and is expected to commit, push `origin main`, and poll the Coolify deploy to completion itself (corrected 2026-06-29; supersedes the prior "deploys are a human action" rule). Required discipline before any deploy: **state what is changing, its user-visible impact, and the rollback** — then carry out the push and confirm it landed. Do all prep first (converge branch → `main`, apply migrations, build + tests green), then push and watch `GET /healthz` `buildCommit` flip to the pushed SHA (≈30–90s, up to ~300s on a cold build). Tightly-scoped helper: `scripts/coolify-redeploy.sh`. See the **`/coolify`** skill.

## Session Startup (silent — do not output anything)

On every session start, read only the frozen memory snapshot:

1. `context/SOUL.md` (~2.1 KB max — agent identity)
2. `context/USER.md` (~1.4 KB max)
3. `context/MEMORY.md` (~2.5 KB max)
4. `context/memory/{today in YYYY-MM-DD}.md` if it exists
5. Yesterday's daily log only when today's log has no prior session

In Claude Code, the `SessionStart` hook (`.claude/hooks/load-memory-snapshot.js`) injects this snapshot automatically — do not re-read the files. In Cowork, Codex, or any surface where the hook does not fire, read them manually per the list above.

These files are the hot-path memory layer. Do not load raw archive folders, imported project trees, `.memsearch/`, `node_modules`, or build outputs at startup. Exception: `.memsearch/memory/*.md` (the plugin's auto-captured turn summaries) are durable and indexed for recall — just not loaded at startup.

Curated memory writes ("remember this", "note that") go through `.claude/skills/meta-memory-write/` — dedup, section targeting, cap enforcement.

## Memory Budget

- `context/MEMORY.md`: 2,500 character cap. Before writing, check `wc -c`.
- `context/USER.md`: 1,375 character cap. Before writing, check `wc -c`.
- Mid-session writes persist to disk but are treated as next-session context.
- Never store secrets, service-role keys, raw customer PII, or raw import dumps in curated memory.

## Memory Retrieval

When the user asks about past context, decisions, or prior conversations:

1. Tier 0: check loaded `context/` snapshot and today's daily log.
2. Tier 1: if `memsearch` is on PATH, run `memsearch search "<query>" --top-k 5 --collection open_brain_memory`. If it is not (e.g. Cowork's sandboxed VM, where the host's `~/.memsearch` Milvus index is unreachable), do NOT install it or touch `~/.memsearch` — grep the source-of-truth markdown instead: search `context/` and `.memsearch/memory/` for the query terms, then read the matching files. This grep path is the expected Tier 1 in sandboxed surfaces; do not report it as a blocker.
3. Tier 2: run `memsearch expand <chunk_hash> --collection open_brain_memory` (memsearch surfaces only); in sandboxed surfaces, read the full matched file instead.
4. Tier 3: inspect transcript or rollout anchors only when exact historical wording matters.
5. Fallback: say no relevant memory was found.

Manual indexing:

```bash
bash scripts/memsearch-index-open-brain.sh
```

MemSearch markdown is source-of-truth; Milvus/Zilliz vector state is a rebuildable cache.

## Daily Log

Track durable session activity in `context/memory/{YYYY-MM-DD}.md`. Use one session block per meaningful work pass:

```markdown
## Session N

**Goal**: one line
**Deliverables**: files created/modified
**Decisions**: key decisions and rationale
**Open threads**: unfinished work
```

Log silently. Do not announce routine memory writes unless the user explicitly asked to remember something.

## Handoff / Wrap-up (end every session here)

**Canonical procedure: [`CONVENTIONS.md`](CONVENTIONS.md) §13** — shared across all harnesses. This section is the Claude Code copy; keep the two in sync (see step 6, Agent alignment).

When the user says **"handoff"**, **"wrapup"**, **"wrap up"**, **"end of session"**, **"tie off"**, or invokes **`/wrapup`** — or when context usage reaches ~50% — run this checklist in order and do not stop until the working tree is clean and converged. The goal: the next session starts on a clean, current `main` and immediately knows where work left off.

1. **Finish the block.** Never stop mid-function/migration/component. Complete it, then commit completed work with a clear message.
2. **Clean the tree.** `git status --short` must end **empty**. For each straggler: gitignore scratch/logs/byproducts (`*.log`, scratch `*.txt`, tool dirs, `* 2.*` duplicate copies), `git rm --cached` anything tracked that should be ignored (logs, build output), delete empty/accidental files, and commit anything that is real content. Never commit secrets or raw client/PII data (hard rule 2) — ignore those buckets instead. When in doubt about a non-scratch file, ask rather than ignore/delete it.
3. **Update memory.** Write today's daily-log session block (`context/memory/{YYYY-MM-DD}.md`); update `context/MEMORY.md` (≤2,500 chars, `wc -c` first) and `context/USER.md` (≤1,375) only if something durable changed. Route curated writes through `meta-memory-write`.
4. **Converge (Live ⇄ Dev).** Confirm the canonical/live branch (`git fetch origin` first — do not assume). Merge the `contrib/cleverwork/<task>` branch into it and **push to origin**. Never strand work on a side branch. If `main` is the canonical, end with `main == origin/main` and the contrib work merged in.
5. **Agent alignment.** Verify every harness instruction file carries the same instruction set. If a rule, hard rule, memory budget, or this wrap-up procedure changed, propagate it to **all** of: `CLAUDE.md` (this file), [`AGENTS.md`](AGENTS.md), [`CONVENTIONS.md`](CONVENTIONS.md) §13 (the source of truth), and `.cursor/rules/*.mdc` — plus any new harness file the team has added. Commit the alignment in the same wrap-up. Files may differ in framing but must never contradict each other or CONVENTIONS §13.
6. **Report.** One message: branch + last commit hash/msg, `tree clean ✓` (or what remains and why), what was accomplished, the exact next task, and any blocker needing the user. Then stop — do not start the next task.

The standing trigger lives here; the `/wrapup` skill (`.claude/skills/wrapup/`) is the invokable entry point for the same sequence.
