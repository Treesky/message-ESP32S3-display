import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const codexHome = process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
const hooksPath = path.join(codexHome, "hooks.json");
const bridgePath = path.join(projectDirectory, "scripts", "hook_bridge.py");
const bridgeCommand = `/usr/bin/python3 "${bridgePath}"`;
const globalBinDirectory = path.join(os.homedir(), ".local", "bin");
const globalCliPath = path.join(globalBinDirectory, "codex-hw");
const projectCliPath = path.join(projectDirectory, "bin", "codex-hw");
const globalCliContents = `#!/bin/bash

exec ${quoteShellArgument(projectCliPath)} "$@"
`;

const action = process.argv[2] ?? "install";

if (action === "install") {
  await install();
} else if (action === "uninstall") {
  await uninstall();
} else {
  throw new Error("Usage: node scripts/manage-user-hook.js install|uninstall");
}

async function install() {
  await fs.mkdir(codexHome, { recursive: true, mode: 0o700 });
  const existing = await readHooks();
  const updated = removeManagedHandlers(existing);
  updated.description ??=
    "User-level Codex lifecycle hooks, including codex-hw forwarding.";
  updated.hooks ??= {};

  for (const [eventName, matcherGroup] of Object.entries(
    managedHookGroups(),
  )) {
    updated.hooks[eventName] ??= [];
    updated.hooks[eventName].push(matcherGroup);
  }

  await writeHooksIfChanged(existing, updated);
  await installGlobalCliLink();
  process.stdout.write(`Installed user-level Codex hooks: ${hooksPath}\n`);
  process.stdout.write(`Installed global CLI entry: ${globalCliPath}\n`);
  process.stdout.write(
    "Open /hooks in a new Codex task and trust the new user-level hook definitions once.\n",
  );
}

async function uninstall() {
  const existing = await readHooks();
  const updated = removeManagedHandlers(existing);
  await writeHooksIfChanged(existing, updated);
  await removeGlobalCliLink();
  process.stdout.write(`Removed codex-hw handlers from: ${hooksPath}\n`);
}

function managedHookGroups() {
  return {
    PermissionRequest: {
      matcher: "*",
      hooks: [
        {
          type: "command",
          command: bridgeCommand,
          timeout: 2,
          statusMessage: "Forwarding approval to codex-hw",
        },
      ],
    },
    PostToolUse: {
      matcher: "*",
      hooks: [
        {
          type: "command",
          command: bridgeCommand,
          timeout: 2,
        },
      ],
    },
    Stop: {
      hooks: [
        {
          type: "command",
          command: bridgeCommand,
          timeout: 2,
        },
      ],
    },
  };
}

async function readHooks() {
  try {
    const parsed = JSON.parse(await fs.readFile(hooksPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${hooksPath} must contain a JSON object`);
    }
    return parsed;
  } catch (error) {
    if (error.code === "ENOENT") {
      return { hooks: {} };
    }
    throw error;
  }
}

function removeManagedHandlers(configuration) {
  const updated = structuredClone(configuration);
  updated.hooks ??= {};

  for (const [eventName, matcherGroups] of Object.entries(updated.hooks)) {
    if (!Array.isArray(matcherGroups)) {
      continue;
    }
    updated.hooks[eventName] = matcherGroups
      .map((group) => {
        if (!group || !Array.isArray(group.hooks)) {
          return group;
        }
        return {
          ...group,
          hooks: group.hooks.filter(
            (handler) => handler?.command !== bridgeCommand,
          ),
        };
      })
      .filter((group) => !Array.isArray(group?.hooks) || group.hooks.length > 0);

    if (updated.hooks[eventName].length === 0) {
      delete updated.hooks[eventName];
    }
  }
  return updated;
}

async function writeHooksIfChanged(existing, updated) {
  const existingText = `${JSON.stringify(existing, null, 2)}\n`;
  const updatedText = `${JSON.stringify(updated, null, 2)}\n`;
  if (existingText === updatedText) {
    return;
  }

  try {
    await fs.access(hooksPath);
    const backupPath = `${hooksPath}.backup-${timestamp()}`;
    await fs.copyFile(hooksPath, backupPath);
    process.stdout.write(`Backed up existing hooks to: ${backupPath}\n`);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  const temporaryPath = `${hooksPath}.tmp-${process.pid}`;
  await fs.writeFile(temporaryPath, updatedText, { mode: 0o600 });
  await fs.rename(temporaryPath, hooksPath);
  await fs.chmod(hooksPath, 0o600);
}

async function installGlobalCliLink() {
  await fs.mkdir(globalBinDirectory, { recursive: true, mode: 0o755 });
  try {
    const stats = await fs.lstat(globalCliPath);
    if (stats.isSymbolicLink()) {
      const currentTarget = await fs.readlink(globalCliPath);
      if (path.resolve(globalBinDirectory, currentTarget) !== projectCliPath) {
        throw new Error(
          `${globalCliPath} already links to a different program`,
        );
      }
      await fs.unlink(globalCliPath);
    } else {
      const existingContents = await fs.readFile(globalCliPath, "utf8");
      if (existingContents !== globalCliContents) {
        throw new Error(
          `${globalCliPath} already exists and is not managed by codex-hw`,
        );
      }
      await fs.chmod(globalCliPath, 0o755);
      return;
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  const temporaryPath = `${globalCliPath}.tmp-${process.pid}`;
  await fs.writeFile(temporaryPath, globalCliContents, { mode: 0o755 });
  await fs.rename(temporaryPath, globalCliPath);
  await fs.chmod(globalCliPath, 0o755);
}

async function removeGlobalCliLink() {
  try {
    const stats = await fs.lstat(globalCliPath);
    if (stats.isSymbolicLink()) {
      if (
        path.resolve(globalBinDirectory, await fs.readlink(globalCliPath)) ===
        projectCliPath
      ) {
        await fs.unlink(globalCliPath);
      }
      return;
    }
    if ((await fs.readFile(globalCliPath, "utf8")) === globalCliContents) {
      await fs.unlink(globalCliPath);
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
}

function timestamp() {
  return new Date().toISOString().replaceAll(":", "-");
}

function quoteShellArgument(value) {
  return `'${value.replaceAll("'", `'\"'\"'`)}'`;
}
