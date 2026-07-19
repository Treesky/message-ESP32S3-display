#!/usr/bin/env python3

import json
import os
import socket
import sys
import tempfile
from pathlib import Path
from typing import Any


PROTOCOL_VERSION = 1
SOCKET_TIMEOUT_SECONDS = 0.25


def runtime_socket_path() -> str:
    configured = os.environ.get("CODEX_HW_SOCKET")
    if configured:
        return configured
    if sys.platform == "darwin":
        return str(
            Path.home()
            / "Library"
            / "Caches"
            / "codex-hw"
            / "hub.sock"
        )
    return str(
        Path(tempfile.gettempdir())
        / f"codex-hw-{os.getuid()}"
        / "hub.sock"
    )


def source_for(hook_input: dict[str, Any]) -> dict[str, str]:
    cli_instance_id = os.environ.get("CODEX_HW_INSTANCE_ID")
    if cli_instance_id:
        return {
            "kind": "cli",
            "instance_id": cli_instance_id,
        }
    return {
        "kind": "app",
        "instance_id": hook_input["session_id"],
    }


def write_debug(message: str) -> None:
    debug_path = os.environ.get("CODEX_HW_HOOK_DEBUG_LOG")
    if not debug_path:
        return
    try:
        with open(debug_path, "a", encoding="utf-8") as debug_file:
            debug_file.write(f"{message}\n")
    except OSError:
        pass


def main() -> int:
    try:
        hook_input = json.load(os.sys.stdin)
        envelope = {
            "version": PROTOCOL_VERSION,
            "type": "hook_event",
            "source": source_for(hook_input),
            "hook": hook_input,
        }
        encoded = (
            json.dumps(envelope, ensure_ascii=False, separators=(",", ":"))
            + "\n"
        ).encode("utf-8")

        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(SOCKET_TIMEOUT_SECONDS)
            client.connect(runtime_socket_path())
            client.sendall(encoded)
        return 0
    except Exception as error:
        write_debug(f"{type(error).__name__}: {error}")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
