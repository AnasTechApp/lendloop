#!/bin/sh
# Container entrypoint for local n8n: on first start, import the LendLoop
# workflows from ./workflows; on every start, publish any of them that isn't
# active yet; then run n8n as usual.
# Later starts don't re-import, so edits made in the editor survive.
# To reset the workflows to the versions in git: `docker compose down -v`.
set -eu

N8N="${N8N_BIN:-n8n}"
WORKFLOWS_DIR="${WORKFLOWS_DIR:-/workflows}"
# Error handler last: the other two name it in their settings, and if it
# fails to publish it shouldn't stop them from going live.
IDS="LendLoopLoanEvents LendLoopOverdueRem LendLoopErrorHdlr"

if ! "$N8N" list:workflow --onlyId 2>/dev/null | grep -qx 'LendLoopLoanEvents'; then
  echo "[bootstrap] importing LendLoop workflows"
  "$N8N" import:workflow --separate --input="$WORKFLOWS_DIR"
fi

active="$("$N8N" list:workflow --active=true --onlyId 2>/dev/null || true)"
for id in $IDS; do
  if ! printf '%s\n' "$active" | grep -qx "$id"; then
    "$N8N" publish:workflow --id="$id" || echo "[bootstrap] WARNING: could not publish $id" >&2
  fi
done

exec "$N8N" start
