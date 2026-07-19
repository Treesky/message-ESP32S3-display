import assert from "node:assert/strict";
import test from "node:test";

import { CliSessionRegistry } from "../src/cli-session-registry.js";

test("retains CLI capabilities until its socket disconnects", () => {
  const registry = new CliSessionRegistry();
  const socket = { destroyed: false };

  registry.register("cli-a", socket);
  registry.updateCapabilities("cli-a", {
    approveOnce: true,
    approveForSession: true,
  });

  assert.deepEqual(registry.getCapabilities("cli-a"), {
    approveOnce: true,
    approveForSession: true,
  });

  assert.deepEqual(registry.unregisterSocket(socket), ["cli-a"]);
  assert.equal(registry.getCapabilities("cli-a"), null);
});
