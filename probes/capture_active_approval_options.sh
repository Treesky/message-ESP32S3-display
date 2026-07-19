#!/bin/bash

set -euo pipefail

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
output_dir="$project_dir/probe-output"

"$output_dir/bin/ax-press-matching" com.openai.codex approval-options-click \
  > "$output_dir/approval-options-result.json" &
options_pid=$!
sleep 1

if ! kill -0 "$options_pid" 2> /dev/null; then
  wait "$options_pid"
  exit 4
fi

"$output_dir/bin/ax-probe" com.openai.codex \
  > "$output_dir/codex-app-ax-approval-options.json"
wait "$options_pid"
