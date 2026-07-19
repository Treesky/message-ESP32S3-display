#!/bin/bash

set -euo pipefail

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
arduino_home="$project_dir/.arduino"

export ARDUINO_DIRECTORIES_DATA="$arduino_home/data"
export ARDUINO_DIRECTORIES_DOWNLOADS="$arduino_home/downloads"
export ARDUINO_DIRECTORIES_USER="$arduino_home/user"
export ARDUINO_BUILD_CACHE_PATH="$arduino_home/cache"
export ARDUINO_BOARD_MANAGER_ADDITIONAL_URLS="https://espressif.github.io/arduino-esp32/package_esp32_index.json"
export ARDUINO_UPDATER_ENABLE_NOTIFICATION="false"

exec "$arduino_home/bin/arduino-cli" "$@"
