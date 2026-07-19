import net from "node:net";

import { ActionRouter } from "./action-router.js";
import { ApprovalQueue } from "./approval-queue.js";
import { runCliWrapper } from "./cli-wrapper.js";
import { CliSessionRegistry } from "./cli-session-registry.js";
import { defaultSocketPath, PROTOCOL_VERSION } from "./constants.js";
import { HubServer } from "./hub-server.js";
import { attachJsonLines, writeJsonLine } from "./json-lines.js";
import { MacAppController } from "./mac-app-controller.js";
import { runMockDevice } from "./mock-device.js";
import { runSerialBridge } from "./serial-bridge.js";
import { resolveSerialPort } from "./serial-port.js";

const [command = "help", ...argumentsList] = process.argv.slice(2);

switch (command) {
  case "hub":
    await runHub();
    break;
  case "mock-device":
    await runMockDevice();
    break;
  case "status":
    await printStatus();
    break;
  case "accessibility":
    await printAccessibilityStatus(argumentsList.includes("--prompt"));
    break;
  case "serial":
    await runSerialBridge(
      await resolveSerialPort(
        argumentsList[0] ?? process.env.CODEX_HW_SERIAL_PORT ?? "auto",
      ),
    );
    break;
  case "service":
    await runService(
      argumentsList[0] ?? process.env.CODEX_HW_SERIAL_PORT ?? "auto",
    );
    break;
  case "cli":
    process.exitCode = await runCliWrapper(argumentsList);
    break;
  default:
    printHelp();
    process.exitCode = command === "help" ? 0 : 1;
}

async function runHub() {
  const { hub, socketPath } = await createStartedHub();
  process.stdout.write(`codex-hw hub listening on ${socketPath}\n`);

  installSignalHandlers(hub);
}

async function runService(serialPortRequest) {
  const { hub, socketPath } = await createStartedHub();
  process.stdout.write(`codex-hw hub listening on ${socketPath}\n`);

  installSignalHandlers(hub);
  while (true) {
    try {
      const serialPort = await resolveSerialPort(serialPortRequest);
      process.stdout.write(`codex-hw serial bridge using ${serialPort}\n`);
      await runSerialBridge(serialPort, { socketPath });
      process.stderr.write(
        `codex-hw serial bridge disconnected from ${serialPort}; retrying\n`,
      );
    } catch (error) {
      process.stderr.write(
        `codex-hw serial bridge unavailable: ${error.message}; retrying\n`,
      );
    }
    await delay(Number(process.env.CODEX_HW_RECONNECT_DELAY_MS ?? 5_000));
  }
}

async function createStartedHub() {
  const socketPath = process.env.CODEX_HW_SOCKET ?? defaultSocketPath();
  const queue = new ApprovalQueue();
  const cliSessionRegistry = new CliSessionRegistry();
  const actionRouter = new ActionRouter({
    macAppController: new MacAppController(),
    cliSessionRegistry,
  });
  const hub = new HubServer({
    queue,
    actionRouter,
    cliSessionRegistry,
    socketPath,
  });

  await hub.start();
  return { hub, socketPath };
}

function installSignalHandlers(hub) {
  const stop = async () => {
    await hub.stop();
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function printStatus() {
  const result = await requestHubResponse({
    request: {
      version: PROTOCOL_VERSION,
      type: "admin_status",
    },
    responseType: "admin_status_result",
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

async function printAccessibilityStatus(prompt) {
  const result = await requestHubResponse({
    request: {
      version: PROTOCOL_VERSION,
      type: "admin_accessibility",
      prompt,
    },
    responseType: "admin_accessibility_result",
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.trusted) {
    process.stderr.write(
      prompt
        ? "Accessibility is not enabled yet. Approve codex-ax-controller in System Settings, then run npm run check:accessibility.\n"
        : "Accessibility is not enabled for codex-ax-controller. Run npm run setup:accessibility.\n",
    );
  }
}

async function requestHubResponse({ request, responseType }) {
  const socketPath = process.env.CODEX_HW_SOCKET ?? defaultSocketPath();
  const socket = net.createConnection(socketPath);
  return new Promise((resolve, reject) => {
    socket.once("error", reject);
    attachJsonLines(socket, {
      onMessage: (message) => {
        if (message.type === responseType) {
          resolve(message);
          socket.end();
        }
      },
      onProtocolError: reject,
    });
    socket.once("connect", () => {
      writeJsonLine(socket, request);
    });
  });
}

function printHelp() {
  process.stdout.write(`Usage:
  node src/main.js hub
  node src/main.js status
  node src/main.js accessibility [--prompt]
  node src/main.js mock-device
  node src/main.js serial [auto|/dev/cu.usbmodem...]
  node src/main.js service [auto|/dev/cu.usbmodem...]
  node src/main.js cli [codex arguments...]
`);
}
