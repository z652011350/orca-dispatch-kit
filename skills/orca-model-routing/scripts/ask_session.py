#!/usr/bin/env python3
"""Read-only historical session search & non-mutating Q&A helper.

Features:
- `search`: Uses `obelisk` SQL substring matching (safe for Chinese/CJK phrases where FTS misses)
  across local sessions (or archived host via `--archive`).
- `ask`: Read-only Q&A against any session ID without touching or mutating the original session:
  - For Pi `.jsonl` sessions, uses native `pi --fork <path> --no-session --no-tools -p ...`.
  - For all other sessions (Codex / Antigravity / Claude / archived), extracts bounded text turns
    via `obelisk` (read-only) and queries a configured 1M-context Pi model (`pi -p --no-session --no-tools`).
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile


def detect_default_model() -> str:
    env_model = os.environ.get("ORCA_ASK_SESSION_MODEL")
    if env_model:
        return env_model
    cfg_path = pathlib.Path.home() / ".pi/agent/models.json"
    if cfg_path.exists():
        try:
            data = json.loads(cfg_path.read_text(encoding="utf-8"))
            for pname, pcfg in (data.get("providers") or {}).items():
                ids = [m.get("id", "") for m in (pcfg.get("models") or [])]
                for preferred in (
                    "DeepSeek-V4.1-Flash-1214",
                    "deepseek-v4.1-flash",
                    "kimi-k3.1-pro-highspeed",
                    "kimi-k3.1-pro",
                    "glm-5.3-flash",
                ):
                    if preferred in ids:
                        return f"{pname}/{preferred}"
                if ids:
                    return f"{pname}/{ids[0]}"
        except Exception:
            pass
    return "DeepSeek-V4.1-Flash-1214"


def run_obelisk_query(js_code: str, use_archive: bool = False) -> object:
    cmd_name = "obelisk-history" if use_archive else "obelisk"
    binary = shutil.which(cmd_name) or shutil.which("obelisk")
    if not binary:
        raise RuntimeError(f"{cmd_name} not found in PATH")
    with tempfile.TemporaryDirectory(prefix="obq_") as td:
        qfile = pathlib.Path(td) / "query.mjs"
        qfile.write_text(js_code, encoding="utf-8")
        cmd = [binary]
        if use_archive and pathlib.Path(binary).name == "obelisk-history":
            archive_flag = os.environ.get("ORCA_OBELISK_ARCHIVE_FLAG", "--archive")
            if archive_flag:
                cmd.append(archive_flag)
        cmd.extend(["--query", str(qfile)])
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        if proc.returncode != 0:
            err_tail = (proc.stderr or proc.stdout).strip()[-500:]
            raise RuntimeError(f"{cmd_name} failed: {err_tail}")
        out = proc.stdout.strip()
        idx_obj = out.find("{")
        idx_arr = out.find("[")
        starts = [i for i in (idx_obj, idx_arr) if i >= 0]
        if not starts:
            raise RuntimeError(f"Unexpected obelisk output: {out[:300]}")
        return json.loads(out[min(starts):])


def cmd_search(args: argparse.Namespace) -> int:
    kw = args.query
    limit = args.limit
    js = f"""
const pattern = {json.dumps(f"%{kw}%")};
const rows = sql(
  `SELECT m.session_id,
          s.source,
          s.project_path,
          s.title,
          s.started_at,
          s.ended_at,
          COUNT(*) AS hits,
          SUBSTR(MAX(m.text), 1, 220) AS sample
   FROM messages m
   LEFT JOIN sessions s ON s.id = m.session_id
   WHERE m.content_type = 'text' AND m.is_meta = 0 AND m.visibility = 'visible' AND m.text LIKE ?
   GROUP BY m.session_id
   ORDER BY hits DESC, s.ended_at DESC
   LIMIT {int(limit)}`,
  pattern
);
return rows;
"""
    res = run_obelisk_query(js, use_archive=args.archive)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0

    def print_rows(label: str, rows: list[dict]) -> None:
        if not rows:
            print(f"[{label}] No matching sessions for {kw!r}.")
            return
        print(f"[{label}] Top {len(rows)} sessions matching {kw!r}:")
        for r in rows:
            sid = r.get("session_id")
            src = r.get("source") or "?"
            hits = r.get("hits", 0)
            upd = (r.get("ended_at") or r.get("started_at") or "")[:19]
            title = (r.get("title") or "").replace("\n", " ")[:70]
            proj = r.get("project_path") or ""
            print(f"  - {sid}  ({src}, hits={hits}, {upd})")
            if title:
                print(f"    title: {title}")
            if proj:
                print(f"    path:  {proj}")

    if isinstance(res, dict):
        for k, v in res.items():
            if isinstance(v, list):
                print_rows(k, v)
    elif isinstance(res, list):
        print_rows("local", res)
    else:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


def find_pi_session_file(session_id: str) -> pathlib.Path | None:
    base = pathlib.Path.home() / ".pi/agent/sessions"
    if not base.exists():
        return None
    clean_id = session_id.split(":")[-1]
    for p in base.rglob(f"*{clean_id}*.jsonl"):
        if p.is_file():
            return p
    return None


def fetch_session_transcript(session_id: str, max_chars: int, use_archive: bool) -> tuple[dict, list[dict]]:
    js = f"""
const sid = {json.dumps(session_id)};
const meta = sql(`SELECT id, source, project_path, title, started_at, ended_at FROM sessions WHERE id = ? OR id LIKE ? LIMIT 3`, sid, "%" + sid);
if (!meta.length) return {{ found: false, meta: [], messages: [] }};
const target = meta[0];
const msgs = sql(
  `SELECT role, content_type, timestamp, text
   FROM messages
   WHERE session_id = ? AND content_type = 'text' AND is_meta = 0 AND visibility = 'visible'
     AND text IS NOT NULL AND LENGTH(TRIM(text)) > 0
   ORDER BY rowid ASC`,
  target.id
);
return {{ found: true, candidates: meta, meta: target, messages: msgs }};
"""
    raw = run_obelisk_query(js, use_archive=use_archive)
    if isinstance(raw, dict) and "found" not in raw:
        for machine, payload in raw.items():
            if isinstance(payload, dict) and payload.get("found"):
                payload["meta"]["_machine"] = machine
                raw = payload
                break
        else:
            return {}, []
    if not isinstance(raw, dict) or not raw.get("found"):
        return {}, []

    meta = raw["meta"]
    meta["_candidates"] = raw.get("candidates") or [meta]
    msgs = raw.get("messages") or []

    formatted = []
    total = 0
    for m in msgs:
        role = m.get("role") or "unknown"
        ts = (m.get("timestamp") or "")[:19]
        text = (m.get("text") or "").strip()
        block = f"[{role} {ts}]\n{text}\n"
        formatted.append(block)
        total += len(block)

    if total <= max_chars:
        return meta, [{"text": "\n".join(formatted), "truncated": False}]

    head_budget = int(max_chars * 0.35)
    tail_budget = max_chars - head_budget
    head_parts, acc = [], 0
    for b in formatted:
        if acc + len(b) > head_budget:
            break
        head_parts.append(b)
        acc += len(b)
    tail_parts, acc = [], 0
    for b in reversed(formatted):
        if acc + len(b) > tail_budget:
            break
        tail_parts.append(b)
        acc += len(b)
    tail_parts.reverse()
    joined = (
        "\n".join(head_parts)
        + "\n\n... [middle turns omitted for length; inspect via obelisk if needed] ...\n\n"
        + "\n".join(tail_parts)
    )
    return meta, [{"text": joined, "truncated": True}]


def cmd_ask(args: argparse.Namespace) -> int:
    pi_bin = shutil.which("pi")
    if not pi_bin:
        print("Error: `pi` CLI not found in PATH.", file=sys.stderr)
        return 1

    model = args.model or detect_default_model()

    if not args.archive and not args.via_obelisk:
        pi_file = find_pi_session_file(args.session_id)
        if pi_file is not None:
            prompt = (
                "You are answering a read-only audit question from a temporary fork of a past session. "
                "Answer ONLY from this conversation's actual record. Explicitly distinguish confirmed facts "
                "from unverified items or rejected options. Do not claim current repo code still matches.\n\n"
                f"Question: {args.question}"
            )
            cmd = [
                pi_bin,
                "--fork",
                str(pi_file),
                "--no-session",
                "--no-tools",
                "--no-extensions",
                "--model",
                model,
                "--thinking",
                "low",
                "-p",
                prompt,
            ]
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
            if proc.returncode != 0:
                print(proc.stderr or proc.stdout, file=sys.stderr)
                return proc.returncode
            print(f"Source: pi:{pi_file.name} (read-only native fork; recollection only — verify against current code)")
            print("-" * 72)
            print(proc.stdout.strip())
            return 0

    meta, chunks = fetch_session_transcript(args.session_id, max_chars=args.max_chars, use_archive=args.archive)
    if not meta or not chunks:
        print(f"Session {args.session_id!r} not found in obelisk index.", file=sys.stderr)
        return 2

    if len(meta.get("_candidates", [])) > 1:
        print("Note: multiple matching session IDs found; using the first:", file=sys.stderr)
        for c in meta["_candidates"]:
            print(f"  - {c.get('id')} ({c.get('source')}, {c.get('ended_at') or c.get('started_at')})", file=sys.stderr)

    transcript = chunks[0]["text"]
    machine = meta.get("_machine", "local")
    system_prompt = (
        "You are a read-only historical session auditor. Answer strictly from the provided transcript. "
        "Quote concrete decisions, rejected alternatives, and what was left unverified. "
        "If the transcript does not contain the answer, say so explicitly. Never fabricate."
    )
    user_prompt = (
        f"Session metadata: id={meta.get('id')}, source={meta.get('source')}, machine={machine}, "
        f"project={meta.get('project_path')}, ended={meta.get('ended_at') or meta.get('started_at')}\n\n"
        f"Question: {args.question}\n\n"
        f"=== TRANSCRIPT ===\n{transcript}"
    )
    cmd = [
        pi_bin,
        "-p",
        "--no-session",
        "--no-tools",
        "--no-extensions",
        "--model",
        model,
        "--thinking",
        "low",
        "--system-prompt",
        system_prompt,
        user_prompt,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if proc.returncode != 0:
        print(proc.stderr or proc.stdout, file=sys.stderr)
        return proc.returncode

    trunc_note = " [transcript head+tail truncated]" if chunks[0]["truncated"] else ""
    print(f"Source: {meta.get('id')} ({meta.get('source')} @ {machine}){trunc_note}")
    print("Caveat: Historical session recollection only — verify against current files/code before acting.")
    print("-" * 72)
    print(proc.stdout.strip())
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only historical session search and Q&A.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_search = sub.add_parser("search", help="Search sessions using SQL substring matching (CJK-safe).")
    p_search.add_argument("query", help="Keyword or CJK substring to search.")
    p_search.add_argument("--limit", type=int, default=10)
    p_search.add_argument("--archive", dest="archive", action="store_true", help="Query archived host via obelisk-history.")
    p_search.add_argument("--json", action="store_true")
    p_search.set_defaults(func=cmd_search)

    p_ask = sub.add_parser("ask", help="Ask a read-only question against a past session without mutating it.")
    p_ask.add_argument("session_id", help="Session ID (exact or unique suffix from search/obelisk).")
    p_ask.add_argument("question", help="Question to ask about prior decisions/unverified items.")
    p_ask.add_argument("--model", default=None, help="Pi model (auto-detected from ~/.pi/agent/models.json if omitted).")
    p_ask.add_argument("--max-chars", type=int, default=120000, help="Max transcript characters sent to model.")
    p_ask.add_argument("--archive", dest="archive", action="store_true", help="Read session from archived host.")
    p_ask.add_argument("--via-obelisk", action="store_true", help="Force obelisk transcript extraction even for Pi.")
    p_ask.set_defaults(func=cmd_ask)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
