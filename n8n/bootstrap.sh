#!/bin/sh
# Container entrypoint for local n8n: on first start, import the LendLoop
# workflows from ./workflows and publish them, then run n8n as usual.
# Later starts leave the workflows alone so edits made in the editor survive.
# To reset them to the versions in git: `docker compose down -v`.
set -eu

N8N="${N8N_BIN:-n8n}"
WORKFLOWS_DIR="${WORKFLOWS_DIR:-/workflows}"
IDS="LendLoopErrorHdlr LendLoopLoanEvents LendLoopOverdueRem"

if ! "$N8N" list:workflow 2>/dev/null | grep -q '^LendLoopLoanEvents|'; then
  echo "[bootstrap] importing LendLoop workflows"
  "$N8N" import:workflow --separate --input="$WORKFLOWS_DIR"
  for id in $IDS; do
    "$N8N" publish:workflow --id="$id"
  done
fi

exec "$N8N" start
