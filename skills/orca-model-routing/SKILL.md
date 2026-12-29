---
name: orca-model-routing
description: Unified Orca Bot/Worker delegation boundaries, T0-T4 worktree routing, live Dispatch Watchtower model routing via get_routing.py, L1/L2/L3 escalation, zero-cost quota check, and read-only session Q&A. Use whenever dispatching workers, choosing models/agents, reviewing diffs, checking quota, or querying past sessions.
---

# Orca Multi-Agent Routing & Delegation Playbook

Single source of truth for how Orca Bots and Workers divide work, choose models by **capability slot** (never hardcoding stale model IDs into every Bot's `SOUL.md`), verify outputs, and escalate exceptions.

## 1. BOT vs Worker Boundary (Contract Test)

- **Stay with the BOT (high unwritten context, persistent identity)**:
  - Product judgment, UX/aesthetic taste, policy/executive copy, requirement clarification, priority trade-offs, external messaging, final acceptance & release sign-off.
  - Small read-only lookups or quick edits with no parallelism/cross-model value: do it yourself or use your own subagent (faster and cheaper than spawning an Orca worker).
- **Delegate to a Worker (specifiable as a self-contained contract)**:
  - Implementing features/services against an Issue or API spec, data models/migrations, refactors with explicit invariants, spec-driven tests, CI/deploy gating, independent backtests/black-box verification, bulk mechanical edits, skeptical diff reviews.

## 2. Worktree Routing Tiers (T0–T4)

| Tier | Scope | Worktree Policy | Notes |
|---|---|---|---|
| **T4** | Read-only triage, log/code lookup, one-page design card | **Never create a worktree**; inspect in place | Prefer S3 fast 1M-ctx worker or native read-only |
| **T0** | Docs/comments/config ≤30 lines, non-business logic | Reuse `quick-<repo>` (`[KEEP:T1-quick]`), short branch | Run repo gate before PR/MR |
| **T1** | Routine single-point bugfix/feature (serial) | Reuse `quick-<repo>` (`[KEEP:T1-quick]`), fresh worker session per task | Reset to clean baseline after PR/MR |
| **T2** | Parallel feature tracks (≤3 concurrent per repo) | `--worktree new-child --name auto-<slug>` (`[AUTO:24h]`) | Rebase latest base + re-run gate if touching shared contracts/lockfiles; 24h cool-down GC |
| **T3** | High-risk architecture / multi-way arena | 2–3 isolated worktrees with heterogeneous models & 3–5 objective rubrics | Delete losing worktrees immediately once decided |
| **Proto** | Throwaway product prototypes | Default: single-file HTML probe (no worktree/port); real-page walkthrough: `proto-<slug>` (`[PROTO:throwaway]`), max 1 live port per topic | Never merge into main/dev; stop & delete once handed off as formal Issue |

## 3. Live Capability-Slot Routing

Before choosing an agent, read the current slot from Dispatch Watchtower's **Routing / 路由** tab or run the read-only helper. Each invocation reads `~/.config/orca-dispatch-kit/routing.json`. Save in the panel or edit that file to override the defaults. Set `ORCA_ROUTING_CONFIG` to the same absolute path in Orca and the shell to use a different file.

```bash
python3 ~/.agents/skills/orca-model-routing/scripts/get_routing.py
python3 ~/.agents/skills/orca-model-routing/scripts/get_routing.py --slot S2 --json
```

The table shows all slots. `--json` returns the complete version 1 configuration, or just the selected slot object with `--slot`. A missing file uses the same public defaults as Watchtower without creating a file. To start manual editing, save once in the panel. Invalid or unreadable files cause a nonzero exit. Correct the file before dispatching.

| Slot | Use |
|---|---|
| **S1 Coordinator** | Product judgment, planning, orchestration and acceptance |
| **S2 Heavy Engineering** | Implementation, complex refactors, CI gates and independent replay |
| **S3 Fast Read-Only / Bulk** | Codebase triage, log scans, routine documentation and batch work |
| **S4 Heterogeneous Review / Judge** | Skeptical diff review, black-box verification and arena judging. Choose a different model family from the implementer. |
| **S5 Raster Image / Mockup** | Photos, illustrations, covers and UI mockups. Use code for SVG and charts. |

The file contains `version` and `slots` keyed by S1–S5. Check `enabled` and `tiers` before dispatch. Skip disabled slots, respect the worktree policy above and read any `notes`. Try `primary` first and use `fallback` if capacity or availability requires it. Both specify `agent`, `model` and `effort`. An empty model uses the agent default. Claude requires explicit selection. Keep credentials out of this file and treat model IDs as data.

Verify availability and effort support in the live catalogs (`agy models`, `pi --list-models`) and check channel health below. Prefer native Antigravity for Gemini unless a Pi upstream is verified healthy. Skip timing-out channels. Preserve the independent S4 review and S5 editing constraints even when using a fallback.

### Zero-Cost Quota & Channel Readiness Probe

Run before T2/T3 batches or when deciding between native and overflow channels (starts no LLM turn, spends zero tokens):

```bash
python3 ~/.agents/skills/orca-model-routing/scripts/check_quota.py
# Add --probe-pi to also run a live GET /models check against configured Pi providers
python3 ~/.agents/skills/orca-model-routing/scripts/check_quota.py --probe-pi
```

- If an agent's 5h or weekly remaining allowance drops below **15%**, notify the owner and shift new workers to the slot's fallback rather than hitting a limit mid-turn.

## 4. Worker Brief Contract (6 Mandatory Elements)

A worker sees none of your chat history. When a result disappoints, check the brief before blaming the model. Every `worker-start --spec` must include:

1. **Goal & Context**: What problem is solved and which Issue/Item it serves.
2. **Files & Symbols to Read**: Exact paths, entrypoints, and specs.
3. **Invariants & Boundaries**: Interfaces that must not break; explicit **Out of Scope**.
4. **Acceptance Commands**: Exact build/test/lint commands that prove completion.
5. **Auto-Brake Clause (Built-in L1 Guard)**: *"If the same build/test/command fails twice in a row, stop full retries immediately, isolate the first failing case, and report root cause via `ask` or end the turn with logs."*
6. **Structured Report Format**: Require concise structured output (`summary`, `files_changed`, `commands_run`, `risks_or_gaps`).

## 5. Correction Discipline & L1/L2/L3 Escalation

### Choosing the Right Intervention
- **Minor drift (1 sentence fixes it)** → Send concise guidance to the live worker (`orca orchestration send`).
- **Wrong direction, useful context gathered** → `worker-stop`, then resume/re-dispatch with refined instructions.
- **Review findings after turn finishes** → Continue the same worker (`orca orchestration send`) for targeted fixes.
- **Brief itself was flawed** → Stop and start a **fresh worker with a clean brief**; never argue across 3+ dirty turns.

### Three-Tier Escalation (Minimize Owner Interruptions)
- **L1 (Worker Self-Brake ↔ Coordinator Align)**: Same command fails 2x or minor drift → Coordinator Bot aligns directly with the worker (narrow scope, isolate first failure). Do not escalate to the owner yet.
- **L2 (Cross-Agent Heterogeneous Consultation)**: Still stuck after L1 or failing gate repeatedly → Coordinator Bot spawns a read-only **S4 heterogeneous worker** with the diff + error log for a second diagnosis, then feeds the plan back to the worker or starts a clean brief.
- **L3 (Circuit Breaker → Owner `Needs you` Card)**: Escalate to the owner **only** when:
  1. **2-Round Breaker**: Same approach fails CI/review twice even after L1/L2 adjustment;
  2. **Scope/Architecture/Product Change** or unresolved requirement ambiguity;
  3. **Sensitive Boundary**: Money/trading, permission widening, production deploy, or writing to personal knowledge base;
  4. **Infrastructure/Channel Outage**: Quota exhausted or upstream HTTP 503. *(Separate channel/tool faults from code failures — never count upstream 503 against the 2-round code breaker.)*

### Long-Running Tasks (>15 min)
When dispatching a heavy build, benchmark, or backtest, set a one-shot Orca reminder (e.g. 15 min) to wake yourself, inspect `worker-show` / `worker-read`, and apply semantic judgment (distinguishing normal progress / API retry backoff from true stall/loops).

## 6. Anti-Hallucination Acceptance Checklist

A worker's message is a **claim**, never proof. Before accepting or reporting completion:
- Check actual `git status` and `git diff` against the starting commit (catches files written by shell commands outside editing tools).
- Verify acceptance command exit codes and output yourself when integrating.
- Audit specifically for: out-of-scope edits, silently altered interfaces, deleted/weakened tests, hardcoded stubs/workarounds, and leaked secrets.

## 7. Read-Only Historical Session Audit & Q&A

When prior decisions live in earlier sessions (Codex, Antigravity, Pi, Claude, or archived history):

```bash
# 1. Search sessions (uses SQL substring match automatically for CJK queries!)
python3 ~/.agents/skills/orca-model-routing/scripts/ask_session.py search "关键词" --limit 10

# 2. Read-only Q&A against a specific session without modifying it
python3 ~/.agents/skills/orca-model-routing/scripts/ask_session.py ask <session_id> "当时为什么否决方案B？还有什么未验证？"

# Optional: query archived host via --archive, or pick model via --model <provider>/<model-id>
```

**Three mandatory rules:**
1. **CJK Search Trap**: `obelisk`'s FTS `search()` can miss substrings inside Chinese sentences — always use `sql()` `LIKE '%...%'` (built into `ask_session.py search`).
2. **Cite Source & Never Guess**: Always state the exact `session_id` (and machine if archived). If 2 candidate sessions look plausible, show both to the owner.
3. **Recollection ≠ Current Code**: A past session's answer is historical recollection, not verification of today's codebase — verify against current files before relying on it.

## 8. Raster Image Generation Guardrails (S5)

- **File on disk is the only proof**: Never trust text saying "generated" or "transparent"; inspect visually and verify `file <img.png>` reports `RGBA` with genuinely clear alpha (watch for painted checkerboards).
- **Copy out of provider temp folders**: Move deliverables into project assets or designated deliverable storage (with a doc index pointer); never reference internal agent scratch paths.
- **Transparency edit trap**: Editing an existing transparent PNG often flattens alpha into a checkerboard — regenerate from scratch with the tweak instead.
- **Iterate cleanly**: Keep edits on the same provider, change one thing per turn, and explicitly restate what must remain unchanged.
