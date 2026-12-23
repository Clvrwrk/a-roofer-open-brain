# Command Center design authority (ds-v2)

**Anti-rollback (PEC-1118, Chris t696u):** Command Center Layer A uses **only** the ds-v2 design system. Do not cite or reintroduce v1 (`ds.proexteriorsus.net`), the retired in-app `/design-system` site, hand-coded logo SVGs, or pre-v2 token palettes (`#21486E`, retired reds, non-Inter stacks). Cross/P faith marks stay out of Command Center entirely (ds-v2 agent-rules §4b).

## Canonical URLs (source of truth)

| What | URL |
| --- | --- |
| Live design system | https://ds-v2.proexteriorsus.net/ |
| Agent rules (brand, tokens, shell) | https://ds-v2.proexteriorsus.net/agent-rules.md |
| Component catalog (reuse-first, 11 sections) | https://ds-v2.proexteriorsus.net/agents/components.json |
| Asset manifest | https://ds-v2.proexteriorsus.net/agents/assets.json |
| Token CSS (vendored copy) | `src/styles/pe-tokens.css` (sync from `/tokens/tokens.css` on ds-v2 bumps) |

Figma V5: `FhiB8jRcYZc5FhY4aCujV1` (`node-id=1-2`).

## Shell tokens (Layer A)

- Frame rail: `#0B1730` (`--pe-frame`), **208px** comfortable width
- Logo: white **7px** tile (`--pe-radius-sm`) with `/logo/logo-horizontal-light.svg` on the rail
- Top bar: **76px** min height, card surface `#FFFFFF` on `#EDF1F6` canvas (`--pe-surface`)
- Brand red: `#C22326` (`--pe-accent`); band navy: `#0C2442` (`--pe-band`)
- Typography: Inter only (`@fontsource/inter` in `AppShell.astro`); tabular figures on money/counts
- Favicons: `/favicon.ico`, `/logo/favicon.svg`, PNG sizes per `agents/assets.json` — wired via `src/components/BrandHead.astro`

## CI

- Verifier: `npm run brand:verify` → `scripts/verify-brand-compliance.mjs`
- Baseline ratchet: `scripts/brand-compliance-baseline.json` (legacy hex debt — shrink only)
- GitHub Actions: `.github/workflows/brand-compliance.yml` runs with **`STRICT_BRAND_ASSETS=1`** (official logo/favicon paths required)
- Contract doc: [`docs/128-ds-v2-brand-compliance-ci.md`](../../docs/128-ds-v2-brand-compliance-ci.md)

## Implementation map

| Area | Location |
| --- | --- |
| Global theme + shell CSS | `src/styles/global.css` |
| ds-v2 token import | `src/styles/pe-tokens.css` |
| App shell layout | `src/layouts/AppShell.astro` |
| Head favicon set | `src/components/BrandHead.astro` |
| Public brand assets | `public/logo/*`, `public/favicon.ico` |
| Chart.js executive palette | `src/scripts/executive-pipeline.ts` (`--pe-chart-*` hex) |

When ds-v2 publishes a token or asset change, update the vendored `pe-tokens.css`, refresh `public/logo/*` from the manifest, and re-run `npm run brand:verify` before merge.