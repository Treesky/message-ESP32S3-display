#!/bin/bash

set -euo pipefail

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
source "$project_dir/scripts/firmware-config.sh"

build_dir="$project_dir/.arduino/build/codex_hw_display"
mkdir -p "$build_dir"

exec bash "$project_dir/scripts/arduino.sh" compile \
  --fqbn "$firmware_fqbn" \
  --output-dir "$build_dir" \
  "$project_dir/firmware/codex_hw_display"
