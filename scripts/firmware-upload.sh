#!/bin/bash

set -euo pipefail

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
source "$project_dir/scripts/firmware-config.sh"

serial_port="${1:-${CODEX_HW_SERIAL_PORT:-/dev/cu.usbmodem1101}}"
build_dir="$project_dir/.arduino/build/codex_hw_display"

if [[ ! -e "$serial_port" ]]; then
  echo "Serial port not found: $serial_port" >&2
  echo "Reconnect the board and run: bash scripts/arduino.sh board list" >&2
  exit 1
fi

if [[ ! -d "$build_dir" ]]; then
  echo "Firmware is not built. Run npm run firmware:build first." >&2
  exit 1
fi

exec bash "$project_dir/scripts/arduino.sh" upload \
  --fqbn "$firmware_fqbn" \
  --port "$serial_port" \
  --input-dir "$build_dir" \
  "$project_dir/firmware/codex_hw_display"
