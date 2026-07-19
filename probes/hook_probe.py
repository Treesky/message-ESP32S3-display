#!/usr/bin/env python3

import json
import os
import sys
import time
from pathlib import Path


WORKSPACE = Path(__file__).resolve().parents[1]
OUTPUT_DIRECTORY = WORKSPACE / "probe-output"
OUTPUT_PATH = OUTPUT_DIRECTORY / "hook-events.jsonl"


def main() -> int:
    raw_input = sys.stdin.read()

    try:
        hook_input = json.loads(raw_input)
    except json.JSONDecodeError:
        hook_input = {
            "_parse_error": True,
            "_raw_input": raw_input,
        }

    record = {
        "recorded_at_ms": int(time.time() * 1000),
        "pid": os.getpid(),
        "parent_pid": os.getppid(),
        "environment": {
            "CODEX_THREAD_ID": os.environ.get("CODEX_THREAD_ID"),
            "CODEX_HOME": os.environ.get("CODEX_HOME"),
            "PWD": os.environ.get("PWD"),
            "TERM": os.environ.get("TERM"),
        },
        "hook_input": hook_input,
    }

    OUTPUT_DIRECTORY.mkdir(parents=True, exist_ok=True)
    with OUTPUT_PATH.open("a", encoding="utf-8") as output_file:
        output_file.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")))
        output_file.write("\n")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
