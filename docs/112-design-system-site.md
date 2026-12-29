# 112 — The living design system at `/design-system` (superseded)

**Status:** superseded 2026-11-04 · **Owner:** Cleverwork · **Shipped:** 2026-09-14

The Command Center design-system site (`cc.proexteriorsus.net/design-system`) is retired. **ds-v2** is now the design authority for Command Center (PEC-1111).

- **Live reference:** https://ds-v2.proexteriorsus.net
- **Agent rules:** https://ds-v2.proexteriorsus.net/agent-rules.md
- **Components:** https://ds-v2.proexteriorsus.net/agents/components.json
- **CI / anti-rollback:** [`docs/128-ds-v2-brand-compliance-ci.md`](128-ds-v2-brand-compliance-ci.md)
- **App contract:** [`app/command-center/DESIGN.md`](../app/command-center/DESIGN.md)

CC routes `/design-system` and `/design-system/*` redirect to https://ds-v2.proexteriorsus.net (`design-system-redirect.ts`).

Historical v1 (`ds.proexteriorsus.net`, `@proexteriors/ds`) is not an authority for new Command Center work.

The full previous text is in git history: `git show 8320236b:docs/112-design-system-site.md`.