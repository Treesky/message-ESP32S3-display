#!/bin/bash

set -euo pipefail

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
output_dir="$project_dir/probe-output"

sleep "${1:-1}"
for attempt in 1 2 3 4 5; do
  "$output_dir/bin/ax-press-matching" com.openai.codex approval-options-click \
    > "$output_dir/approval-options-result.json" 2> /dev/null &
  options_pid=$!
  sleep 1
  if kill -0 "$options_pid" 2> /dev/null; then
    sleep 1
    "$output_dir/bin/ax-probe" com.openai.codex \
      > "$output_dir/codex-app-ax-approval-options.json"
    wait "$options_pid"
    exit 0
  fi
  wait "$options_pid" || true
  "$output_dir/bin/ax-press-matching" com.openai.codex task-waiting \
    > "$output_dir/task-switch-result.json"
  sleep 1
done

echo "Approval options were not found after 5 attempts." >&2
exit 4
