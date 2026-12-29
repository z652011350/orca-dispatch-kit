# Dispatch Watchtower

Control Tower is a desktop sidebar for Orca terminal agents. The status bar
counts working, L1, L2 and L3 agents in mutually exclusive groups. The Live
tab puts the most urgent workers first and keeps a short feed after recovery.
Sessions filters up to 50 recent local sessions by title, agent, branch or ID.
See the [feasibility probe](docs/PROBE.md) for producer coverage and evidence.

## Reading an alert

| Level | Default trigger | Suggested action |
| --- | --- | --- |
| L1 | Two explicit tool failures in a row or five quiet minutes while working | Check progress and isolate the first failure. |
| L2 | Four failures or ten quiet minutes | If still stuck, ask a different model family for a read-only S4 review. |
| L3 | A blocked or waiting agent, or a structured HTTP 429 or 503 | Check the human prompt or service availability before deciding. |

Settings control the L1 count and minutes. L2 uses twice each value.
Desktop notifications are off by default and apply only to new L3 alerts.
A long build can be quiet. A tool streak does not identify repeated commands
or prove failed review rounds. The [routing playbook](../../skills/orca-model-routing/SKILL.md)
leaves those judgments and any intervention with the coordinator and owner.

A numeric exit code, an explicit error, or a success flag supplies the outcome.
An unclassified completion counts as activity and leaves the last known
failure count alone. A positive result resets the count. Channel faults
never count as code failures. Hooks without a terminal ID are ignored because
they cannot be attributed reliably. Completion and workspace removal retire
active rows. Native chat-mode delivery is unverified.

## Access and local data

Monitoring uses only Orca host calls. Startup scans up to 20 candidate
workspaces, then subscriptions and a deadline timer drive updates. A partial
scan is marked. Plugin storage keeps at most 100 active records and 25 alerts
with identifiers, times, states, counters and generated reasons. It omits tool
payloads, agent titles and session history. The Sessions tab reads metadata on
demand. Titles can contain prompt excerpts. No transcript or resume action is
available here.

**Workers** copies an active dispatch listing command. Use the listing to find
the dispatch ID. **Session query** copies a command for the routing helper
from the repository root, falling back to a search when there is no safe
session ID. Running the helper's `ask` command yourself can send session
context to a model. Check its destination and the session ID first.

The trusted Node worker uses a fixed clipboard writer on a Copy request
(`pbcopy`, `wl-copy` or `clip.exe`). It sends text via standard input without
a shell. If the writer is unavailable, copy the displayed text manually.
The plugin never executes the diagnostic commands, reads clipboard contents,
types into a terminal or grants approval.

## Verify locally

From this folder on Orca 1.4.323 or later, run the following commands. The
worker and panel load directly from source. The test kit uses synthetic data.
Review the execution profile and grants before enabling any trusted worker.

```sh
orca plugin types . --json
npx tsc -p .
orca plugin test . --json
orca plugin validate . --json
orca plugin check . --json
orca plugin inspect . --json
```
