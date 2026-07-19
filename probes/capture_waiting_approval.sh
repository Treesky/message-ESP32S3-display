#!/bin/bash

set -euo pipefail

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
output_dir="$project_dir/probe-output"

sleep "${1:-3}"
"$output_dir/bin/ax-press-matching" com.openai.codex task-waiting \
  > "$output_dir/task-switch-result.json"
sleep 1
"$output_dir/bin/ax-probe" com.openai.codex \
  > "$output_dir/codex-app-ax-waiting-approval.json"
