# Dispatch Watchtower

Control Tower **0.3.3** separates routine Orca prompts from L1 and L2 alerts.
It checks session activity before escalating silence, can ping the owning coordinator
and shows remaining quota above the model routes. In **Auto**, opening the panel reports Orca's
language to the worker. Chinese locales select Simplified Chinese and all other
locales select English. The worker remembers the last reported locale between
restarts and uses English before the first report. **中 / EN** sets an explicit
preference. Choose **Auto** in plugin settings to follow Orca again. If the
two languages differ, timestamps use a compact numeric clock because native
relative times always follow Orca.

The Live total counts each active worker once. Select a stage to filter the
cards and select it again to see all workers. The status bar shows the total
and nonzero alert counts, L2 first. When there are no alerts it shows any
waiting count. Its tooltip shows the full breakdown. **Settled alerts** records
the last L1 or L2 level when an incident ends. Upgrading reclassifies old
active L3 rows by Orca state and keeps historical **Settled · L3** entries.
Clearing history leaves active alerts alone. Sessions filters up to
50 recent local sessions by title, agent, branch or ID. See the
[original feasibility probe](docs/PROBE.md) for producer coverage and evidence.

## Opening a live task

Click a Live card or focus it with Tab and press Enter or Space. Copy and ping
buttons sit outside the navigation control. The native Orca list button
handles pointer and keyboard input. Its press callback carries no selection
or drag information. The fallback session ID and manual copy text are
selectable outside the button.

| Target | What the card opens |
| --- | --- |
| Bot chat | The existing chat in the bot’s home. The worker checks the exact local workspace and full pane key in a fresh `worktree ps` result, then requires one open chat with that Orca ID in `bot chats` before calling `bot chats open --focus`. |
| Workspace chat | **Open workspace / 打开工作区** requests the matching workspace with `workspace.open`. Orca 1.4.327 cannot select an ordinary chat tab by ID through the plugin API or CLI. Check the tab’s **Copy Orca Session ID** against the full ID shown after clicking, especially with multiple chats. |
| Terminal | `terminal.focus` targets the exact handle after checking `agents.list` for the workspace and matching the provider session when known. |

The chat commands run locally without a shell, only on request. They can
return titles and message previews. Navigation discards these and keeps no
chat list. It uses neither the short card tag nor a title to choose a task.
Remote chats, missing or ambiguous identities, changed tasks and unconfirmed
switches show a notice. The action never sends a message or starts or resumes
an agent. A workspace request cannot confirm which tab is in front.

Version 0.3.3 adds the host grant `workspace:write` for `workspace.open` and
`terminal.focus`. Orca bundles these with the ability to rename workspaces,
change project visibility, open files and run built-in commands. Watchtower
uses only the two navigation methods from this grant. Review the new grant
when updating from 0.3.2. Settings and saved alerts keep their existing keys.

## Alerts and coordinator pings

In **Live / 实时**, enable **Auto-wake / 自动唤醒** (`autoWakeCoordinator`) to ping the coordinator
when a supervised local worker enters L1 or L2 and passes Orca's native
`worker-show` checks. Enable **L2 Notify / L2 提醒** (`notifyOwner`) for a desktop notification
when a task enters L2. Both buttons show their current state and default to
**Off / 关**. Changes are saved in Orca Settings and apply to new alerts
immediately, without replaying existing alerts. Changes made in Settings
also update Live.

| Stage | Default trigger | What to check |
| --- | --- | --- |
| On track / 顺畅干活 | Working below both thresholds | No intervention needed. |
| Waiting on you / 等你点一下 | Orca reports `waiting` or `blocked` | Open the task to approve an action or reply when ready. |
| L1 Quick look / 简单看看 | Two consecutive tool failures or 10 quiet minutes | Check live progress and isolate the first failure. |
| L2 Bonk it / 他有问题，锤他 | Four failures or 20 quiet minutes | If stuck, consider a read-only S4 review by another model family. |

Waiting pauses the idle timer. It never pings a coordinator or triggers a desktop
notification. Resuming or finishing a waiting task adds no settled alert.

`failureThreshold` and `idleMinutes` set L1. L2 doubles each. Before a new
idle alert or escalation, the worker checks the latest 50 local sessions
and the workspace's agent list. A newer matching timestamp moves the idle
deadline. Missing history leaves the observed deadline in effect. A long
chat task may still be running. Silence alone never authorizes an interruption.

**L3 circuit-breaking** is a decision for the coordinator or workflow.
Use Orca's native **Needs you** card to involve the owner when two rounds
of adjustments fail to converge, requirements conflict, a decision is
irreversible or high-risk, or a confirmed quota or authorization problem
leaves no way forward. Watchtower timers and tool status codes cannot
establish any of these conditions.

With `autoWakeCoordinator` off, **Ping coordinator** (L1)
and **Bonk via coordinator** (L2) still work. Both modes apply the same checks
before contacting anyone. The card shows delivery, skips and errors.

1. Confirm a local workspace in Orca's inventory. Read ownership from
   `orca worktree ps --since 7d --environment local --json` (60-second cache).
   Match the worktree ID first, then a unique exact path. Ignore display names,
   unknown or remote hosts, bot homes and invalid owners.
2. Find one supervised local dispatch in
   `orca orchestration worker-list --terminal-state active --environment local --json`
   (30-second cache). Prefer the terminal ID and otherwise require one match
   for the worktree ID. Skip ambiguous or unmanaged tasks.
3. Run `orca orchestration worker-show --dispatch <id> --environment local --full --json`
   before every ping. Skip exited or finished dispatches. For a silence alert,
   also skip a live dispatch whose native activity is `working` or `active`.
   Explicit tool failures still warrant inspection even while a task is active.
4. Send a local handoff with `--from plugin:dispatch-watchtower --type handoff`.
   A valid originating chat ID is passed via `--chat`. Otherwise Orca uses the
   coordinator's default chat. The message includes the dispatch ID, workspace,
   branch, short worker ID, reason, duration and guidance. It excludes titles,
   tool output and transcripts. The coordinator handles the alert in its own
   chat because replies cannot reach the plugin.

Each command runs via `ORCA_CLI_COMMAND` or `orca` without a shell, with a
15-second timeout. A ping may start work in the coordinator's chat. Watchtower
never runs the suggested review itself.

Automatic and manual pings share a cooldown per worker and level
(`wakeCooldownMinutes`, default 15, range 1–180). Each incident allows two
automatic attempts, including uncertain send timeouts. Recovery resets that
budget but preserves the cooldown. A new session or terminal resets both.

## Quota

**Routing** shows remaining percentages, local Pi readiness and the last
check time. **Refresh** bypasses the cache. Results and missing helpers
are cached for five minutes. Errors expire after 30 seconds, including
empty Codex or Antigravity window lists. Pi only checks local readiness.
**Live** shows one warning for a window below 15% or a probe error.
The worker runs `python3 check_quota.py --json` without
a shell (30-second timeout), first looking in this repository's
`skills/orca-model-routing/scripts/`, then under `~/.agents/skills/orca-model-routing/scripts/`.
The check uses no model inference or remote Pi probe. Only known provider
names, window metadata, percentages and check status reach the panel.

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

## Activity signals

The [routing playbook](../../skills/orca-model-routing/SKILL.md) explains
when to seek a second opinion. A streak cannot prove the same command
failed twice. A numeric exit code, explicit error or success flag supplies the outcome.
An unclassified completion counts as activity and leaves the last known
failure count alone. A positive result resets the count. HTTP 429 or 503
in `agent.tool.after` can come from an endpoint under test. The HTTP code
alone gives no evidence of a model outage and leaves the streak unchanged.
An explicit tool failure still counts. Hooks without a terminal ID are ignored because
they cannot be attributed reliably. Completion and workspace removal retire
active rows. After restart, pane-only chat records need a fresh status event
before appearing again. Native chat-mode delivery depends on the producer.

## Access and local data

The seven host grants are `workspace:read`, `workspace:write`, `agent:read`,
`history:read`, `notifications:show`, `storage:own` and `settings:own`.
The trusted Node process also has local OS access for the CLI, Python,
clipboard and routing files. Startup scans up to 20 candidate
workspaces, then subscriptions and a deadline timer drive updates. A partial
scan is marked. Plugin storage keeps at most 100 active records and 25 resolved
alerts with identifiers, times, states, counters, wake status and workspace
labels. It omits tool payloads, agent titles and session history. The Sessions tab reads metadata on
demand. Titles can contain prompt excerpts. No transcript or resume action is
available here.

The trusted worker reads the routing file and, when loading routes, scans
`~/.pi/agent/models.json` locally for Pi suggestions. Only provider keys and
direct model IDs are decoded, up to 200 suggestions from a catalog up to 4 MiB.
No provider connection settings are needed. Plugin storage mirrors slot IDs,
enabled flags, tiers and agents. **Copy summary** includes the chosen models
and omits notes. Check the destination before sharing a summary.

## Diagnostic commands

| Tab | Button | Command copied |
| --- | --- | --- |
| Live | Copy task list / 复制任务清单 | `orca orchestration worker-list --terminal-state active --json` |
| Live | Copy live check / 复制实时状态 | `orca worktree ps --since 1d --environment local` |
| Sessions | Copy ask cmd / 复制追问命令 | `python3 ~/.agents/skills/orca-model-routing/scripts/ask_session.py ask "<sessionId>" "<prompt>"` |

Live offers the two inspection commands on waiting and alert cards. In
Sessions the ask button appears only for a valid session ID. A missing or
invalid ID is rejected without searching other sessions. Running the copied
ask command requires the helper installed at the path shown above and may
send session context to a model. Check the destination and session ID first.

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
