import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runCliWrapper } from "../src/cli-wrapper.js";

test("CLI wrapper returns when the terminal child exits", async () => {
  const exitCode = await runCliWrapper([], {
    socketPath: path.join(
      os.tmpdir(),
      `codex-hw-missing-${process.pid}.sock`,
    ),
    codexBinary: "/usr/bin/true",
  });

  assert.equal(exitCode, 0);
});
