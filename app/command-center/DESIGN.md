# Command Center design authority (ds-v2)

**Anti-rollback:** Command Center UI work uses **only** the ds-v2 design system. Older v1 (`ds.proexteriorsus.net`, in-app `/design-system`, and legacy `--color-*` tokens) is retired debt tracked by CI — do not reintroduce it.

## Source of truth

| Resource | URL |
| --- | --- |
| Agent rules (brand, tokens, shell) | https://ds-v2.proexteriorsus.net/agent-rules.md |
| Component catalog (reuse-first, 11 sections) | https://ds-v2.proexteriorsus.net/agents/components.json |
| Asset manifest | https://ds-v2.proexteriorsus.net/agents/assets.json |
| Figma V5 — Brand & Component Audit (`node-id=1-2`) | https://www.figma.com/design/FhiB8jRcYZc5FhY4aCujV1/Pro-Exteriors-V5-%E2%80%94-Brand---Component-Audit?node-id=1-2 |
| Verifier + starter assets | https://github.com/Clvrwrk/brand-compliance-kit |

## Reuse-first

Before inventing UI, search `/agents/components.json` by section or keyword and reuse an existing Figma V5 component variant. New components require a documented gap (agent-rules §8).

## CI ratchet

`npm run brand:verify` (`.github/workflows/brand-compliance.yml` on PRs touching this app) enforces:

- Zero tolerance for retired reds and Cross/P faith emblem outside `faith-programs/`
- No **new** legacy hex literals, Plus Jakarta Sans, or classless `<button>` elements vs `scripts/brand-compliance-baseline.json` (baseline may only shrink)
- `STRICT_BRAND_ASSETS=1` / `--strict-brand-assets` after PEC-1118 for official ds-v2 favicons and logos

## Migration note (PEC-1118 / PEC-1119)

This app still ships legacy `public/favicon.svg` and pre-ds-v2 tokens in places. Do not add new legacy patterns; shrink the baseline as you migrate.