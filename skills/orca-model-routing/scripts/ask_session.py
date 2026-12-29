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
import re
import shutil
import subprocess
import sys
import tempfile


def error_text(message: str) -> str:
    return message.strip().replace(str(pathlib.Path.home()), "~")[:500]


def detect_default_model() -> str:
    env_model = os.environ.get("ORCA_ASK_SESSION_MODEL", "").strip()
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
        except (OSError, ValueError, TypeError, AttributeError):
            pass
    raise RuntimeError("No preferred Pi model found. Specify --model <provider>/<model-id> or set ORCA_ASK_SESSION_MODEL.")


def archive_flag(binary: str) -> str:
    override = os.environ.get("ORCA_OBELISK_ARCHIVE_FLAG")
    if override is not None:
        return override
    help_result = subprocess.run([binary, "--help"], capture_output=True, text=True, timeout=10)
    help_text = (help_result.stdout or "") + "\n" + (help_result.stderr or "")
    for flag in ("--archive", "--air"):
        if re.search(rf"(?<![\w-]){flag}(?![\w-])", help_text):
            return flag
    return ""


def run_obelisk_query(js_code: str, use_archive: bool = False) -> object:
    cmd_name = "obelisk-history" if use_archive else "obelisk"
    binary = shutil.which(cmd_name)
    if not binary:
        raise RuntimeError(f"{cmd_name} not found in PATH")
    with tempfile.TemporaryDirectory(prefix="obq_") as td:
        qfile = pathlib.Path(td) / "query.mjs"
        qfile.write_text(js_code, encoding="utf-8")
        cmd = [binary]
        if use_archive and (flag := archive_flag(binary)):
            cmd.append(flag)
        cmd.extend(["--query", str(qfile)])
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        if proc.returncode != 0:
            raise RuntimeError(f"{cmd_name} failed: {error_text(proc.stderr or proc.stdout)}")
        out = proc.stdout.strip()
        idx_obj = out.find("{")
        idx_arr = out.find("[")
        starts = [i for i in (idx_obj, idx_arr) if i >= 0]
        if not starts:
            raise RuntimeError(f"Unexpected output from {cmd_name}")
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
    # A qualified ID from another provider must never open a Pi session.
    clean_id = session_id.removeprefix("pi:")
    if not clean_id or ":" in clean_id:
        return None
    files = sorted(p for p in base.rglob("*.jsonl") if clean_id in p.name and p.is_file())
    exact = [p for p in files if clean_id in (p.name, p.stem)]
    matches = exact or files
    if len(matches) > 1:
        print("Ambiguous Pi session. Specify an exact filename or stem.", file=sys.stderr)
        for path in matches:
            print(f"  - {path.name}", file=sys.stderr)
        raise SystemExit(3)
    return matches[0] if matches else None


def fetch_session_transcript(
    session_id: str, max_chars: int, use_archive: bool, machine: str | None = None
) -> tuple[dict, list[dict]]:
    js = f"""
const sid = {json.dumps(session_id)};
const select = "SELECT id, source, project_path, title, started_at, ended_at FROM sessions";
let candidates = sql(select + " WHERE id = ?", sid);
if (!candidates.length) {{
  const suffix = "%" + sid.replace(/[!%_]/g, c => "!" + c);
  candidates = sql(select + " WHERE id LIKE ? ESCAPE '!' ORDER BY ended_at DESC LIMIT 10", suffix);
}}
if (candidates.length !== 1) return {{ candidates, messages: [] }};
const msgs = sql(
  `SELECT role, content_type, timestamp, text
   FROM messages
   WHERE session_id = ? AND content_type = 'text' AND is_meta = 0 AND visibility = 'visible'
     AND text IS NOT NULL AND LENGTH(TRIM(text)) > 0
   ORDER BY rowid ASC`,
  candidates[0].id
);
return {{ candidates, messages: msgs }};
"""
    raw = run_obelisk_query(js, use_archive=use_archive)
    if not isinstance(raw, dict):
        raise RuntimeError("Unexpected Obelisk session query result")
    # Each archive index runs the query independently. Apply exact-ID
    # precedence again across machines before considering a unique suffix.
    indexes = {"local": raw} if isinstance(raw.get("candidates"), list) else raw
    matches = []
    for label, payload in indexes.items():
        if machine is not None and label != machine:
            continue
        if not isinstance(payload, dict) or not isinstance(payload.get("candidates"), list):
            raise RuntimeError("Incomplete Obelisk session query result")
        for row in payload["candidates"]:
            matches.append(({**row, "_machine": label}, payload["messages"]))
    exact = [entry for entry in matches if entry[0]["id"] == session_id]
    matches = exact or matches
    if not matches:
        return {}, []
    if len(matches) > 1:
        print("Ambiguous session. Specify an exact ID or narrow with --machine <name>.", file=sys.stderr)
        for row, _ in matches:
            title = " ".join((row.get("title") or "").splitlines())
            print(
                f"  - machine={row['_machine']} id={row['id']} source={row.get('source')} "
                f"ended_at={row.get('ended_at')} title={title}", file=sys.stderr
            )
        raise SystemExit(3)
    meta, msgs = matches[0]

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
    if not args.session_id.strip():
        raise RuntimeError("A session ID is required.")
    pi_file = None
    if not args.archive and not args.via_obelisk and args.machine is None:
        pi_file = find_pi_session_file(args.session_id)

    if pi_file is not None:
        source = f"pi:{pi_file.name} (read-only native fork)"
        extra = ["--fork", str(pi_file)]
        user_prompt = (
            "You are answering a read-only audit question from a temporary fork of a past session. "
            "Answer ONLY from this conversation's actual record. Explicitly distinguish confirmed facts "
            "from unverified items or rejected options. Do not claim current repo code still matches.\n\n"
            f"Question: {args.question}"
        )
    else:
        meta, chunks = fetch_session_transcript(
            args.session_id, max_chars=args.max_chars, use_archive=args.archive, machine=args.machine
        )
        if not meta or not chunks:
            print(f"Session {args.session_id!r} not found in obelisk index.", file=sys.stderr)
            return 2

        machine = meta["_machine"]
        trunc_note = " [transcript head+tail truncated]" if chunks[0]["truncated"] else ""
        source = f"{meta.get('id')} ({meta.get('source')} @ {machine}){trunc_note}"
        system_prompt = (
            "You are a read-only historical session auditor. Answer strictly from the provided transcript. "
            "Quote concrete decisions, rejected alternatives, and what was left unverified. "
            "If the transcript does not contain the answer, say so explicitly. Never fabricate."
        )
        extra = ["--system-prompt", system_prompt]
        project_path = pathlib.Path(meta.get("project_path") or "")
        user_prompt = (
            f"Session metadata: id={meta.get('id')}, source={meta.get('source')}, machine={machine}, "
            f"project={project_path.name}, ended={meta.get('ended_at') or meta.get('started_at')}\n\n"
            f"Question: {args.question}\n\n"
            f"=== TRANSCRIPT ===\n{chunks[0]['text']}"
        )
        if project_path.is_absolute() and project_path.name:
            user_prompt = user_prompt.replace(str(project_path), project_path.name)

    model = args.model or detect_default_model()
    pi_bin = shutil.which("pi")
    if not pi_bin:
        raise RuntimeError("`pi` CLI not found in PATH.")
    cmd = [
        pi_bin,
        "-p",
        "--no-session",
        "--no-tools",
        "--no-extensions",
        "--no-context-files",
        "--no-skills",
        "--no-mcp",
        "--model",
        model,
        "--thinking",
        "low",
        *extra,
    ]
    # Pi print mode accepts a piped prompt. Keep questions and transcripts out of argv.
    proc = subprocess.run(
        cmd, input=user_prompt, capture_output=True, text=True, timeout=90 if pi_file else 120
    )
    if proc.returncode != 0:
        print(error_text(proc.stderr or proc.stdout or "Pi failed"), file=sys.stderr)
        return proc.returncode

    print(f"Source: {source}")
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
    p_ask.add_argument("--model", help="Pi provider/model-id. Defaults to ORCA_ASK_SESSION_MODEL or a known fast model.")
    p_ask.add_argument("--max-chars", type=int, default=120000, help="Max transcript characters sent to model.")
    p_ask.add_argument("--archive", dest="archive", action="store_true", help="Read session from archived host.")
    p_ask.add_argument("--machine", help="Only consider this machine label in Obelisk results.")
    p_ask.add_argument("--via-obelisk", action="store_true", help="Force obelisk transcript extraction even for Pi.")
    p_ask.set_defaults(func=cmd_ask)

    args = parser.parse_args()
    try:
        return args.func(args)
    except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as exc:
        print(error_text(f"Error: {exc}"), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
