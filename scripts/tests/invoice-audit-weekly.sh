#!/usr/bin/env bash
# Runs the migration 355 and 357 suite in a throwaway database. Needs psql and a Postgres it may create
# databases on (PGHOST/PGUSER/... as usual). Never point it at the client brain.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
DB="invoice_audit_weekly_test_$$"
psql -qd postgres -c "create database $DB"
trap 'psql -qd postgres -c "drop database $DB"' EXIT
run() { psql -qXtA -v ON_ERROR_STOP=1 -d "$DB" "$@"; }
run -f scripts/tests/invoice-audit-weekly-fixture.sql
for MIGRATION in schemas/cleverwork-roofer/355-invoice-audit-weekly-run-and-cm-matching.sql \
                 schemas/cleverwork-roofer/357-qxo-lines-pass-as-billed.sql; do
  run -f "$MIGRATION" >/dev/null
  run -f "$MIGRATION" >/dev/null 2>&1 || { echo "FAIL: $MIGRATION is not re-runnable"; exit 1; }
done
run -f scripts/tests/invoice-audit-weekly.sql | grep -E 'PASS|FAIL'
