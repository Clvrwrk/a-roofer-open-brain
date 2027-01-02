# Third-Party Agent Tool Gate - 2026-06-25

Status: active standard  
Owner: Auditor for per-tool review; Quality Control for standard changes  
Scope: external skills, plugins, MCP servers, agent wrappers, installer scripts, memory/compression tools, and any repo that can alter agent behavior or read/write client brain data.

## Decision Summary

| Source | Decision | Allowed use | Required guardrails |
| --- | --- | --- | --- |
| `nvidia/skillspector` | Conditional pilot | Static-first audit command in a disposable checkout or future containerized gate. | Default `--no-llm`; no source file contents sent to LLM providers without explicit approval; document OSV dependency-coordinate egress; do not run as a global hook yet. |
| `mukul975/Anthropic-Cybersecurity-Skills` | Reference-only unless individually approved | Read individual skills as examples or source material. | Do not install wholesale; each copied skill needs this gate, license review, command review, and explicit approval. |
| `DeusData/codebase-memory-mcp` | Conditional/manual-only | Future sandbox experiment for codebase memory, only if repo rules change or a containerized deployment is approved. | No local stdio/Node MCP; no auto installer; no auto config writes; no committed `.codebase-memory`; manual checksum/signature review required. |
| `headroomlabs-ai/headroom` | Defer | Revisit only if token/memory compression becomes a validated bottleneck. | Do not let it rewrite `CLAUDE.md`/`AGENTS.md` or wrap production agents without A3 approval. |
| `DietrichGebert/ponytail` | Principle-only | Borrow the bias toward simple, reusable, standard-library-first work. | Do not install plugin hooks, hidden lifecycle context, or statusline changes. |
| `JuliusBrussee/caveman` | Reject | None. | Conflicts with professional tone/workflow and uses risky installer/memory rewrite patterns. |
| `mattpocock/skills` (plugin `mattpocock-skills`) | Allow (2026-10-21) | Engineering workflow skills enabled in repo `.claude/settings.json` and the cloud setup script. A3: [`proposals/a3-mattpocock-skills-plugin.md`](../proposals/a3-mattpocock-skills-plugin.md). | Skills only (no hooks or MCPs) as of v1.3.1; re-review if a release adds hooks or MCP servers. |
| Inngest (durable workflow SaaS) | Defer (2026-10-21) | None now. The self-healing loop runs on GitHub Actions with Linear labels as state ([docs/127](127-self-healing-loop.md)). | Revisit with an A3 only if minute-level reaction becomes a requirement. |
| PostHog (product analytics, replay) | Defer to phase 2 A3 (2026-10-21) | None in this repository. Chris asked for PostHog in the stack (2026-12-30); the V5 app, in its own repository, sends screen names by account id only, with no PostHog SDK and no replay. | Own A3 with PII, replay masking, egress and consent review before any SDK or replay ships. |
| Latitude and Langfuse (agent tracing) | Prepare, switched off (Chris, 2026-12-30) | `runtime/sentry-instrument.mjs` can send agent turns to either one. Both are off until their keys are set. Langfuse is reached through the OpenTelemetry packages already here; no Langfuse package is installed. | Before setting keys: Chris approves the plan or server and its cost, where prompts and answers (which can include customer details) may be stored, how long they are kept, and who can read them. Rollback: remove the keys and restart. |
| `morluto/rea` (npm `rea-agents`, REA) | Conditional pilot, approved by Chris (2026-11-13) | CLI only, pinned `rea-agents@6.9.0`, in the disposable cloud container, behind the `/rea` skill. A3: [`proposals/a3-rea-reverse-engineering.md`](../proposals/a3-rea-reverse-engineering.md). | No `rea setup`, no MCP registration (local stdio MCP ban), no engine installs; public or Chris-owned targets only; copy structure and behavior, never code or assets. |
| `pbakaus/impeccable` (Impeccable design skill) | Allow, skill and subagents only (2026-11-30) | Global Claude Code skill at 4.12.1. A3: [`proposals/a3-impeccable-design-skill.md`](../proposals/a3-impeccable-design-skill.md). | No design hook, browser host, extension, `login` or `connect`. Upgrade with `CI=1` and `--no-hooks` after a re-review. |

## Required Gate Before Any Install

1. Create or reference an A3 that names the intended use, ROI/security justification, owner, rollback path, and approval record.
2. Review license, provenance, maintainership, release integrity, and security policy.
3. Review egress: source contents, prompts, env vars, dependency names/versions, telemetry, update checks, and third-party API calls.
4. Review installer and update behavior. Avoid remote-code installers such as `curl | bash`, unpinned `npx`, unsigned binaries, and scripts that mutate global agent config.
5. Review permissions: filesystem reads/writes, network access, repo writes, hooks, shell commands, memory writes, and config writes.
6. Run a SkillSpector static scan where applicable. Default to `--no-llm`; LLM-backed scanning requires explicit approval because it can transmit file contents.
7. Confirm the tool does not violate the local-MCP ban. MCP servers must be containerized on Hetzner if adopted; local stdio MCP servers and local Node MCPs remain prohibited.
8. Record a verdict and human approval in the A3 or a linked decision log before enabling the tool globally.

## Verdict Vocabulary

- `allow`: Approved for the named scope after A3, license, egress, scan, install-boundary, and rollback review.
- `conditional_pilot`: Useful enough to test only in a disposable checkout, sandbox, or container with named controls.
- `reference_only`: Safe to read, quote, or adapt manually, but not install or execute.
- `defer`: Potentially useful, but not needed now or not worth current operational risk.
- `reject`: Not allowed for this brain because risk, workflow conflict, quality, or policy violation outweighs benefit.

## Global Workflow Use

- Use `codex-security:security-scan`, `codex-security:security-diff-scan`, and `codex-security:threat-model` for sensitive/security work.
- Use `ssr-page-audit` and `pagespeed-95-gate` for Command Center performance work.
- Use `repo-parity-release-audit` before wrap-up or ship when deploy alignment matters.
- Use the existing GSD review/verify skills for phase work and acceptance checks.

## Non-Goals

This standard does not approve any third-party repo as a live global hook. It installs a review process and an internal skill only. Production workflow changes still require the gate verdict and explicit approval.
