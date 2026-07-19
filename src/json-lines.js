import { MAX_JSON_LINE_BYTES } from "./constants.js";

export function attachJsonLines(
  stream,
  { onMessage, onProtocolError = () => {}, maxBytes = MAX_JSON_LINE_BYTES },
) {
  let buffer = "";

  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    if (Buffer.byteLength(buffer, "utf8") > maxBytes) {
      onProtocolError(new Error("JSONL buffer exceeded the configured limit"));
      stream.destroy();
      return;
    }

    while (true) {
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex < 0) {
        break;
      }

      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line.length === 0) {
        continue;
      }

      try {
        onMessage(JSON.parse(line));
      } catch (error) {
        onProtocolError(
          new Error(`Invalid JSONL message: ${error.message}`, { cause: error }),
        );
      }
    }
  });
}

export function writeJsonLine(stream, message) {
  if (stream.destroyed || stream.writableEnded) {
    return false;
  }
  return stream.write(`${JSON.stringify(message)}\n`);
}
