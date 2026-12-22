#!/usr/bin/env bash
# Runs the migration 355 suite in a throwaway database. Needs psql and a Postgres it may create
# databases on (PGHOST/PGUSER/... as usual). Never point it at the client brain.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
DB="invoice_audit_weekly_test_$$"
psql -qd postgres -c "create database $DB"
trap 'psql -qd postgres -c "drop database $DB"' EXIT
run() { psql -qXtA -v ON_ERROR_STOP=1 -d "$DB" "$@"; }
run -f scripts/tests/invoice-audit-weekly-fixture.sql
MIGRATION=schemas/cleverwork-roofer/355-invoice-audit-weekly-run-and-cm-matching.sql
run -f "$MIGRATION" >/dev/null
run -f "$MIGRATION" >/dev/null 2>&1 || { echo "FAIL: migration is not re-runnable"; exit 1; }
run -f scripts/tests/invoice-audit-weekly.sql | grep -E 'PASS|FAIL'
