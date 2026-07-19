import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { MacAppController } from "../src/mac-app-controller.js";

test("accepts numeric Objective-C boolean flags", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "codex-hw-mac-controller-"),
  );
  const binaryPath = path.join(directory, "fake-controller");
  await fs.writeFile(
    binaryPath,
    [
      "#!/bin/sh",
      "cat >/dev/null",
      `printf '%s\\n' '{"found":1,"accepted":1,"reason":"accepted","capabilities":{"approve_once":1,"approve_for_session":1}}'`,
    ].join("\n"),
    { mode: 0o755 },
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const controller = new MacAppController({ binaryPath });
  const approval = { tool: { command: "date" } };

  assert.deepEqual(await controller.inspectCapabilities(approval), {
    approveOnce: true,
    approveForSession: true,
  });
  assert.deepEqual(await controller.execute("approve_once", approval), {
    accepted: true,
    reason: "accepted",
  });
  assert.deepEqual(await controller.checkAccessibility(), {
    trusted: false,
    promptRequested: false,
  });
});

test("normalizes accessibility status flags", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "codex-hw-accessibility-controller-"),
  );
  const binaryPath = path.join(directory, "fake-controller");
  await fs.writeFile(
    binaryPath,
    [
      "#!/bin/sh",
      "cat >/dev/null",
      `printf '%s\\n' '{"trusted":1,"prompt_requested":1}'`,
    ].join("\n"),
    { mode: 0o755 },
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const controller = new MacAppController({ binaryPath });

  assert.deepEqual(await controller.checkAccessibility({ prompt: true }), {
    trusted: true,
    promptRequested: true,
  });
});
