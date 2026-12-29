# Dispatch Watchtower feasibility probe

This is the original pre-bridge assessment. See the [plugin guide](../README.md)
for current waiting states, alert thresholds, coordinator messages and the quota probe.

Orca 1.4.323 reports Host API 1.10 in the worker test kit. Use manifest format 2,
`pluginApi: 1`, `execution: "trusted-worker"`, a TypeScript `main` and a TSX
`components` panel. Set the engine floor to the build tested here. This plugin
needs a sensor and a human handoff. No agent launch, steering or terminal access
is necessary for those.

## Verified surface

The installed guide is available with `orca skills get orca-plugin-authoring
--reference references/host-api.md`. Also checked its manifest, events, recipes,
workflow, testing, CLI and components references and the generated worker types.
See Orca's [manifest](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-manifest.md)
and [Host API, events and hooks](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-host-api.md).

| Worker surface | Required grant | Contract in this build |
| --- | --- | --- |
| `agent.status.changed` | `agent:read` | `contributes.events[].on`. Terminal pane, `paneKey`, optional terminal and session IDs, nullable workspace, state and `receivedAt`. Use `mainAgent.stateStartedAt` when available. |
| `workspace.created`, `workspace.removed` | `workspace:read` | Events supply a workspace ID and optionally the matching `workspaceListId` for inventory joins. |
| `agent.tool.after` | trusted worker hook | `contributes.hooks[].event` and `hooks.on`. Observation only. Agent, tool, input, optional output, call and terminal IDs. No standard success flag. |
| `workspace.list({includeStatus:true})` | `workspace:read` | All reachable workspaces, optional status and truncation flags. |
| `agents.list({workspaceId})` | `agent:read` | Workspace selection added in 1.10. Snapshot includes state start, terminal and session when known. |
| `agent.listSessions({limit})` | `history:read` | Worker only, since 1.9. Recent local history metadata, possibly sensitive titles, no transcript. Excludes SSH history, IDE-only Antigravity conversations and subagent transcripts. |
| `statusBar.update({id,text,tone,tooltip})` | none | Own declared item, desktop only. Text limit 64, tooltip 256. A status item keeps the worker running. |
| `notifications.show({title,body})` | `notifications:show` | Returns a delivery flag. Use only for an opt-in owner alert. |
| `terminal.create({workspaceId,command?})`, `terminal.sendText({terminalId,text,enter?})` | `terminal:send` | Worker only. Starts a terminal or types into an existing terminal. Excluded. |
| `terminal.read({terminalId,maxLines?})` | `terminal:read` | Worker only, latest output up to 2,000 lines. Excluded. |

## Delivery evidence and limitations

Ran these from the new folder without loading or approving a dev plugin.

```sh
orca plugin dev emit . agent.status.changed --data '{"workspaceId":null,"paneKey":"probe","terminalId":"demo","state":"working","receivedAt":1}' --json
# exit 1, plugin_not_found — That is not a loaded development plugin.
orca plugin dev emit . agent.tool.after --data '{"workspaceId":null,"agent":"demo","terminalId":"demo","tool":"check","input":{},"output":{"exitCode":1}}' --json
# exit 1, invalid_argument — agent.tool.after is not an Orca plugin event.
orca plugin dev hook . agent.tool.after --data '{"workspaceId":null,"agent":"demo","terminalId":"demo","tool":"check","input":{},"output":{"exitCode":1}}' --json
# exit 1, plugin_not_found — That is not a loaded development plugin.
```

The CLI requires an approved dev plugin for delivery. A separate local
`mountWorker` probe delivered the working status and tool completion via
`emit` and `hooks.fire` (decision `continue`, zero host refusals). All eight
methods in the table reported `host.has` true, including the terminal methods.
Availability does not grant access. The list, history, status and notification
calls used mocked results. No real terminal or notification was used.

Both documented producers describe **terminal agents**. Native chat-mode
workers have no coverage guarantee here. Synthetic delivery tests consumers
only. After manual approval, compare actual terminal and chat activity before
relying on either for a particular agent or remote host. Missing tool reports
can also reflect limited hook support. Session history cannot establish liveness.

## Execution and routing

[Orca's authoring guide](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md)
and scaffold validation describe a separate Node process with the host user's
OS access. Node built-ins resolve in a worker. The probe imported
`node:child_process` (`typeof spawn` was `function`) without running a process.
The test runner is unsandboxed. No live worker spawn was tested. There is no
general Host API for running local scripts. Keep monitoring on the Host API.
Leave `check_quota.py`, `ask_session.py` and `orca orchestration send` to the
operator. A future terminal bridge needs explicit new consent, a verified
target and opt-in steering. It could run on a different machine.

The [components catalog](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-declarative-ui.md)
has no clipboard method. For an explicit Copy press only, the trusted worker
can send a fixed diagnostic template to an OS clipboard writer via standard
input. Use a fixed executable, no shell, no clipboard read and a selectable
fallback. The copied text never runs. No process is needed for monitoring.

| Signal | Recommendation |
| --- | --- |
| L1 | At two consecutive explicit failures or five minutes without observed activity, ask the coordinator to verify the command and inspect its first failure. Both thresholds are configurable. |
| L2 | At twice either threshold, suggest a read-only S4 reviewer from another model family if L1 did not resolve the issue. |
| L3 | Reserve for a human decision. Orca's blocked/waiting state signals a human prompt. Treat an explicit upstream outage separately from code failures. Only the coordinator can confirm two failed adjustment rounds, scope changes or sensitive boundaries. |

Tool counts cannot prove that commands were identical. Silence can be a long
build. Neither signal alone authorizes retries, interruptions or approval.
