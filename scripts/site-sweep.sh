#!/usr/bin/env bash
# Daily site quality sweep runner (docs/92; scripts/site-quality-sweep.mjs).
# systemd: deployment/remote/systemd/openbrain-site-sweep.{service,timer}.
#
# Exists because the unit's original `EnvironmentFile=-/opt/openbrain/master.env`
# pointed at a file that does not exist on the host — so the sweep would have run
# with no credentials at all (and, being a `-` optional path, silently). The env
# actually lives in the repo clone's own .env, which systemd cannot parse directly
# (quoted and multi-line values), so it is sourced by bash here — the same pattern
# maya-gate.sh already uses on this host.
set -euo pipefail

REPO_ROOT="${SWEEP_REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
export PATH="/opt/homebrew/bin:/opt/node22/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

LOG_DIR="$HOME/.site-sweep/logs"
mkdir -p "$LOG_DIR"

cd "$REPO_ROOT"
set -a
[ -f "$REPO_ROOT/.env" ] && . "$REPO_ROOT/.env"
[ -f "$HOME/.config/cleverwork/ob_readonly.env" ] && . "$HOME/.config/cleverwork/ob_readonly.env"
set +a

# Credit memo notices for accounting (docs/133). Runs first and never blocks the sweep; an
# undelivered notice stays queued in the database and goes out the next morning.
node "$REPO_ROOT/scripts/credit-memo-alerts.mjs" 2>&1 | tee -a "$LOG_DIR/credit-memo-alerts.log" \
  || echo "credit-memo-alerts FAILED"

# SWEEP_REPO_ROOT is what the sweep's own static analysis walks. It reads the Command
# Center as origin/main has it, so the checks describe the code that is live rather than
# this host's checkout, which only moves when someone pulls it. If the export fails, the
# sweep falls back to the checkout and says so.
export SWEEP_GIT_ROOT="$REPO_ROOT"
export SWEEP_REPO_ROOT="$REPO_ROOT"
SWEEP_TREE="$(mktemp -d)"
trap 'rm -rf "$SWEEP_TREE"' EXIT
if git -C "$REPO_ROOT" fetch --quiet origin +refs/heads/main:refs/remotes/origin/main \
  && git -C "$REPO_ROOT" archive refs/remotes/origin/main app/command-center | tar -x -C "$SWEEP_TREE"; then
  export SWEEP_REPO_ROOT="$SWEEP_TREE"
else
  echo "site-sweep: could not export origin/main; static checks read the host checkout" >&2
  export SWEEP_TREE_FALLBACK=1
fi
node "$REPO_ROOT/scripts/site-quality-sweep.mjs" "$@" 2>&1 | tee -a "$LOG_DIR/site-sweep.log"
