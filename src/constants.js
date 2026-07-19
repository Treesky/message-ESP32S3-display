import os from "node:os";
import path from "node:path";

export const PROTOCOL_VERSION = 1;
export const APPROVAL_TTL_MS = 3 * 60 * 60 * 1000;
export const ACTION_TIMEOUT_MS = 8_000;
export const MAX_JSON_LINE_BYTES = 1024 * 1024;
export const DEVICE_COMMAND_MAX_CHARS = 512;
export const DEVICE_DESCRIPTION_MAX_CHARS = 384;
export const DEVICE_TOOL_NAME_MAX_CHARS = 64;

export function defaultRuntimeDirectory() {
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Caches", "codex-hw");
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : "user";
  return path.join(os.tmpdir(), `codex-hw-${uid}`);
}

export function defaultSocketPath() {
  return path.join(defaultRuntimeDirectory(), "hub.sock");
}
