import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ApprovalQueue } from "../src/approval-queue.js";
import { CliSessionRegistry } from "../src/cli-session-registry.js";
import { HubServer } from "../src/hub-server.js";
import { attachJsonLines, writeJsonLine } from "../src/json-lines.js";

const projectDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

test("receives App hooks and drives a versioned device action", async (t) => {
  const runtimeDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "codex-hw-test-"),
  );
  const socketPath = path.join(runtimeDirectory, "hub.sock");
  const queue = new ApprovalQueue({ generationId: "test-generation" });
  const cliSessionRegistry = new CliSessionRegistry();
  const actionCalls = [];
  const accessibilityCalls = [];
  const actionRouter = {
    async inspectCapabilities() {
      return {
        approveOnce: true,
        approveForSession: true,
      };
    },
    async execute(action, approval) {
      actionCalls.push({ action, approval });
      return { accepted: true, reason: "test_accepted" };
    },
    async checkAccessibility(options) {
      accessibilityCalls.push(options);
      return { trusted: false, promptRequested: options.prompt };
    },
  };
  const hub = new HubServer({
    queue,
    actionRouter,
    cliSessionRegistry,
    socketPath,
    logger: { error() {} },
  });
  await hub.start();
  t.after(async () => {
    await hub.stop();
    await fs.rm(runtimeDirectory, { recursive: true, force: true });
  });

  const device = await connectJsonPeer(socketPath);
  t.after(() => device.socket.destroy());
  writeJsonLine(device.socket, {
    version: 1,
    type: "device_hello",
    device_id: "test-device",
  });
  await device.next((message) => message.type === "hub_hello");

  const permissionHook = {
    hook_event_name: "PermissionRequest",
    session_id: "app-session",
    turn_id: "turn-1",
    cwd: projectDirectory,
    tool_name: "Bash",
    tool_input: {
      command: "ps -axo pid,comm | head",
      description: "Read the process list",
    },
  };
  await runHookBridge(socketPath, permissionHook);
  const state = await device.next(
    (message) =>
      message.type === "hub_state" &&
      message.current?.capabilities.approveForSession === true,
  );

  assert.equal(state.current.source.kind, "app");
  assert.deepEqual(state.current.source, { kind: "app" });
  assert.equal(state.current.tool.command, "ps -axo pid,comm | head");
  assert.equal("input" in state.current.tool, false);

  writeJsonLine(device.socket, {
    version: 1,
    type: "device_action",
    request_id: "request-1",
    generation_id: state.generationId,
    approval_id: state.current.id,
    action: "approve_for_session",
  });
  const actionResult = await device.next(
    (message) =>
      message.type === "action_result" &&
      message.request_id === "request-1",
  );
  assert.equal(actionResult.accepted, true);
  assert.equal(actionCalls.length, 1);
  assert.equal(actionCalls[0].action, "approve_for_session");

  const admin = await connectJsonPeer(socketPath);
  t.after(() => admin.socket.destroy());
  writeJsonLine(admin.socket, {
    version: 1,
    type: "admin_accessibility",
    prompt: true,
  });
  const accessibility = await admin.next(
    (message) => message.type === "admin_accessibility_result",
  );
  assert.equal(accessibility.trusted, false);
  assert.equal(accessibility.promptRequested, true);
  assert.deepEqual(accessibilityCalls, [{ prompt: true }]);

  await runHookBridge(socketPath, {
    ...permissionHook,
    hook_event_name: "PostToolUse",
    tool_response: "done",
  });
  const clearedState = await device.next(
    (message) =>
      message.type === "hub_state" && message.current === null,
  );
  assert.equal(clearedState.pendingCount, 0);
});

test("rejects stale generation and unavailable session actions", async (t) => {
  const runtimeDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "codex-hw-test-"),
  );
  const socketPath = path.join(runtimeDirectory, "hub.sock");
  const queue = new ApprovalQueue({ generationId: "current-generation" });
  const cliSessionRegistry = new CliSessionRegistry();
  const hub = new HubServer({
    queue,
    actionRouter: {
      async inspectCapabilities() {
        return {
          approveOnce: true,
          approveForSession: false,
        };
      },
      async execute() {
        throw new Error("should not execute");
      },
    },
    cliSessionRegistry,
    socketPath,
    logger: { error() {} },
  });
  await hub.start();
  t.after(async () => {
    await hub.stop();
    await fs.rm(runtimeDirectory, { recursive: true, force: true });
  });

  const device = await connectJsonPeer(socketPath);
  t.after(() => device.socket.destroy());
  writeJsonLine(device.socket, { type: "device_hello" });
  await device.next((message) => message.type === "hub_hello");
  await runHookBridge(socketPath, {
    hook_event_name: "PermissionRequest",
    session_id: "app-session",
    turn_id: "turn-1",
    tool_name: "Bash",
    tool_input: { command: "date" },
  });
  const state = await device.next(
    (message) =>
      message.type === "hub_state" &&
      message.current?.capabilities.known === true,
  );

  writeJsonLine(device.socket, {
    type: "device_action",
    request_id: "stale",
    generation_id: "old-generation",
    approval_id: state.current.id,
    action: "approve_once",
  });
  assert.equal(
    (
      await device.next(
        (message) =>
          message.type === "action_result" &&
          message.request_id === "stale",
      )
    ).reason,
    "stale_generation",
  );

  writeJsonLine(device.socket, {
    type: "device_action",
    request_id: "unsupported-session",
    generation_id: state.generationId,
    approval_id: state.current.id,
    action: "approve_for_session",
  });
  assert.equal(
    (
      await device.next(
        (message) =>
          message.type === "action_result" &&
          message.request_id === "unsupported-session",
      )
    ).reason,
    "session_approval_unavailable",
  );
});

async function connectJsonPeer(socketPath) {
  const socket = net.createConnection(socketPath);
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });

  const messages = [];
  const waiters = [];
  attachJsonLines(socket, {
    onMessage(message) {
      const waiterIndex = waiters.findIndex((waiter) =>
        waiter.predicate(message),
      );
      if (waiterIndex >= 0) {
        const [waiter] = waiters.splice(waiterIndex, 1);
        clearTimeout(waiter.timeout);
        waiter.resolve(message);
        return;
      }
      messages.push(message);
    },
    onProtocolError(error) {
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timeout);
        waiter.reject(error);
      }
    },
  });

  return {
    socket,
    next(predicate, timeoutMs = 3_000) {
      const messageIndex = messages.findIndex(predicate);
      if (messageIndex >= 0) {
        const [message] = messages.splice(messageIndex, 1);
        return Promise.resolve(message);
      }

      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          const waiterIndex = waiters.findIndex(
            (waiter) => waiter.resolve === resolve,
          );
          if (waiterIndex >= 0) {
            waiters.splice(waiterIndex, 1);
          }
          reject(new Error("Timed out waiting for JSONL message"));
        }, timeoutMs);
        waiters.push({ predicate, resolve, reject, timeout });
      });
    },
  };
}

async function runHookBridge(socketPath, hookInput) {
  const child = spawn(
    "/usr/bin/python3",
    [path.join(projectDirectory, "scripts", "hook_bridge.py")],
    {
      env: {
        ...process.env,
        CODEX_HW_SOCKET: socketPath,
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  child.stdin.end(JSON.stringify(hookInput));
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  assert.equal(exitCode, 0, Buffer.concat(stderr).toString("utf8"));
}
