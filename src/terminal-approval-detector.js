import { AnsiScreen } from "./ansi-screen.js";

const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u001B\u009B][[\]()#;?]*(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

const APPROVE_ONCE_PATTERN =
  /yes,\s*proceed|approve once|allow once|允许一次|同意当前/i;
const APPROVE_FOR_SESSION_PATTERN =
  /don['’]?t ask again|do not ask again|approve for session|allow similar commands|允许类似命令|当前会话/i;

export class TerminalApprovalDetector {
  constructor({ maxCharacters = 24_000 } = {}) {
    this.maxCharacters = maxCharacters;
    this.text = "";
    this.screen = new AnsiScreen();
    this.options = [];
  }

  ingest(chunk) {
    this.screen.ingest(chunk);
    this.text = `${this.text}${stripAnsi(chunk)}`.slice(-this.maxCharacters);
    this.options = parseRecentOptions(this.screen.toString());
    return this.getCapabilities();
  }

  getCapabilities() {
    return {
      approveOnce: this.findOption("approve_once") !== null,
      approveForSession: this.findOption("approve_for_session") !== null,
    };
  }

  findOption(action) {
    const pattern =
      action === "approve_for_session"
        ? APPROVE_FOR_SESSION_PATTERN
        : APPROVE_ONCE_PATTERN;
    return (
      [...this.options]
        .reverse()
        .find(
          (option) => option.action === action || pattern.test(option.label),
        ) ?? null
    );
  }
}

export function stripAnsi(value) {
  return value.replace(ANSI_PATTERN, "");
}

function parseRecentOptions(text) {
  const options = [];
  const pattern = /(?:^|[\r\n])\s*[›>❯●○]?\s*(\d+)\.\s+([^\r\n]+)/g;
  for (const match of text.matchAll(pattern)) {
    options.push({
      number: Number(match[1]),
      label: match[2].trim(),
    });
  }

  const compactText = text.replace(/\s+/g, "");
  addRenderedOption(options, compactText, "approve_once", [
    /(\d+)\.(?:yes,proceed|approveonce|allowonce|允许一次|同意当前)/gi,
  ]);
  addRenderedOption(options, compactText, "approve_for_session", [
    /(\d+)\.(?:yes,and)?don['’]?taskagain/gi,
    /(\d+)\.(?:approveforsession|allowsimilarcommands|允许类似命令|当前会话)/gi,
  ]);

  return options.slice(-12);
}

function addRenderedOption(options, text, action, patterns) {
  let latestMatch = null;
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      if (!latestMatch || match.index > latestMatch.index) {
        latestMatch = match;
      }
    }
  }
  if (!latestMatch) {
    return;
  }
  options.push({
    number: Number(latestMatch[1]),
    label: action,
    action,
  });
}
