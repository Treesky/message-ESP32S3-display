import assert from "node:assert/strict";
import test from "node:test";

import { ApprovalQueue } from "../src/approval-queue.js";

test("queues approvals in FIFO order and deduplicates hook retries", () => {
  let currentTime = 1_000;
  const queue = new ApprovalQueue({
    generationId: "generation-1",
    now: () => currentTime,
  });
  const first = permissionEnvelope({
    sessionId: "session-a",
    turnId: "turn-1",
    command: "first",
  });
  const second = permissionEnvelope({
    sessionId: "session-b",
    turnId: "turn-2",
    command: "second",
  });

  const firstResult = queue.handleHookEvent(first);
  currentTime += 10;
  queue.handleHookEvent(second);
  const duplicateResult = queue.handleHookEvent(first);

  assert.equal(queue.getPendingCount(), 2);
  assert.equal(queue.getCurrent().tool.command, "first");
  assert.equal(duplicateResult.changed, false);
  assert.equal(duplicateResult.approval.id, firstResult.approval.id);

  queue.handleHookEvent(postToolUseEnvelope(first));
  assert.equal(queue.getCurrent().tool.command, "second");
});

test("expires all approvals from a stopped source session", () => {
  const queue = new ApprovalQueue({ generationId: "generation-1" });
  const first = permissionEnvelope({
    sourceInstanceId: "app-a",
    sessionId: "session-a",
    turnId: "turn-1",
    command: "first",
  });
  const second = permissionEnvelope({
    sourceInstanceId: "app-b",
    sessionId: "session-b",
    turnId: "turn-2",
    command: "second",
  });
  queue.handleHookEvent(first);
  queue.handleHookEvent(second);

  queue.handleHookEvent({
    type: "hook_event",
    source: first.source,
    hook: {
      hook_event_name: "Stop",
      session_id: "session-a",
    },
  });

  assert.equal(queue.getPendingCount(), 1);
  assert.equal(queue.getCurrent().tool.command, "second");
});

test("expires approvals after the configured TTL", () => {
  let currentTime = 5_000;
  const queue = new ApprovalQueue({
    generationId: "generation-1",
    ttlMs: 100,
    now: () => currentTime,
  });
  queue.handleHookEvent(permissionEnvelope({ command: "expires" }));

  currentTime += 99;
  assert.equal(queue.expire().length, 0);
  assert.equal(queue.getPendingCount(), 1);

  currentTime += 1;
  assert.equal(queue.expire().length, 1);
  assert.equal(queue.getPendingCount(), 0);
});

test("expires every approval when a CLI instance disconnects", () => {
  const queue = new ApprovalQueue({ generationId: "generation-1" });
  queue.handleHookEvent(
    permissionEnvelope({
      sourceKind: "cli",
      sourceInstanceId: "cli-a",
      sessionId: "session-a",
      command: "first",
    }),
  );
  queue.handleHookEvent(
    permissionEnvelope({
      sourceKind: "cli",
      sourceInstanceId: "cli-a",
      sessionId: "session-b",
      command: "second",
    }),
  );

  const result = queue.expireSourceInstance("cli", "cli-a");

  assert.equal(result.approvals.length, 2);
  assert.equal(queue.getPendingCount(), 0);
});

test("only starts an action for the current pending approval", () => {
  const queue = new ApprovalQueue({ generationId: "generation-1" });
  const first = queue.handleHookEvent(
    permissionEnvelope({ command: "first" }),
  ).approval;
  const second = queue.handleHookEvent(
    permissionEnvelope({
      sessionId: "session-b",
      turnId: "turn-b",
      command: "second",
    }),
  ).approval;

  assert.deepEqual(queue.beginAction(second.id), {
    ok: false,
    reason: "not_current",
  });
  assert.equal(queue.beginAction(first.id).ok, true);
  assert.equal(queue.getCurrent().status, "action_in_progress");
  assert.equal(queue.markAwaitingCompletion(first.id), true);
  assert.equal(queue.getCurrent().status, "awaiting_completion");
});

function permissionEnvelope({
  sourceKind = "app",
  sourceInstanceId = "app-session",
  sessionId = "session-a",
  turnId = "turn-a",
  command = "ps",
} = {}) {
  return {
    version: 1,
    type: "hook_event",
    source: {
      kind: sourceKind,
      instance_id: sourceInstanceId,
    },
    hook: {
      hook_event_name: "PermissionRequest",
      session_id: sessionId,
      turn_id: turnId,
      tool_name: "Bash",
      tool_input: {
        command,
        description: `Approve ${command}`,
      },
    },
  };
}

function postToolUseEnvelope(permission) {
  return {
    ...permission,
    hook: {
      ...permission.hook,
      hook_event_name: "PostToolUse",
      tool_response: "done",
    },
  };
}
