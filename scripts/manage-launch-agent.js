import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const projectDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const label = "com.codex-hw.message-hub";
const userId = typeof process.getuid === "function" ? process.getuid() : null;
const launchAgentsDirectory = path.join(
  os.homedir(),
  "Library",
  "LaunchAgents",
);
const logsDirectory = path.join(os.homedir(), "Library", "Logs", "codex-hw");
const plistPath = path.join(launchAgentsDirectory, `${label}.plist`);
const serviceTarget = `gui/${userId}/${label}`;
const action = process.argv[2] ?? "install";

if (userId === null) {
  throw new Error("Unable to determine the current macOS user ID");
}

if (action === "install") {
  await install();
} else if (action === "uninstall") {
  await uninstall();
} else {
  throw new Error(
    "Usage: node scripts/manage-launch-agent.js install|uninstall",
  );
}

async function install() {
  await fs.mkdir(launchAgentsDirectory, { recursive: true, mode: 0o755 });
  await fs.mkdir(logsDirectory, { recursive: true, mode: 0o755 });
  await writePlist();
  await launchctl(["bootout", `gui/${userId}`, plistPath], {
    allowFailure: true,
  });
  await launchctl(["bootstrap", `gui/${userId}`, plistPath]);
  await launchctl(["enable", serviceTarget]);
  await launchctl(["kickstart", "-k", serviceTarget]);
  process.stdout.write(`Installed and started LaunchAgent: ${plistPath}\n`);
  process.stdout.write(`Service target: ${serviceTarget}\n`);
}

async function uninstall() {
  await launchctl(["bootout", `gui/${userId}`, plistPath], {
    allowFailure: true,
  });
  await fs.unlink(plistPath).catch((error) => {
    if (error.code !== "ENOENT") {
      throw error;
    }
  });
  process.stdout.write(`Removed LaunchAgent: ${plistPath}\n`);
}

async function writePlist() {
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(process.execPath)}</string>
    <string>${escapeXml(path.join(projectDirectory, "src", "main.js"))}</string>
    <string>service</string>
    <string>auto</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(projectDirectory)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${escapeXml(os.homedir())}</string>
    <key>PATH</key>
    <string>${escapeXml(`${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${escapeXml(path.join(logsDirectory, "service.log"))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(path.join(logsDirectory, "service.error.log"))}</string>
</dict>
</plist>
`;
  const temporaryPath = `${plistPath}.tmp-${process.pid}`;
  await fs.writeFile(temporaryPath, plist, { mode: 0o644 });
  await fs.rename(temporaryPath, plistPath);
}

async function launchctl(argumentsList, { allowFailure = false } = {}) {
  try {
    await execFileAsync("/bin/launchctl", argumentsList);
  } catch (error) {
    if (allowFailure) {
      return;
    }
    throw new Error(
      `launchctl ${argumentsList.join(" ")} failed: ${
        error.stderr?.trim() || error.message
      }`,
      { cause: error },
    );
  }
}

function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
