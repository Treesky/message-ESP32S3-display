import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { defaultSocketPath, PROTOCOL_VERSION } from "./constants.js";
import { attachJsonLines, writeJsonLine } from "./json-lines.js";
import { TerminalApprovalDetector } from "./terminal-approval-detector.js";

const projectDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export async function runCliWrapper(
  codexArguments,
  {
    socketPath = process.env.CODEX_HW_SOCKET ?? defaultSocketPath(),
    codexBinary = process.env.CODEX_HW_CODEX_BIN ?? "codex",
    pythonBinary = process.env.CODEX_HW_PYTHON ?? "/usr/bin/python3",
  } = {},
) {
  const instanceId = randomUUID();
  const detector = new TerminalApprovalDetector();
  let hubSocket = null;
  let lastCapabilities = "";

  const child = spawn(
    pythonBinary,
    [
      path.join(projectDirectory, "scripts", "pty_bridge.py"),
      codexBinary,
      ...codexArguments,
    ],
    {
      env: {
        ...process.env,
        CODEX_HW_SOURCE: "cli",
        CODEX_HW_INSTANCE_ID: instanceId,
        CODEX_HW_SOCKET: socketPath,
        CODEX_HW_ROWS: String(process.stdout.rows ?? 24),
        CODEX_HW_COLUMNS: String(process.stdout.columns ?? 80),
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

  const connectTimer = setInterval(() => {
    if (!hubSocket || hubSocket.destroyed) {
      hubSocket = connectHub({
        socketPath,
        instanceId,
        detector,
        child,
        onClosed: () => {
          hubSocket = null;
        },
      });
    }
  }, 1_000);
  connectTimer.unref();

  hubSocket = connectHub({
    socketPath,
    instanceId,
    detector,
    child,
    onClosed: () => {
      hubSocket = null;
    },
  });

  const wasRaw = process.stdin.isRaw === true;
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();
  const handleInput = (chunk) => {
    child.stdin.write(chunk);
  };
  process.stdin.on("data", handleInput);

  child.stdout.on("data", (chunk) => {
    process.stdout.write(chunk);
    const capabilities = detector.ingest(chunk.toString("utf8"));
    const serialized = JSON.stringify(capabilities);
    if (
      hubSocket &&
      !hubSocket.destroyed &&
      serialized !== lastCapabilities
    ) {
      lastCapabilities = serialized;
      writeJsonLine(hubSocket, {
        version: PROTOCOL_VERSION,
        type: "cli_capabilities",
        instance_id: instanceId,
        approve_once: capabilities.approveOnce,
        approve_for_session: capabilities.approveForSession,
      });
    }
  });
  child.stderr.pipe(process.stderr);

  try {
    return await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (signal) {
          resolve(1);
          return;
        }
        resolve(code ?? 0);
      });
    });
  } finally {
    clearInterval(connectTimer);
    hubSocket?.destroy();
    process.stdin.off("data", handleInput);
    if (process.stdin.listenerCount("data") === 0) {
      process.stdin.pause();
    }
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(wasRaw);
    }
  }
}

function connectHub({
  socketPath,
  instanceId,
  detector,
  child,
  onClosed,
}) {
  const socket = net.createConnection(socketPath);
  socket.on("connect", () => {
    writeJsonLine(socket, {
      version: PROTOCOL_VERSION,
      type: "cli_session_hello",
      instance_id: instanceId,
      pid: process.pid,
    });
    const capabilities = detector.getCapabilities();
    writeJsonLine(socket, {
      version: PROTOCOL_VERSION,
      type: "cli_capabilities",
      instance_id: instanceId,
      approve_once: capabilities.approveOnce,
      approve_for_session: capabilities.approveForSession,
    });
  });
  attachJsonLines(socket, {
    onMessage: (message) => {
      if (message.type !== "cli_action") {
        return;
      }

      const option = detector.findOption(message.action);
      if (!option) {
        writeJsonLine(socket, {
          version: PROTOCOL_VERSION,
          type: "cli_action_result",
          request_id: message.request_id,
          accepted: false,
          reason:
            message.action === "approve_for_session"
              ? "session_approval_unavailable"
              : "approval_option_not_detected",
        });
        return;
      }

      child.stdin.write(`${option.number}\r`);
      writeJsonLine(socket, {
        version: PROTOCOL_VERSION,
        type: "cli_action_result",
        request_id: message.request_id,
        accepted: true,
        reason: "input_injected",
      });
    },
    onProtocolError: () => {
      socket.destroy();
    },
  });
  socket.on("error", () => {});
  socket.on("close", onClosed);
  return socket;
}
