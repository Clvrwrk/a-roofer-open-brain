#!/usr/bin/env bash
# verify-deployment.sh — end-to-end smoke test + go-live gate (docs/06).
# Exits non-zero if any CRITICAL check fails. Safe to run repeatedly.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0; FAIL=0; WARN=0
ok()   { printf "\033[1;32m✓ %s\033[0m\n" "$*"; PASS=$((PASS+1)); }
bad()  { printf "\033[1;31m✗ %s\033[0m\n" "$*"; FAIL=$((FAIL+1)); }
warn() { printf "\033[1;33m! %s\033[0m\n" "$*"; WARN=$((WARN+1)); }
is_set() {
  [[ -n "${1:-}" && "$1" != "__set_me__" && "$1" != *"YOUR-PROJECT"* && "$1" != *"CLIENT"* && "$1" != "null" ]]
}

echo "== a-roofers-open-brain :: deployment verification =="

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ROOT/.env"
  set +a
fi

# 1. Secrets present (names from config/.env.example)
if [[ -f "$ROOT/.env" ]]; then
  ok ".env present"
  for k in SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY; do
    if grep -q "^${k}=" "$ROOT/.env" && is_set "${!k:-}"; then ok "env: $k set"; else bad "env: $k missing or placeholder"; fi
  done
else bad ".env missing"; fi

# 2. No secrets committed to git history (CRITICAL)
if git -C "$ROOT" rev-parse >/dev/null 2>&1; then
  if git -C "$ROOT" ls-files | grep -E '(^|/)\.env$' >/dev/null; then
    bad ".env is tracked by git — remove it from the index"
  else ok ".env is not tracked by git"; fi
  if git -C "$ROOT" grep -nIE 'xox[baprs]-[A-Za-z0-9-]{20,}|xapp-[A-Za-z0-9-]{20,}|sbp_[A-Za-z0-9_]{20,}|-----BEGIN|SUPABASE_SERVICE_ROLE_KEY=eyJ[A-Za-z0-9_-]{20,}' -- . ':!*.example*' ':!config/.env.example' ':!scripts/verify-deployment.sh' >/dev/null 2>&1; then
    warn "possible secret-shaped strings in tracked files — review"
  else ok "no obvious secret strings in tracked files"; fi
else warn "not a git repo yet — run git init"; fi

# 3. Schema: required tables exist (CRITICAL) — needs SUPABASE_DB_URL + psql
if command -v psql >/dev/null && is_set "${SUPABASE_DB_URL:-}"; then
  for t in thoughts property jurisdiction regulatory_snapshot client job insurance_claim manufacturer_warranty atom_access_log; do
    if psql "$SUPABASE_DB_URL" -tAc "select to_regclass('public.$t')" 2>/dev/null | grep -q "$t"; then
      ok "table public.$t exists"
    else bad "table public.$t missing"; fi
  done
  # RLS enabled on every Cleverwork table
  for t in thoughts property jurisdiction regulatory_snapshot inspector_notes client job crew insurance_claim manufacturer_warranty atom_access_log; do
    rls=$(psql "$SUPABASE_DB_URL" -tAc "select relrowsecurity from pg_class where relname='$t'" 2>/dev/null)
    [[ "$rls" == "t" ]] && ok "RLS enabled on $t" || bad "RLS NOT enabled on $t"
  done
else warn "psql/SUPABASE_DB_URL unavailable — skipping live schema checks"; fi

# 4. Server tests (offline, mock DB)
if command -v deno >/dev/null; then
  if (cd "$ROOT/server" && deno test --quiet tests/ >/dev/null 2>&1); then ok "server smoke tests pass"
  else bad "server smoke tests failed (cd server && deno test tests/)"; fi
else warn "deno unavailable — skipping server tests"; fi

# 5. The knowledge MCP scaffold is not a Command Center dependency.
ok "knowledge MCP remains uncommissioned; excluded from production readiness"

# 6. Command Center reachable and serving the live dashboard build (if configured)
DASHBOARD_ORIGIN="${DASHBOARD_URL:-${COMMAND_CENTER_PUBLIC_URL:-}}"
DASHBOARD_ORIGIN="${DASHBOARD_ORIGIN%/}"
if is_set "${DASHBOARD_ORIGIN:-}" && command -v curl >/dev/null; then
  code=$(curl -s -o /dev/null -w "%{http_code}" "$DASHBOARD_ORIGIN/" 2>/dev/null)
  [[ "$code" == "200" ]] && ok "command-center / → 200" || bad "command-center / → ${code:-no response}"

  health_file=$(mktemp)
  health_code=$(curl -s -o "$health_file" -w "%{http_code}" "$DASHBOARD_ORIGIN/healthz" 2>/dev/null)
  if [[ "$health_code" == "200" ]]; then
    ok "command-center /healthz → 200"
    if command -v node >/dev/null; then
      health_eval=$(node -e '
        const fs = require("fs");
        const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        const failures = [];
        if (data.phase !== "live-command-center") failures.push(`phase=${data.phase}`);
        if (!Number.isFinite(data.liveWorkItems) || data.liveWorkItems <= 0) failures.push(`liveWorkItems=${data.liveWorkItems}`);
        if (data.liveSurfaceStatus !== "live") failures.push(`liveSurfaceStatus=${data.liveSurfaceStatus}`);
        process.stdout.write(failures.length ? failures.join("; ") : "ok");
      ' "$health_file" 2>/dev/null || printf "invalid health json")
      [[ "$health_eval" == "ok" ]] && ok "command-center health proves live dashboard surface" || bad "command-center health not live: $health_eval"
    else
      grep -q '"phase": "live-command-center"' "$health_file" && ok "command-center health phase is live-command-center" || bad "command-center health phase is not live-command-center"
    fi
  else
    bad "command-center /healthz → ${health_code:-no response}"
  fi
  rm -f "$health_file"

  snapshot_code=$(curl -s -o /dev/null -w "%{http_code}" "$DASHBOARD_ORIGIN/weekly-snapshot" 2>/dev/null)
  [[ "$snapshot_code" == "200" ]] && ok "command-center /weekly-snapshot → 200" || bad "command-center /weekly-snapshot → ${snapshot_code:-no response}"

  queue_file=$(mktemp)
  queue_code=$(curl -s -o "$queue_file" -w "%{http_code}" "$DASHBOARD_ORIGIN/api/agent/work-queue" 2>/dev/null)
  if [[ "$queue_code" == "200" ]]; then
    ok "command-center work-queue API → 200"
    if command -v node >/dev/null; then
      queue_eval=$(node -e '
        const fs = require("fs");
        const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        const failures = [];
        if (data.source !== "live") failures.push(`source=${data.source}`);
        if (!Number.isFinite(data.count) || data.count <= 0) failures.push(`count=${data.count}`);
        if (Array.isArray(data.errors) && data.errors.length) failures.push(`errors=${data.errors.join(",")}`);
        process.stdout.write(failures.length ? failures.join("; ") : "ok");
      ' "$queue_file" 2>/dev/null || printf "invalid queue json")
      [[ "$queue_eval" == "ok" ]] && ok "command-center work-queue API is live" || bad "command-center work-queue API not live: $queue_eval"
    else
      grep -q '"source": "live"' "$queue_file" && ok "command-center work-queue source is live" || bad "command-center work-queue source is not live"
    fi
  else
    bad "command-center work-queue API → ${queue_code:-no response}"
  fi
  rm -f "$queue_file"
else warn "DASHBOARD_URL/COMMAND_CENTER_PUBLIC_URL unset — skipping command-center ping"; fi

# 7. Design system: governed by ds-v2 (https://ds-v2.proexteriorsus.net, agent-rules.md in
#    Clvrwrk/CRM_PWA), which builds and lints its own tokens. The old DESIGN.md lint and
#    Tailwind-theme drift check were removed on 2026-11-04 with the files they checked.
ok "design system: ds-v2.proexteriorsus.net (no brain-local token files to verify)"

echo ""
echo "== summary: $PASS passed, $WARN warnings, $FAIL failed =="
[[ $FAIL -eq 0 ]] || { echo "go-live gate: BLOCKED (see docs/06-security-checklist.md)"; exit 1; }
echo "go-live gate: CLEAR"
