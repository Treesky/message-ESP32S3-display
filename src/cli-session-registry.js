import { randomUUID } from "node:crypto";

import { ACTION_TIMEOUT_MS, PROTOCOL_VERSION } from "./constants.js";
import { writeJsonLine } from "./json-lines.js";

export class CliSessionRegistry {
  constructor({ actionTimeoutMs = ACTION_TIMEOUT_MS } = {}) {
    this.actionTimeoutMs = actionTimeoutMs;
    this.sessions = new Map();
    this.capabilities = new Map();
    this.pendingActions = new Map();
  }

  register(instanceId, socket) {
    this.sessions.set(instanceId, socket);
  }

  unregisterSocket(socket) {
    const instanceIds = [];
    for (const [instanceId, registeredSocket] of this.sessions) {
      if (registeredSocket === socket) {
        this.sessions.delete(instanceId);
        this.capabilities.delete(instanceId);
        instanceIds.push(instanceId);
      }
    }

    for (const [requestId, pending] of this.pendingActions) {
      if (pending.socket === socket) {
        clearTimeout(pending.timeout);
        pending.resolve({
          accepted: false,
          reason: "cli_session_disconnected",
        });
        this.pendingActions.delete(requestId);
      }
    }
    return instanceIds;
  }

  updateCapabilities(instanceId, capabilities) {
    this.capabilities.set(instanceId, {
      approveOnce: capabilities.approveOnce === true,
      approveForSession: capabilities.approveForSession === true,
    });
  }

  getCapabilities(instanceId) {
    return this.capabilities.get(instanceId) ?? null;
  }

  execute(instanceId, action, approval) {
    const socket = this.sessions.get(instanceId);
    if (!socket || socket.destroyed) {
      return Promise.resolve({
        accepted: false,
        reason: "cli_session_not_connected",
      });
    }

    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingActions.delete(requestId);
        resolve({ accepted: false, reason: "cli_action_timeout" });
      }, this.actionTimeoutMs);

      this.pendingActions.set(requestId, {
        resolve,
        timeout,
        socket,
      });
      writeJsonLine(socket, {
        version: PROTOCOL_VERSION,
        type: "cli_action",
        request_id: requestId,
        approval_id: approval.id,
        action,
      });
    });
  }

  handleResult(message) {
    const pending = this.pendingActions.get(message.request_id);
    if (!pending) {
      return false;
    }

    clearTimeout(pending.timeout);
    this.pendingActions.delete(message.request_id);
    pending.resolve({
      accepted: message.accepted === true,
      reason: message.reason ?? null,
    });
    return true;
  }
}
