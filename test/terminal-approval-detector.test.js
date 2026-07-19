import assert from "node:assert/strict";
import test from "node:test";

import {
  stripAnsi,
  TerminalApprovalDetector,
} from "../src/terminal-approval-detector.js";

test("detects one-time and session approval menu options", () => {
  const detector = new TerminalApprovalDetector();
  detector.ingest(`
› 1. Yes, proceed
  2. Yes, and don't ask again for commands that start with "git status"
  3. No, and tell Codex what to do differently
`);

  assert.equal(detector.getCapabilities().approveOnce, true);
  assert.equal(detector.getCapabilities().approveForSession, true);
  assert.equal(detector.findOption("approve_once").number, 1);
  assert.equal(detector.findOption("approve_for_session").number, 2);
});

test("does not invent session support when no matching option exists", () => {
  const detector = new TerminalApprovalDetector();
  detector.ingest(`
› 1. Allow once
  2. Deny
`);

  assert.equal(detector.getCapabilities().approveOnce, true);
  assert.equal(detector.getCapabilities().approveForSession, false);
  assert.equal(detector.findOption("approve_for_session"), null);
});

test("strips terminal ANSI sequences before parsing", () => {
  assert.equal(stripAnsi("\u001b[31mAllow once\u001b[0m"), "Allow once");
});

test("detects options drawn in separate TUI cursor operations", () => {
  const detector = new TerminalApprovalDetector();
  detector.ingest(
    [
      "\u001b[19;1H› 1. Yes, proceed (y)",
      "\u001b[20;3H2.",
      "\u001b[20;6HYes,",
      "\u001b[20;11Hand",
      "\u001b[20;15Hdon't",
      "\u001b[20;21Hask",
      "\u001b[20;25Hagain",
      "\u001b[20;31Hfor",
      "\u001b[20;35Hcommands",
    ].join(""),
  );

  assert.equal(detector.getCapabilities().approveOnce, true);
  assert.equal(detector.getCapabilities().approveForSession, true);
  assert.equal(detector.findOption("approve_once").number, 1);
  assert.equal(detector.findOption("approve_for_session").number, 2);
});

test("retains TUI options while unrelated spinner cells redraw", () => {
  const detector = new TerminalApprovalDetector({ maxCharacters: 80 });
  detector.ingest(
    [
      "\u001b[19;1H› 1. Yes, proceed (y)",
      "\u001b[20;3H2.",
      "\u001b[20;6HYes,",
      "\u001b[20;11Hand",
      "\u001b[20;15Hdon't",
      "\u001b[20;21Hask",
      "\u001b[20;25Hagain",
    ].join(""),
  );

  for (let index = 0; index < 100; index++) {
    detector.ingest(`\u001b[10;1H${index % 2 === 0 ? "•" : "◦"}`);
  }

  assert.equal(detector.getCapabilities().approveOnce, true);
  assert.equal(detector.getCapabilities().approveForSession, true);

  detector.ingest("\u001b[19;1H\u001b[J");
  assert.equal(detector.getCapabilities().approveOnce, false);
  assert.equal(detector.getCapabilities().approveForSession, false);
});
