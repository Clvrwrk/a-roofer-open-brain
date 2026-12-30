#!/usr/bin/env bash
# lint-design.sh — RETIRED 2026-11-04.
#
# This used to lint config/brand/DESIGN.md with the @google/design.md CLI. That
# file is now a pointer, the vendored spec is gone, and nothing calls this script
# (scripts/verify-deployment.sh no longer runs it). The design system is
# https://ds-v2.proexteriorsus.net (agent-rules.md); brand compliance check is
#   node packages/ds/scripts/lint.mjs <app dir>      (run in CRM_PWA)
# Kept as a stub so old docs and muscle memory get a clear answer, not a failure.
echo "lint-design: retired 2026-11-04. Use ds-v2 brand compliance: node app/command-center/scripts/verify-brand-compliance.mjs (see https://ds-v2.proexteriorsus.net/)." >&2
exit 0
