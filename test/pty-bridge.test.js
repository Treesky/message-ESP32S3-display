import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const projectDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

test("PTY bridge provides a terminal and forwards input", async () => {
  const child = spawn(
    "/usr/bin/python3",
    [
      path.join(projectDirectory, "scripts", "pty_bridge.py"),
      "/bin/sh",
      "-c",
      'stty size; IFS= read -r line; printf "RECEIVED:%s\\n" "$line"',
    ],
    {
      env: {
        ...process.env,
        CODEX_HW_ROWS: "41",
        CODEX_HW_COLUMNS: "123",
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const stdout = [];
  const stderr = [];
  child.stdout.on("data", (chunk) => stdout.push(chunk));
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  child.stdin.end("approve-once\n");

  const exitCode = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("PTY bridge test timed out"));
    }, 3_000);
    child.once("error", reject);
    child.once("exit", (code) => {
      clearTimeout(timeout);
      resolve(code);
    });
  });

  const output = Buffer.concat(stdout).toString("utf8");
  assert.equal(exitCode, 0, Buffer.concat(stderr).toString("utf8"));
  assert.match(output, /41 123/);
  assert.match(output, /RECEIVED:approve-once/);
});
