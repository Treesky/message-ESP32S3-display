import assert from "node:assert/strict";
import test from "node:test";

import { resolveSerialPort } from "../src/serial-port.js";

test("returns an explicitly configured serial port", async () => {
  assert.equal(
    await resolveSerialPort("/dev/cu.usbmodem-explicit"),
    "/dev/cu.usbmodem-explicit",
  );
});

test("auto-detects the only macOS USB modem device", async () => {
  assert.equal(
    await resolveSerialPort("auto", {
      deviceDirectory: "/devices",
      readDirectory: async () => [
        "tty.usbmodem1101",
        "cu.Bluetooth-Incoming-Port",
        "cu.usbmodem1101",
      ],
    }),
    "/devices/cu.usbmodem1101",
  );
});

test("requires an explicit port when multiple USB modems exist", async () => {
  await assert.rejects(
    resolveSerialPort("auto", {
      readDirectory: async () => [
        "cu.usbmodem1101",
        "cu.usbmodem2201",
      ],
    }),
    /Multiple USB modem devices found/,
  );
});
