# orca-dispatch-kit

Multi-agent orchestration toolkit for [Orca](https://orca.stably.ai): unified Bot/Worker delegation boundaries, capability-slot model routing, zero-LLM-cost quota probing, read-only historical session Q&A, and an Orca Control Tower plugin.

## Repository Layout

- [`skills/orca-model-routing/`](skills/orca-model-routing/SKILL.md)
  - `SKILL.md`: BOT vs Worker contract boundaries, T0–T4 worktree routing tiers, capability-slot model table (Antigravity Gemini, native Codex, Pi multi-model pool), 6-element Worker Brief contract, L1/L2/L3 escalation, and raster image guardrails.
  - `scripts/check_quota.py`: Zero-token quota and channel readiness probe for Antigravity (`agy usage`), Codex (`codex app-server` `account/rateLimits/read`), and configured Pi providers.
  - `scripts/ask_session.py`: CJK-safe historical session search (`obelisk` SQL substring match) and non-mutating read-only session Q&A (native `pi --fork --no-session` for Pi sessions, bounded `obelisk` transcript audit for others).
- [`plugins/dispatch-watchtower/`](plugins/dispatch-watchtower/README.md)
  - Minimal-privilege Orca `trusted-worker` + `components` sidebar plugin (`Control Tower`) and status bar indicator (`Watchtower`).
  - Subscribes to `agent.status.changed`, `workspace.created`, `workspace.removed`, and `agent.tool.after` to surface L1/L2/L3 health escalations and browse read-only local session metadata (`agent.listSessions`).
  - Feasibility notes in [`plugins/dispatch-watchtower/docs/PROBE.md`](plugins/dispatch-watchtower/docs/PROBE.md).

## Quick Start

### 1. Mount the routing skill

```bash
ln -s "$(pwd)/skills/orca-model-routing" ~/.agents/skills/orca-model-routing
# Optional for specific agent runtimes:
ln -sfn ../../../.agents/skills/orca-model-routing ~/.gemini/config/skills/orca-model-routing
ln -sfn ../../.agents/skills/orca-model-routing ~/.claude/skills/orca-model-routing
```

### 2. Run zero-cost quota probe & read-only session search

```bash
python3 ~/.agents/skills/orca-model-routing/scripts/check_quota.py --probe-pi
python3 ~/.agents/skills/orca-model-routing/scripts/ask_session.py search "keyword" --limit 10
python3 ~/.agents/skills/orca-model-routing/scripts/ask_session.py ask <session_id> "Why was option B rejected?"
```

### 3. Validate & install the Dispatch Watchtower plugin

```bash
orca plugin validate plugins/dispatch-watchtower --json
orca plugin check plugins/dispatch-watchtower --json
orca plugin install "$(pwd)/plugins/dispatch-watchtower" --json
# Review the printed capabilities & fingerprint, then re-run with --approve <fingerprint>
```

## License

MIT
