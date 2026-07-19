import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";

import {
  DEVICE_COMMAND_MAX_CHARS,
  DEVICE_DESCRIPTION_MAX_CHARS,
  DEVICE_TOOL_NAME_MAX_CHARS,
  PROTOCOL_VERSION,
} from "./constants.js";
import { attachJsonLines, writeJsonLine } from "./json-lines.js";

export class HubServer {
  constructor({
    queue,
    actionRouter,
    cliSessionRegistry,
    socketPath,
    logger = console,
  }) {
    this.queue = queue;
    this.actionRouter = actionRouter;
    this.cliSessionRegistry = cliSessionRegistry;
    this.socketPath = socketPath;
    this.logger = logger;
    this.server = null;
    this.sockets = new Set();
    this.deviceSockets = new Set();
    this.expiryTimer = null;
    this.capabilityInspections = new Set();

    this.queue.on("changed", (change) => {
      this.broadcastState(change.type);
      if (change.type === "enqueued" || change.type === "removed") {
        this.refreshCurrentCapabilities().catch((error) => {
          this.logger.error("Capability inspection failed:", error.message);
        });
      }
    });
  }

  async start() {
    await fs.mkdir(path.dirname(this.socketPath), { recursive: true });
    await fs.unlink(this.socketPath).catch((error) => {
      if (error.code !== "ENOENT") {
        throw error;
      }
    });

    this.server = net.createServer((socket) => this.attachSocket(socket));
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.socketPath, () => {
        this.server.off("error", reject);
        resolve();
      });
    });

    this.expiryTimer = setInterval(() => this.queue.expire(), 30_000);
    this.expiryTimer.unref();
    return this.socketPath;
  }

  async stop() {
    if (this.expiryTimer) {
      clearInterval(this.expiryTimer);
      this.expiryTimer = null;
    }

    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();
    this.deviceSockets.clear();

    if (this.server) {
      await new Promise((resolve) => this.server.close(resolve));
      this.server = null;
    }
    await fs.unlink(this.socketPath).catch(() => {});
  }

  attachSocket(socket) {
    this.sockets.add(socket);
    attachJsonLines(socket, {
      onMessage: (message) => {
        this.handleMessage(socket, message).catch((error) => {
          this.logger.error("Hub message failed:", error);
          writeJsonLine(socket, {
            version: PROTOCOL_VERSION,
            type: "error",
            reason: error.message,
          });
        });
      },
      onProtocolError: (error) => {
        this.logger.error("Hub protocol error:", error);
        writeJsonLine(socket, {
          version: PROTOCOL_VERSION,
          type: "error",
          reason: error.message,
        });
      },
    });

    socket.on("close", () => {
      this.sockets.delete(socket);
      this.deviceSockets.delete(socket);
      const cliInstanceIds = this.cliSessionRegistry.unregisterSocket(socket);
      for (const instanceId of cliInstanceIds) {
        this.queue.expireSourceInstance(
          "cli",
          instanceId,
          "source_disconnected",
        );
      }
    });
    socket.on("error", (error) => {
      this.logger.error("Hub socket error:", error.message);
    });
  }

  async handleMessage(socket, message) {
    switch (message.type) {
      case "hook_event":
        await this.handleHookEvent(message);
        break;
      case "device_hello":
        this.deviceSockets.add(socket);
        writeJsonLine(socket, {
          version: PROTOCOL_VERSION,
          type: "hub_hello",
          generation_id: this.queue.generationId,
        });
        this.sendState(socket, "device_connected");
        break;
      case "device_action":
        await this.handleDeviceAction(socket, message);
        break;
      case "device_message_ack":
        break;
      case "cli_session_hello":
        this.cliSessionRegistry.register(message.instance_id, socket);
        writeJsonLine(socket, {
          version: PROTOCOL_VERSION,
          type: "cli_session_ready",
          instance_id: message.instance_id,
        });
        break;
      case "cli_capabilities":
        this.handleCliCapabilities(message);
        break;
      case "cli_action_result":
        this.cliSessionRegistry.handleResult(message);
        break;
      case "admin_status":
        writeJsonLine(socket, {
          version: PROTOCOL_VERSION,
          type: "admin_status_result",
          ...this.queue.getSnapshot(),
          devices: this.deviceSockets.size,
        });
        break;
      case "admin_accessibility":
        writeJsonLine(socket, {
          version: PROTOCOL_VERSION,
          type: "admin_accessibility_result",
          ...(await this.actionRouter.checkAccessibility({
            prompt: message.prompt === true,
          })),
        });
        break;
      default:
        throw new Error(`Unsupported message type: ${message.type}`);
    }
  }

  async handleHookEvent(message) {
    this.queue.handleHookEvent(message);
  }

  handleCliCapabilities(message) {
    const capabilities = {
      approveOnce: message.approve_once === true,
      approveForSession: message.approve_for_session === true,
    };
    this.cliSessionRegistry.updateCapabilities(
      message.instance_id,
      capabilities,
    );

    const current = this.queue.getCurrent();
    if (
      !current ||
      current.source.kind !== "cli" ||
      current.source.instanceId !== message.instance_id
    ) {
      return;
    }

    this.queue.updateCapabilities(current.id, capabilities);
  }

  async refreshCurrentCapabilities() {
    const approval = this.queue.getCurrent();
    if (
      !approval ||
      approval.capabilities.known ||
      this.capabilityInspections.has(approval.id)
    ) {
      return;
    }

    this.capabilityInspections.add(approval.id);
    try {
      const attempts = approval.source.kind === "app" ? 3 : 1;
      for (let attempt = 0; attempt < attempts; attempt++) {
        const capabilities =
          await this.actionRouter.inspectCapabilities(approval);
        if (capabilities) {
          this.queue.updateCapabilities(approval.id, capabilities);
          return;
        }
        if (attempt + 1 < attempts) {
          await delay(350);
        }
      }
    } finally {
      this.capabilityInspections.delete(approval.id);
    }
  }

  async handleDeviceAction(socket, message) {
    const current = this.queue.getCurrent();
    const rejection = validateDeviceAction(message, current, this.queue);
    if (rejection) {
      writeJsonLine(socket, actionResultMessage(message, false, rejection));
      return;
    }

    const started = this.queue.beginAction(message.approval_id);
    if (!started.ok) {
      writeJsonLine(
        socket,
        actionResultMessage(message, false, started.reason),
      );
      return;
    }

    const result = await this.actionRouter.execute(message.action, current);
    if (result.accepted) {
      this.queue.markAwaitingCompletion(current.id);
    } else {
      this.queue.failAction(current.id, result.reason ?? "action_rejected");
    }

    writeJsonLine(
      socket,
      actionResultMessage(
        message,
        result.accepted,
        result.reason ?? (result.accepted ? "accepted" : "action_rejected"),
      ),
    );
  }

  broadcastState(reason) {
    for (const socket of this.deviceSockets) {
      this.sendState(socket, reason);
    }
  }

  sendState(socket, reason) {
    const snapshot = this.queue.getSnapshot();
    writeJsonLine(socket, {
      version: PROTOCOL_VERSION,
      type: "hub_state",
      reason,
      ...deviceSnapshot(snapshot),
    });
  }
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function deviceSnapshot(snapshot) {
  if (!snapshot.current) {
    return snapshot;
  }

  const approval = snapshot.current;
  return {
    generationId: snapshot.generationId,
    pendingCount: snapshot.pendingCount,
    current: {
      id: approval.id,
      source: {
        kind: approval.source.kind,
      },
      createdAt: approval.createdAt,
      expiresAt: approval.expiresAt,
      status: approval.status,
      tool: {
        name: truncateText(approval.tool.name, DEVICE_TOOL_NAME_MAX_CHARS),
        command: truncateText(
          approval.tool.command,
          DEVICE_COMMAND_MAX_CHARS,
        ),
        description: truncateText(
          approval.tool.description,
          DEVICE_DESCRIPTION_MAX_CHARS,
        ),
      },
      capabilities: approval.capabilities,
      lastActionError: approval.lastActionError,
    },
  };
}

function truncateText(value, maxCharacters) {
  if (typeof value !== "string") {
    return value ?? null;
  }
  const characters = Array.from(value);
  if (characters.length <= maxCharacters) {
    return value;
  }
  return `${characters.slice(0, maxCharacters - 1).join("")}…`;
}

function validateDeviceAction(message, current, queue) {
  if (!current) {
    return "no_current_approval";
  }
  if (message.generation_id !== queue.generationId) {
    return "stale_generation";
  }
  if (message.approval_id !== current.id) {
    return "approval_not_current";
  }
  if (!["approve_once", "approve_for_session"].includes(message.action)) {
    return "unsupported_action";
  }
  if (
    message.action === "approve_for_session" &&
    current.capabilities.approveForSession !== true
  ) {
    return "session_approval_unavailable";
  }
  return null;
}

function actionResultMessage(message, accepted, reason) {
  return {
    version: PROTOCOL_VERSION,
    type: "action_result",
    request_id: message.request_id ?? null,
    approval_id: message.approval_id ?? null,
    action: message.action ?? null,
    accepted,
    reason,
  };
}
