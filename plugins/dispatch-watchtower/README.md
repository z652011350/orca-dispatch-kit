# Dispatch Watchtower

Control Tower shows live Orca worker health, read-only session metadata and
the local model routing table. In **Auto**, opening the panel reports Orca's
language to the worker. Chinese locales select Simplified Chinese and all other
locales select English. The worker remembers the last reported locale between
restarts and uses English before the first report. **中 / EN** sets an explicit
preference. Choose **Auto** in plugin settings to follow Orca again. If the
two languages differ, timestamps use a compact numeric clock because native
relative times always follow Orca.

The Live total counts each active worker once. Select a stage to filter the
cards and select it again to see all workers. The status bar omits zero alert
counts. Its tooltip shows the full breakdown. Each incident stays on its worker
until recovery or retirement, then moves to **Resolved History** at its last
level. Clearing history leaves active alerts alone. Sessions filters up to
50 recent local sessions by title, agent, branch or ID. See the
[feasibility probe](docs/PROBE.md) for producer coverage and evidence.

## Editing model routes

The Routing tab edits **all five slots** in a single draft. Select **Edit**
to change a slot's enabled state, work tiers, primary and fallback agent,
model, effort or notes. An empty model uses the agent's default. Claude is
opt-in. Review availability before dispatch. This plugin launches no agents.

**Save** validates and atomically replaces
`~/.config/orca-dispatch-kit/routing.json` on the worker host. Before the
first save, both the panel and the standalone helper use public defaults
without creating a file. Edit the file manually and use the refresh control
to reload. Saving checks for intervening file changes. A broken file must be
repaired or explicitly reset. **Reset** asks before replacing all five slots.
Set `ORCA_ROUTING_CONFIG` to the same absolute file path in Orca and the
shell for an alternate configuration.

From the repository root, query the current routes with these commands.

```sh
python3 skills/orca-model-routing/scripts/get_routing.py
python3 skills/orca-model-routing/scripts/get_routing.py --slot S2 --json
```

The version 1 JSON object has `version` and `slots` keys. Each of S1–S5
requires `enabled`, a nonempty distinct `tiers` array from T0–T4, `primary`,
`fallback` and `notes` (up to 500 characters). Each route has `agent`
(antigravity, codex, pi or claude), `model` (an ID up to 200 characters
or the empty string) and `effort` (low, medium, high, xhigh, ultra or max).
Keep the file under 128 KiB and free of credentials.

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
active rows. After restart, pane-only chat records need a fresh status event
before appearing again. Native chat-mode delivery depends on the producer.

## Access and local data

Monitoring uses only Orca host calls. Startup scans up to 20 candidate
workspaces, then subscriptions and a deadline timer drive updates. A partial
scan is marked. Plugin storage keeps at most 100 active records and 25 resolved
alerts with identifiers, times, states, counters and workspace labels. It omits tool
payloads, agent titles and session history. The Sessions tab reads metadata on
demand. Titles can contain prompt excerpts. No transcript or resume action is
available here.

The trusted worker reads the routing file and, when loading routes, scans
`~/.pi/agent/models.json` locally for Pi suggestions. Only provider keys and
direct model IDs are decoded, up to 200 suggestions from a catalog up to 4 MiB.
No provider connection settings are needed. Plugin storage mirrors slot IDs,
enabled flags, tiers and agents. **Copy summary** includes the chosen models
and omits notes. Check the destination before sharing a summary.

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
