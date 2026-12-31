# orca-dispatch-kit

Multi-agent orchestration toolkit for [Orca](https://orca.stably.ai): unified Bot/Worker delegation boundaries, capability-slot model routing, zero-LLM-cost quota probing, read-only historical session Q&A, and an Orca Control Tower plugin.

## Repository Layout

- [`skills/orca-model-routing/`](skills/orca-model-routing/SKILL.md)
  - `SKILL.md`: BOT vs Worker contract boundaries, T0–T4 worktree routing tiers, capability-slot model table (Antigravity Gemini, native Codex, Pi multi-model pool), 6-element Worker Brief contract, L1/L2/L3 escalation, and raster image guardrails.
  - `scripts/get_routing.py` reads the five live capability slots from `~/.config/orca-dispatch-kit/routing.json` or returns the built-in defaults before the first save.
  - `scripts/check_quota.py`: Zero-token quota and channel readiness probe for Antigravity (`agy usage`), Codex (`codex app-server` `account/rateLimits/read`), and configured Pi providers.
  - `scripts/ask_session.py`: CJK-safe historical session search (`obelisk` SQL substring match) and non-mutating read-only session Q&A (native `pi --fork --no-session` for Pi sessions, bounded `obelisk` transcript audit for others).
- [`plugins/dispatch-watchtower/`](plugins/dispatch-watchtower/README.md)
  - Minimal-privilege Orca `trusted-worker` + `components` sidebar plugin (`Control Tower`) and status bar indicator (`Watchtower`).
  - Live, Sessions and Routing tabs in English or Simplified Chinese. Configure primary and fallback models in Routing and query them with the skill helper.
  - Separates routine approval and reply prompts from L1/L2 alerts. Live cards open existing bot chats, terminals or a worker’s workspace and offer inspection commands. Sessions reads local metadata (`agent.listSessions`) and copies follow-up commands for individual sessions. Coordinators handle L3 decisions through Orca's **Needs you** card.
  - Feasibility notes in [`plugins/dispatch-watchtower/docs/PROBE.md`](plugins/dispatch-watchtower/docs/PROBE.md).

## Importing `dispatch-watchtower` as an Orca Plugin

> Requires **Orca >= 1.4.323**. If Orca reports `plugin_system_disabled`, enable plugins first in **Settings → Plugins → Turn on plugins** (or `orca plugin system on` on headless servers).

### Option A — Local Install (Recommended for Daily Use)

Set `REPOSITORY_URL` to the clone URL for this repository, validate the plugin folder, and run `orca plugin install`:

```bash
git clone "$REPOSITORY_URL" orca-dispatch-kit
cd orca-dispatch-kit

# 1. Static validation & panel render check (optional but recommended)
orca plugin validate plugins/dispatch-watchtower --json
orca plugin check plugins/dispatch-watchtower --json

# 2. Dry-run install to inspect requested capabilities and get the exact approval fingerprint
orca plugin install "$(pwd)/plugins/dispatch-watchtower" --json
```

The first install and the upgrade from 0.3.2 require approval (exit `3`, `approval_required`). The trusted worker requests `workspace:read`, `workspace:write`, `agent:read`, `history:read`, `notifications:show`, `storage:own` and `settings:own`. The new `workspace:write` grant lets Live open workspaces and focus terminals. Review [the full grant and chat navigation limits](plugins/dispatch-watchtower/README.md#opening-a-live-task) before approving.

Review the printed grants and `approvalFingerprint`, then re-run with `--approve`:

```bash
# 3. Approve and install using the fingerprint printed in step 2
orca plugin install "$(pwd)/plugins/dispatch-watchtower" --json --approve <fingerprint>

# 4. Verify running status and open the Control Tower panel
orca plugin list --json
orca plugin open local.dispatch-watchtower --panel tower
```

To upgrade after pulling new commits, re-run `orca plugin install "$(pwd)/plugins/dispatch-watchtower" --json` (and approve again if files or capabilities changed). To remove the plugin and its stored state:

```bash
orca plugin uninstall local.dispatch-watchtower --json
```

### Option B — Development Mode (Hot Reload While Editing)

Use `dev load` or `dev watch` when modifying `plugins/dispatch-watchtower/` locally:

```bash
# Load as a development folder (first run returns approval_required; re-run with --approve <fingerprint>)
orca plugin dev load "$(pwd)/plugins/dispatch-watchtower" --json

# Or stream logs and reload on file saves
orca plugin dev watch "$(pwd)/plugins/dispatch-watchtower" --check --json

# Inspect logs or capture a panel screenshot
orca plugin logs local.dispatch-watchtower
orca plugin shot local.dispatch-watchtower --panel tower --out watchtower.png --json

# Unload when finished
orca plugin dev unload "$(pwd)/plugins/dispatch-watchtower" --json
```

### Option C — Remote / Multi-Machine Catalog Distribution (Notes)

Because this repository bundles both `skills/` and `plugins/dispatch-watchtower/` (rather than placing `orca-plugin.json` at the repo root), shorthand `orca plugin install <owner>/<repo>` does not apply directly. To distribute subdirectory plugins remotely across machines with `orca plugin catalog add` and `orca plugin update --all`, generate a catalog entry from the committed plugin and maintain an `orca-catalog.json` at the repository root:

```bash
orca plugin release-entry plugins/dispatch-watchtower --json
```

## Mounting the Routing Skill & Helper Scripts

Orca's plugin system manages panels, workers, hooks, themes, MCP servers, and VM recipes; Agent Skills are mounted separately via symlinks:

```bash
ln -s "$(pwd)/skills/orca-model-routing" ~/.agents/skills/orca-model-routing
# Optional for specific agent runtimes:
ln -sfn ../../../.agents/skills/orca-model-routing ~/.gemini/config/skills/orca-model-routing
ln -sfn ../../.agents/skills/orca-model-routing ~/.claude/skills/orca-model-routing
```

Run the bundled helpers:

```bash
# View all routes or query the heavy engineering slot
python3 ~/.agents/skills/orca-model-routing/scripts/get_routing.py
python3 ~/.agents/skills/orca-model-routing/scripts/get_routing.py --slot S2 --json

# Zero-LLM-cost quota & channel readiness probe
python3 ~/.agents/skills/orca-model-routing/scripts/check_quota.py --probe-pi

# CJK-safe historical session search & non-mutating read-only Q&A
python3 ~/.agents/skills/orca-model-routing/scripts/ask_session.py search "keyword" --limit 10
python3 ~/.agents/skills/orca-model-routing/scripts/ask_session.py ask "<session_id>" "Why was option B rejected?"
```

`ask` prefers an exact Pi filename or stem, or an exact Obelisk session ID.
Ambiguous matches print the candidates and exit with code 3 before calling a
model. Use a full ID or `--machine <name>` to select one Obelisk index.
`--via-obelisk` skips native Pi file lookup.

Both commands accept `--archive`, which requires `obelisk-history`. The helper
checks its help for `--archive`, then `--air`, and passes no extra flag if
neither is advertised. Set `ORCA_OBELISK_ARCHIVE_FLAG` to override detection,
including an empty value to omit the flag.

Search runs locally. Asking can send session content to the selected Pi model.
Choose `--model <provider>/<model-id>` or set `ORCA_ASK_SESSION_MODEL`.
Otherwise only configured models on the helper's preferred list qualify.
The helper pipes the prompt to Pi and uses the project basename in transcript
metadata. Review session content before sharing it with a provider.

## License

MIT
