import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ACTION_TIMEOUT_MS } from "./constants.js";

const projectDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export class MacAppController {
  constructor({
    binaryPath = path.join(
      projectDirectory,
      "native",
      "bin",
      "codex-ax-controller",
    ),
    timeoutMs = ACTION_TIMEOUT_MS,
  } = {}) {
    this.binaryPath = binaryPath;
    this.timeoutMs = timeoutMs;
  }

  async inspectCapabilities(approval) {
    const result = await this.run("inspect", approval);
    if (!result.found) {
      return null;
    }
    return {
      approveOnce: isAcceptedFlag(result.capabilities?.approve_once),
      approveForSession: isAcceptedFlag(
        result.capabilities?.approve_for_session,
      ),
    };
  }

  async execute(action, approval) {
    if (!["approve_once", "approve_for_session"].includes(action)) {
      return { accepted: false, reason: "unsupported_action" };
    }

    const result = await this.run("act", {
      ...approval,
      requestedAction: action,
    });
    return {
      accepted: isAcceptedFlag(result.accepted),
      reason: result.reason ?? null,
    };
  }

  async checkAccessibility({ prompt = false } = {}) {
    const result = await this.run(
      prompt ? "request-accessibility" : "check-accessibility",
      {},
    );
    return {
      trusted: isAcceptedFlag(result.trusted),
      promptRequested: isAcceptedFlag(result.prompt_requested),
    };
  }

  run(command, payload) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.binaryPath, [command], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      let settled = false;

      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        finish(reject, new Error(`AX controller timed out during ${command}`));
      }, this.timeoutMs);

      const finish = (callback, value) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        callback(value);
      };

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("error", (error) => finish(reject, error));
      child.on("exit", (code) => {
        if (code !== 0) {
          finish(
            reject,
            new Error(
              `AX controller exited with ${code}: ${stderr.trim() || stdout.trim()}`,
            ),
          );
          return;
        }

        try {
          finish(resolve, JSON.parse(stdout));
        } catch (error) {
          finish(
            reject,
            new Error(`AX controller returned invalid JSON: ${stdout}`, {
              cause: error,
            }),
          );
        }
      });

      child.stdin.end(JSON.stringify(payload));
    });
  }
}

function isAcceptedFlag(value) {
  return value === true || value === 1;
}
