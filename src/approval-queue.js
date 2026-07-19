import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";

import { APPROVAL_TTL_MS } from "./constants.js";
import { stableStringify } from "./stable-json.js";

const ACTIVE_STATUSES = new Set([
  "pending",
  "action_in_progress",
  "awaiting_completion",
]);

export class ApprovalQueue extends EventEmitter {
  constructor({
    generationId = randomUUID(),
    ttlMs = APPROVAL_TTL_MS,
    now = () => Date.now(),
  } = {}) {
    super();
    this.generationId = generationId;
    this.ttlMs = ttlMs;
    this.now = now;
    this.approvals = [];
  }

  handleHookEvent(envelope) {
    this.expire();
    validateHookEnvelope(envelope);

    const { hook } = envelope;
    switch (hook.hook_event_name) {
      case "PermissionRequest":
        return this.enqueuePermission(envelope);
      case "PostToolUse":
        return this.resolveFromPostToolUse(envelope);
      case "Stop":
        return this.expireSession(envelope, "source_stopped");
      default:
        return { changed: false, reason: "ignored_event" };
    }
  }

  enqueuePermission(envelope) {
    const duplicateKey = permissionMatchKey(envelope);
    const duplicate = this.approvals.find(
      (approval) =>
        ACTIVE_STATUSES.has(approval.status) &&
        approval.permissionMatchKey === duplicateKey,
    );
    if (duplicate) {
      return { changed: false, reason: "duplicate", approval: duplicate };
    }

    const createdAt = this.now();
    const approval = {
      id: randomUUID(),
      generationId: this.generationId,
      source: {
        kind: envelope.source.kind,
        instanceId: envelope.source.instance_id,
        sessionId: envelope.hook.session_id,
      },
      turnId: envelope.hook.turn_id ?? null,
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      status: "pending",
      tool: {
        name: envelope.hook.tool_name ?? "unknown",
        input: envelope.hook.tool_input ?? {},
        command: envelope.hook.tool_input?.command ?? null,
        description: envelope.hook.tool_input?.description ?? null,
      },
      capabilities: {
        approveOnce: true,
        approveForSession: false,
        known: false,
      },
      permissionMatchKey: duplicateKey,
    };

    this.approvals.push(approval);
    this.emitChanged("enqueued", approval);
    return { changed: true, approval };
  }

  resolveFromPostToolUse(envelope) {
    const approval = this.findMatchingApproval(envelope);
    if (!approval) {
      return { changed: false, reason: "no_matching_approval" };
    }

    this.removeApproval(approval, "completed");
    return { changed: true, approval };
  }

  expireSession(envelope, reason = "source_stopped") {
    const matching = this.approvals.filter(
      (approval) =>
        ACTIVE_STATUSES.has(approval.status) &&
        approval.source.kind === envelope.source.kind &&
        approval.source.instanceId === envelope.source.instance_id &&
        approval.source.sessionId === envelope.hook.session_id,
    );

    for (const approval of matching) {
      this.removeApproval(approval, reason);
    }

    return { changed: matching.length > 0, approvals: matching };
  }

  expireSourceInstance(
    sourceKind,
    sourceInstanceId,
    reason = "source_disconnected",
  ) {
    const matching = this.approvals.filter(
      (approval) =>
        ACTIVE_STATUSES.has(approval.status) &&
        approval.source.kind === sourceKind &&
        approval.source.instanceId === sourceInstanceId,
    );

    for (const approval of matching) {
      this.removeApproval(approval, reason);
    }

    return { changed: matching.length > 0, approvals: matching };
  }

  expire() {
    const currentTime = this.now();
    const expired = this.approvals.filter(
      (approval) =>
        ACTIVE_STATUSES.has(approval.status) &&
        approval.expiresAt <= currentTime,
    );

    for (const approval of expired) {
      this.removeApproval(approval, "expired");
    }
    return expired;
  }

  getCurrent() {
    return (
      this.approvals.find((approval) => ACTIVE_STATUSES.has(approval.status)) ??
      null
    );
  }

  getPendingCount() {
    return this.approvals.filter((approval) =>
      ACTIVE_STATUSES.has(approval.status),
    ).length;
  }

  getSnapshot() {
    return {
      generationId: this.generationId,
      pendingCount: this.getPendingCount(),
      current: serializeApproval(this.getCurrent()),
    };
  }

  updateCapabilities(approvalId, capabilities) {
    const approval = this.getById(approvalId);
    if (!approval || !ACTIVE_STATUSES.has(approval.status)) {
      return false;
    }

    approval.capabilities = {
      ...approval.capabilities,
      ...capabilities,
      known: true,
    };
    this.emitChanged("capabilities_updated", approval);
    return true;
  }

  beginAction(approvalId) {
    const approval = this.getById(approvalId);
    if (!approval || approval !== this.getCurrent()) {
      return { ok: false, reason: "not_current" };
    }
    if (approval.status !== "pending") {
      return { ok: false, reason: "not_pending" };
    }

    approval.status = "action_in_progress";
    this.emitChanged("action_started", approval);
    return { ok: true, approval };
  }

  markAwaitingCompletion(approvalId) {
    const approval = this.getById(approvalId);
    if (!approval || approval.status !== "action_in_progress") {
      return false;
    }

    approval.status = "awaiting_completion";
    this.emitChanged("action_accepted", approval);
    return true;
  }

  failAction(approvalId, reason) {
    const approval = this.getById(approvalId);
    if (!approval || approval.status !== "action_in_progress") {
      return false;
    }

    approval.status = "pending";
    approval.lastActionError = reason;
    this.emitChanged("action_failed", approval);
    return true;
  }

  getById(approvalId) {
    return this.approvals.find((approval) => approval.id === approvalId) ?? null;
  }

  findMatchingApproval(envelope) {
    const exactKey = permissionMatchKey(envelope);
    return (
      this.approvals.find(
        (approval) =>
          ACTIVE_STATUSES.has(approval.status) &&
          approval.permissionMatchKey === exactKey,
      ) ??
      this.approvals.find(
        (approval) =>
          ACTIVE_STATUSES.has(approval.status) &&
          approval.source.kind === envelope.source.kind &&
          approval.source.instanceId === envelope.source.instance_id &&
          approval.source.sessionId === envelope.hook.session_id &&
          approval.turnId === (envelope.hook.turn_id ?? null) &&
          approval.tool.name === (envelope.hook.tool_name ?? "unknown"),
      ) ??
      null
    );
  }

  removeApproval(approval, reason) {
    approval.status = reason;
    this.approvals = this.approvals.filter((item) => item !== approval);
    this.emitChanged("removed", approval, reason);
  }

  emitChanged(type, approval, reason = null) {
    this.emit("changed", {
      type,
      reason,
      approval: serializeApproval(approval),
      snapshot: this.getSnapshot(),
    });
  }
}

export function serializeApproval(approval) {
  if (!approval) {
    return null;
  }

  return {
    id: approval.id,
    generationId: approval.generationId,
    source: approval.source,
    turnId: approval.turnId,
    createdAt: approval.createdAt,
    expiresAt: approval.expiresAt,
    status: approval.status,
    tool: approval.tool,
    capabilities: approval.capabilities,
    lastActionError: approval.lastActionError ?? null,
  };
}

function permissionMatchKey(envelope) {
  return stableStringify({
    sourceKind: envelope.source.kind,
    sourceInstanceId: envelope.source.instance_id,
    sessionId: envelope.hook.session_id,
    turnId: envelope.hook.turn_id ?? null,
    toolName: envelope.hook.tool_name ?? "unknown",
    toolInput: envelope.hook.tool_input ?? {},
  });
}

function validateHookEnvelope(envelope) {
  if (!envelope || envelope.type !== "hook_event") {
    throw new Error("Expected a hook_event envelope");
  }
  if (!["cli", "app"].includes(envelope.source?.kind)) {
    throw new Error("Hook source kind must be cli or app");
  }
  if (typeof envelope.source?.instance_id !== "string") {
    throw new Error("Hook source instance_id is required");
  }
  if (typeof envelope.hook?.hook_event_name !== "string") {
    throw new Error("Hook event name is required");
  }
  if (typeof envelope.hook?.session_id !== "string") {
    throw new Error("Hook session_id is required");
  }
}
