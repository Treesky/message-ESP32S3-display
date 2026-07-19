import fs from "node:fs/promises";
import path from "node:path";

const AUTO_SERIAL_PORT = "auto";
const MACOS_USB_MODEM_PREFIX = "cu.usbmodem";

export async function resolveSerialPort(
  requestedPort,
  {
    deviceDirectory = "/dev",
    readDirectory = (directory) => fs.readdir(directory),
  } = {},
) {
  if (requestedPort && requestedPort !== AUTO_SERIAL_PORT) {
    return requestedPort;
  }

  const entries = await readDirectory(deviceDirectory);
  const candidates = entries
    .filter((entry) => entry.startsWith(MACOS_USB_MODEM_PREFIX))
    .sort()
    .map((entry) => path.join(deviceDirectory, entry));

  if (candidates.length === 0) {
    throw new Error(
      "No /dev/cu.usbmodem* device found; connect the ESP32-S3 or set CODEX_HW_SERIAL_PORT",
    );
  }
  if (candidates.length > 1) {
    throw new Error(
      `Multiple USB modem devices found (${candidates.join(", ")}); set CODEX_HW_SERIAL_PORT`,
    );
  }
  return candidates[0];
}
