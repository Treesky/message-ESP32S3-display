# Phase 0 probes

This directory contains temporary, non-decision-making probes used to verify:

1. whether Codex CLI and the Codex Mac App emit `PermissionRequest` hooks;
2. which event fields are available for source and request routing;
3. whether the Mac App exposes approval controls through macOS Accessibility.

Hook records are written to `probe-output/hook-events.jsonl`.

## Verified results

- Codex CLI emits `PermissionRequest`, `PostToolUse`, and `Stop` events when the
  project hook is trusted or hook trust is bypassed for that invocation.
- The CLI `PermissionRequest` payload includes `session_id`, `turn_id`, `cwd`,
  `tool_name`, and `tool_input`.
- The Codex Mac App approval card exposes `Deny`, `Allow once`, and an
  `Approval options` pop-up through macOS Accessibility.
- For command approvals, the App's scoped action is `Allow similar commands`;
  internally it sends `acceptWithExecpolicyAmendment`.
- Clicking the pop-up by its Accessibility bounds exposes an `AXMenu` with
  pressable `Allow once` and `Allow similar commands` `AXMenuItem` controls.
- Calling `AXPress` on the Electron `AXPopUpButton` alone does not expose the
  menu; the controller must click the control's bounds before selecting a
  menu item.
- The project hook did not fire for the first Mac App probe because the exact
  hook definition had not yet been trusted in the normal Codex runtime.
- An App task that was already open before hook trust did not reload the
  project hook when reused. The App hook probe must use a task created after
  trust was granted.
- A new Mac App task created after hook trust emits `PermissionRequest`,
  `PostToolUse`, and `Stop` through the same project hook.
- The App `PermissionRequest` includes `session_id`, `turn_id`, `cwd`,
  `tool_name`, `tool_input.command`, and `tool_input.description`.
- The command and reason captured from the App Hook match the command and
  reason shown on the live Accessibility approval card.
- The App Hook process had no `CODEX_THREAD_ID` or `TERM`. Production routing
  should still use an explicit environment marker set by `codex-hw` for CLI
  sessions rather than treating these incidental environment differences as
  a stable API.
- The first App approval expired before the pop-up menu's live Accessibility
  structure could be captured. No approval action was selected by the probes.
