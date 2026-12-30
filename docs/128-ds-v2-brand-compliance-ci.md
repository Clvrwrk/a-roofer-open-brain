# 128 — ds-v2 brand compliance CI (Command Center)

Linear: **PEC-1111** (UI/UX refresh M1.2), **PEC-1120** (M5.3 doc authority gate). Documentation task **t696u**.

## Purpose

Fail closed on brand regressions. Official ds-v2 favicons and logos are required in CI (`STRICT_BRAND_ASSETS=1`, PEC-1118). PEC-1119 (Layers B+C) cleared the hex/token ratchet baseline; CI now expects **zero** listed legacy debt — any new finding fails the build.

## What runs

- Script: `app/command-center/scripts/verify-brand-compliance.mjs` (zero npm dependencies)
- Baseline: `app/command-center/scripts/brand-compliance-baseline.json`
- Pipeline: `.woodpecker/verify.yaml` (step `brand`) on every pull request, on our own Woodpecker server
- Doc authority script: `scripts/verify-ds-v2-doc-authority.mjs` (blocks v1 `ds.proexteriorsus.net` / `@proexteriors/design-system` in root harness files and `.cursor/rules`; requires superseded banner on legacy pointer docs)

## Authority (ds-v2 only)

- https://ds-v2.proexteriorsus.net/agent-rules.md
- https://ds-v2.proexteriorsus.net/agents/components.json (`reuse_first_policy`)
- https://ds-v2.proexteriorsus.net/agents/assets.json
- Figma V5 `FhiB8jRcYZc5FhY4aCujV1` (`node-id=1-2`)
- Shared verifier kit: `Clvrwrk/brand-compliance-kit`

Do not cite `ds.proexteriorsus.net`, the retired CC `/design-system` site, or v1 `@proexteriors/ds` RULES as authority for new Command Center UI.

## Shrinking the baseline

After fixing ratcheted findings, remove their ids from `brand-compliance-baseline.json` (subset-only) or run:

```bash
cd app/command-center
node scripts/verify-brand-compliance.mjs --update-baseline
```

`--update-baseline` refuses to add new allowances not already in the file.