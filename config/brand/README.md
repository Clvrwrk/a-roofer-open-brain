# Brand

**Design tokens no longer live here (2026-11-04; authority repointed to ds-v2, PEC-1120).** The Pro Exteriors design system is **https://ds-v2.proexteriorsus.net/** — [`agent-rules.md`](https://ds-v2.proexteriorsus.net/agent-rules.md), [`agents/components.json`](https://ds-v2.proexteriorsus.net/agents/components.json), [`agents/assets.json`](https://ds-v2.proexteriorsus.net/agents/assets.json), shared verifier [Clvrwrk/brand-compliance-kit](https://github.com/Clvrwrk/brand-compliance-kit).

| File | What it is now |
| --- | --- |
| [`DESIGN.md`](./DESIGN.md) | A pointer to ds-v2. Not a token source and not linted. |
| [`assets/`](./assets/) | The legacy logo set (set A). Still read by the Command Center and `scripts/design-system-swag.mjs`; it moves to the ds-v2 logo set in a later migration. See [`assets/README.md`](./assets/README.md). |

Deleted on 2026-11-04: `tailwind.theme.json` (a Tailwind v3 export of the old DESIGN.md tokens that nothing rendered from) and the vendored DESIGN.md spec at `standards/design/vendor/design.md/`. The go-live gate (`scripts/verify-deployment.sh`) no longer lints DESIGN.md or checks the Tailwind theme.

Brand identity is still per-client (CONVENTIONS §9), but token values change only on ds-v2 (agent-rules K-03, G-03).