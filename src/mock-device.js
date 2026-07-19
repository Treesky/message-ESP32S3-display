import { randomUUID } from "node:crypto";
import net from "node:net";

import { defaultSocketPath, PROTOCOL_VERSION } from "./constants.js";
import { attachJsonLines, writeJsonLine } from "./json-lines.js";

export async function runMockDevice({
  socketPath = process.env.CODEX_HW_SOCKET ?? defaultSocketPath(),
} = {}) {
  const socket = net.createConnection(socketPath);
  let generationId = null;
  let currentApproval = null;

  attachJsonLines(socket, {
    onMessage: (message) => {
      if (message.type === "hub_hello") {
        generationId = message.generation_id;
      }
      if (message.type === "hub_state") {
        generationId = message.generationId;
        currentApproval = message.current;
        renderState(message);
      }
      if (message.type === "action_result") {
        process.stdout.write(
          `\nAction result: ${message.accepted ? "accepted" : "rejected"} (${message.reason})\n`,
        );
      }
    },
    onProtocolError: (error) => {
      process.stderr.write(`${error.message}\n`);
    },
  });

  socket.on("connect", () => {
    writeJsonLine(socket, {
      version: PROTOCOL_VERSION,
      type: "device_hello",
      device_id: "mock-device",
      firmware_version: "mock",
    });
  });
  socket.on("error", (error) => {
    process.stderr.write(`Mock device connection failed: ${error.message}\n`);
  });

  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();
  process.stdin.on("data", (chunk) => {
    const key = chunk.toString("utf8").toLowerCase();
    if (key === "q" || key === "\u0003") {
      socket.destroy();
      process.exit(0);
    }
    if (!currentApproval || !generationId) {
      return;
    }

    const action =
      key === "a"
        ? "approve_once"
        : key === "s"
          ? "approve_for_session"
          : null;
    if (!action) {
      return;
    }

    writeJsonLine(socket, {
      version: PROTOCOL_VERSION,
      type: "device_action",
      request_id: randomUUID(),
      generation_id: generationId,
      approval_id: currentApproval.id,
      action,
    });
  });

  await new Promise((resolve) => socket.once("close", resolve));
}

function renderState(message) {
  process.stdout.write("\x1Bc");
  process.stdout.write("Codex HW mock device\n\n");
  if (!message.current) {
    process.stdout.write("No approval pending.\n");
    process.stdout.write("\nPress q to quit.\n");
    return;
  }

  const approval = message.current;
  process.stdout.write(`Source: ${approval.source.kind}\n`);
  process.stdout.write(`Tool: ${approval.tool.name}\n`);
  process.stdout.write(`Command: ${approval.tool.command ?? "(none)"}\n`);
  process.stdout.write(`Reason: ${approval.tool.description ?? "(none)"}\n`);
  process.stdout.write(`Queue: 1 / ${message.pendingCount}\n`);
  process.stdout.write(`Status: ${approval.status}\n\n`);
  process.stdout.write("[a] Approve once\n");
  process.stdout.write(
    approval.capabilities.approveForSession
      ? "[s] Approve similar for session\n"
      : "[s] Session approval unavailable\n",
  );
  process.stdout.write("[q] Quit\n");
}
