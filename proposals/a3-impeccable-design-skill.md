# A3: Impeccable design skill (global, Claude Code)

**Status:** allow, skill and subagents only. Global install requested by Chris, 2026-11-30.
**Owner:** Chris (engineering workflow)
**ROI:** One repeatable design review and polish vocabulary (critique, audit, polish, harden) for UI work in every repo, plus a deterministic detector, instead of re-prompting each session.

## Scope

`pbakaus/impeccable` at `skill-v4.12.1` (engine 0.1.33), installed at user scope for Claude Code: `~/.claude/skills/impeccable` and five `~/.claude/agents/impeccable-*.md` subagents. It replaces 4.8.2, which was installed on 2026-11-09 with no A3. Developer workflow only: not part of the brain, holds no client data, not an agent skill of any roofing agent.

Not in scope: the design hook, the `connect` and Pro features, sign-in, and other harnesses (Codex, Cursor, Gemini, Grok, Hermes).

## Gate checklist

- [x] License and provenance: Apache-2.0, Paul Bakaus, public GitHub repo. npm 4.12.1 launcher and checksum file are byte-identical to the `skill-v4.12.1` tag (commit `4192acd3`).
- [x] Release integrity: the darwin-arm64 engine from npm hashes to `9cb1ab01...072e`, matching the tag. The installer verifies an Ed25519 signature on the skill bundle before extraction. The binary is ad-hoc signed only, with no Apple Developer ID. Nothing has npm install scripts.
- [x] Prior copy: the installed 4.8.2 matched its upstream tag except for line endings in `impeccable.cmd`, so no local edits are lost.
- [x] Egress: engine and bundle downloads (GitHub, impeccable.style), an update check, and the roll API at `impeccable.style/api` used by new-design rolls. Anonymous roll usage data is on by default; `impeccable telemetry off` or `DO_NOT_TRACK=1` turns it off. An OpenAI image fallback exists and needs a key.
- [x] Permissions: `--no-hooks` was used, so no settings file or lifecycle hook was written. **Missed in review, found after install:** `install` also registers a native-messaging host (`style.impeccable.browser`, plus `~/.impeccable/browser/host`) with every Chromium browser, so an agent can drive the browser through Impeccable's extension. There is no opt-out flag. It was active for a few minutes with no copy of the extension found, then removed from all six browsers and confirmed gone; copies are in `~/impeccable-build/removed-browser-host/`.
- [x] Local-MCP ban: install registers no MCP server. A remote MCP exists behind `connect` and is out of scope.
- [x] SkillSpector 2.13.7, static, `--no-llm`: headline `DO_NOT_INSTALL`, 52 findings (14 HIGH, 38 MEDIUM); 4.8.2 scores the same with 45. The HIGH findings and the network findings were read: wording matches, documented settings paths, and `localhost` fetches in live mode. The EA2 findings were read after the install and are wording matches too. Coverage was partial: 57 of 63 components fully inspected. The compiled engine was not scanned; its Rust source was spot-checked for endpoints, telemetry and MCP writes.
- [x] Rollback: restore `~/impeccable-build/backup-4.8.2/`, or delete the skill folder and the five agent files.
- [x] Human approval: Chris asked for the global install, 2026-11-30.

## Guardrails

- No design hook, globally or per project, without its own approval. Do not run `impeccable hooks on`.
- Live mode: its Apply step can start `codex` or `claude` with permission checks off when no chat session has polled in the last minute. Start live mode only with `IMPECCABLE_LIVE_COPY_AGENT=chat` (or `off`), and only against a local checkout.
- `init` and `document` write `PRODUCT.md` and `DESIGN.md`. In Pro Exteriors repos the design system is ds.proexteriorsus.net, so a generated `DESIGN.md` must not replace it.
- No `login`, `connect` or Pro features without a new review.
- No browser host and no Impeccable browser extension without its own approval. The installer skips the host only when `CI` is set (`crates/cli/src/router.rs`, `register_browser_host`).
- Upgrade only after a re-review, with `CI=1 npx impeccable@<version> install -y --scope=global --providers=claude --no-hooks`, then check that no `style.impeccable.browser.json` exists. Do not run a plain `npx impeccable update`; the skill may suggest it.
- The engine cache `~/.impeccable/bin` is a symlink to M4 `AppData/Caches/impeccable/bin` (storage law rule 4).
