#!/bin/bash

set -euo pipefail

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
output_dir="$project_dir/native/bin"
module_cache="$project_dir/probe-output/module-cache"

mkdir -p "$output_dir" "$module_cache"
CLANG_MODULE_CACHE_PATH="$module_cache" clang \
  -fobjc-arc \
  "$project_dir/native/macos/codex_ax_controller.m" \
  -o "$output_dir/codex-ax-controller" \
  -framework AppKit \
  -framework ApplicationServices
