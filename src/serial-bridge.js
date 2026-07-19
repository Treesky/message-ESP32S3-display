import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";

import { defaultSocketPath } from "./constants.js";

export async function runSerialBridge(
  serialPort,
  {
    socketPath = process.env.CODEX_HW_SOCKET ?? defaultSocketPath(),
    baudRate = Number(process.env.CODEX_HW_BAUD_RATE ?? 115200),
  } = {},
) {
  if (!serialPort) {
    throw new Error("A serial device path is required");
  }

  await configureSerialPort(serialPort, baudRate);
  const fileDescriptor = await openSerialPort(serialPort);
  const serialReader = fs.createReadStream(null, {
    fd: fileDescriptor,
    autoClose: false,
  });
  const serialWriter = fs.createWriteStream(null, {
    fd: fileDescriptor,
    autoClose: false,
  });
  const hubSocket = net.createConnection(socketPath);

  serialReader.pipe(hubSocket);
  hubSocket.pipe(serialWriter);

  await new Promise((resolve) => {
    let closing = false;
    const close = () => {
      if (closing) {
        return;
      }
      closing = true;
      serialReader.destroy();
      serialWriter.destroy();
      hubSocket.destroy();
      fs.close(fileDescriptor, resolve);
    };

    serialReader.once("error", close);
    serialWriter.once("error", close);
    hubSocket.once("error", close);
    serialReader.once("close", close);
    hubSocket.once("close", close);
  });
}

function configureSerialPort(serialPort, baudRate) {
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

function openSerialPort(serialPort) {
  return new Promise((resolve, reject) => {
    fs.open(serialPort, "r+", (error, fileDescriptor) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(fileDescriptor);
    });
  });
}
