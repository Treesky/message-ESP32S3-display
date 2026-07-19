import { execFile } from "node:child_process";
import fs from "node:fs";

const serialPort =
  process.argv[2] ??
  process.env.CODEX_HW_SERIAL_PORT ??
  "/dev/cu.usbmodem1101";
const baudRate = Number(process.env.CODEX_HW_BAUD_RATE ?? 115200);
const generationId = "hardware-smoke-test";
const timeoutMs = 600_000;

await configureSerialPort();
const fileDescriptor = await openSerialPort();
const reader = fs.createReadStream(null, {
  fd: fileDescriptor,
  autoClose: true,
});

let buffer = "";
let step = "waiting_for_device";
let closed = false;
let activeApproval = null;
let stateRetryTimer = null;

process.stdout.write(`Connected to ${serialPort} at ${baudRate} baud.\n`);
process.stdout.write("Waiting for device handshake...\n");

reader.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  while (true) {
    const newlineIndex = buffer.indexOf("\n");
    if (newlineIndex < 0) {
      break;
    }
    const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
    buffer = buffer.slice(newlineIndex + 1);
    handleLine(line);
  }
});
reader.once("error", fail);

const timeout = setTimeout(() => {
  fail(new Error("Timed out waiting for KEY input"));
}, timeoutMs);

process.once("SIGINT", () => finish(130));
process.once("SIGTERM", () => finish(143));

function handleLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }

  if (message.type === "device_message_ack") {
    process.stdout.write(
      `RX ack ${message.message_type}: ${message.message_bytes} bytes\n`,
    );
    return;
  }

  if (
    message.type === "device_hello" &&
    step === "waiting_for_device"
  ) {
    writeMessage({
      version: 1,
      type: "hub_hello",
      generation_id: generationId,
    });
    step = "preparing_short_press";
    setTimeout(() => {
      activeApproval = {
        id: "smoke-short",
        command: "echo short-press-test",
        description: "Short press KEY once",
      };
      step = "waiting_for_short_press";
      showApproval(activeApproval);
      startStateRetry();
      process.stdout.write(
        "\nStep 1/2: screen should show SHORT PRESS TEST.\n" +
          "Short press KEY once, then release it.\n",
      );
    }, 1_000);
    return;
  }

  if (message.type !== "device_action") {
    return;
  }

  if (
    step === "waiting_for_short_press" &&
    message.approval_id === "smoke-short" &&
    message.action === "approve_once"
  ) {
    stopStateRetry();
    acknowledge(message);
    process.stdout.write("PASS: short press returned approve_once.\n");
    step = "transitioning_to_long_press";
    setTimeout(() => {
      activeApproval = {
        id: "smoke-long",
        command: "echo long-press-test",
        description: "Hold KEY for 2 seconds",
      };
      step = "waiting_for_long_press";
      showApproval(activeApproval);
      startStateRetry();
      process.stdout.write(
        "\nStep 2/2: screen should show LONG PRESS TEST.\n" +
          "Hold KEY for at least 2 seconds, then release it.\n",
      );
    }, 500);
    return;
  }

  if (
    step === "waiting_for_long_press" &&
    message.approval_id === "smoke-long" &&
    message.action === "approve_for_session"
  ) {
    stopStateRetry();
    acknowledge(message);
    process.stdout.write(
      "PASS: long press returned approve_for_session.\n",
    );
    step = "completed";
    setTimeout(() => {
      writeMessage({
        version: 1,
        type: "hub_state",
        generationId,
        pendingCount: 0,
        current: null,
      });
      process.stdout.write("\nHardware smoke test completed.\n");
      setTimeout(() => finish(0), 500);
    }, 500);
    return;
  }

  process.stdout.write(
    `Ignored unexpected action during ${step}: ` +
      `${message.action ?? "unknown"}\n`,
  );
}

function showApproval({ id, command, description }) {
  writeMessage({
    version: 1,
    type: "hub_state",
    generationId,
    pendingCount: 1,
    current: {
      id,
      source: {
        kind: "cli",
      },
      status: "pending",
      tool: {
        name: "HardwareSmokeTest",
        command,
        description,
      },
      capabilities: {
        approveOnce: true,
        approveForSession: true,
        known: true,
      },
      lastActionError: null,
    },
  });
}

function startStateRetry() {
  stopStateRetry();
  stateRetryTimer = setInterval(() => {
    if (activeApproval) {
      showApproval(activeApproval);
    }
  }, 2_000);
}

function stopStateRetry() {
  if (stateRetryTimer) {
    clearInterval(stateRetryTimer);
    stateRetryTimer = null;
  }
}

function acknowledge(message) {
  writeMessage({
    version: 1,
    type: "action_result",
    request_id: message.request_id,
    approval_id: message.approval_id,
    action: message.action,
    accepted: true,
    reason: "hardware_smoke_test",
  });
}

function writeMessage(message) {
  const payload = `${JSON.stringify(message)}\n`;
  const bytesWritten = fs.writeSync(fileDescriptor, payload);
  process.stdout.write(
    `TX ${message.type}: ${bytesWritten}/${Buffer.byteLength(payload)} bytes\n`,
  );
}

function configureSerialPort() {
  return new Promise((resolve, reject) => {
    execFile(
      "/bin/stty",
      [
        "-f",
        serialPort,
        String(baudRate),
        "raw",
        "-echo",
        "-ixon",
        "-ixoff",
      ],
      (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      },
    );
  });
}

function openSerialPort() {
  return new Promise((resolve, reject) => {
    fs.open(serialPort, "r+", (error, descriptor) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(descriptor);
    });
  });
}

function fail(error) {
  if (closed) {
    return;
  }
  process.stderr.write(`Hardware smoke test failed: ${error.message}\n`);
  finish(1);
}

function finish(exitCode) {
  if (closed) {
    return;
  }
  closed = true;
  clearTimeout(timeout);
  stopStateRetry();
  reader.removeAllListeners();
  reader.destroy();
  process.exitCode = exitCode;
}
