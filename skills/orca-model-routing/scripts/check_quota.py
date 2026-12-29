#!/usr/bin/env python3
"""Zero-LLM-cost quota & channel readiness probe for Antigravity, Codex, and Pi providers."""

from __future__ import annotations

import argparse
import json
import pathlib
import select
import shutil
import subprocess
import time
import urllib.request
from datetime import datetime, timezone


def fmt_span(mins: int | None) -> str:
    if not mins:
        return "window"
    if mins == 10080:
        return "week"
    if mins % 1440 == 0:
        return f"{mins // 1440}d"
    if mins % 60 == 0:
        return f"{mins // 60}h"
    return f"{mins}m"


def check_agy() -> dict:
    binary = shutil.which("agy")
    if not binary:
        return {"agent": "antigravity", "ok": False, "error": "agy not found in PATH"}
    try:
        proc = subprocess.run([binary, "usage"], capture_output=True, text=True, timeout=15)
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout).strip().splitlines()[:1]
            return {"agent": "antigravity", "ok": False, "error": err[0] if err else f"exit {proc.returncode}"}
        windows = []
        for line in proc.stdout.splitlines():
            parts = line.split("\t")
            if len(parts) < 3:
                continue
            group, name, left = parts[0].strip(), parts[1].strip(), parts[2].strip()
            resets = parts[3].strip() if len(parts) > 3 else None
            if left.endswith("%"):
                try:
                    pct = float(left[:-1])
                except ValueError:
                    continue
                short_name = name.replace(" Limit Remaining", "").replace(" Remaining", "")
                windows.append({
                    "name": f"{group} · {short_name}",
                    "leftPercent": pct,
                    "resetsAt": resets or None,
                    "low": pct < 15,
                })
        return {"agent": "antigravity", "ok": True, "windows": windows}
    except Exception as exc:
        return {"agent": "antigravity", "ok": False, "error": str(exc)}


def _stop_codex(proc: subprocess.Popen) -> str:
    proc.terminate()
    try:
        _, stderr = proc.communicate(timeout=2)
    except subprocess.TimeoutExpired:
        proc.kill()
        try:
            _, stderr = proc.communicate(timeout=2)
        except subprocess.TimeoutExpired:
            # A descendant may still hold a pipe open after the server exits.
            proc.poll()
            for pipe in (proc.stdout, proc.stderr):
                if pipe:
                    pipe.close()
            return ""
    return stderr or ""


def check_codex() -> dict:
    binary = shutil.which("codex")
    if not binary:
        return {"agent": "codex", "ok": False, "error": "codex not found in PATH"}

    try:
        proc = subprocess.Popen(
            [binary, "app-server"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            bufsize=1,
        )
    except Exception as exc:
        return {"agent": "codex", "ok": False, "error": str(exc)}

    result_payload = None
    err_msg = None
    try:
        assert proc.stdin and proc.stdout
        init_req = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"clientInfo": {"name": "orca-quota-probe", "version": "1.0"}},
        }
        proc.stdin.write(json.dumps(init_req) + "\n")
        proc.stdin.flush()

        rate_req_sent = False
        deadline = time.monotonic() + 12.0

        while time.monotonic() < deadline:
            rlist, _, _ = select.select([proc.stdout], [], [], 0.5)
            if not rlist:
                if proc.poll() is not None:
                    break
                continue
            line = proc.stdout.readline()
            if not line:
                break
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if msg.get("id") == 1 and not rate_req_sent:
                if "error" in msg:
                    err_msg = str(msg["error"])
                    break
                proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "initialized", "params": {}}) + "\n")
                proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read", "params": {}}) + "\n")
                proc.stdin.flush()
                rate_req_sent = True
            elif msg.get("id") == 2:
                if "error" in msg:
                    err_msg = str(msg["error"])
                else:
                    result_payload = msg.get("result")
                break

    except BrokenPipeError:
        # An early exit may close stdin before the second request is sent.
        pass
    finally:
        stderr = _stop_codex(proc)

    if err_msg:
        return {"agent": "codex", "ok": False, "error": err_msg}
    if not result_payload:
        stderr_tail = stderr.strip().splitlines()[:1]
        return {"agent": "codex", "ok": False, "error": stderr_tail[0] if stderr_tail else "timeout reading account/rateLimits/read"}

    windows = []
    by_id = result_payload.get("rateLimitsByLimitId") or {}
    entries = list(by_id.items()) if by_id else [("codex", result_payload.get("rateLimits") or {})]
    for lid, lim in entries:
        if not isinstance(lim, dict):
            continue
        label_prefix = "" if lid == "codex" else f"{lim.get('limitName') or lid} · "
        for slot in ("primary", "secondary"):
            w = lim.get(slot)
            if not isinstance(w, dict) or "usedPercent" not in w:
                continue
            left = round(100.0 - float(w["usedPercent"]), 1)
            resets_ts = w.get("resetsAt")
            resets_iso = (
                datetime.fromtimestamp(resets_ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                if isinstance(resets_ts, (int, float))
                else None
            )
            windows.append({
                "name": f"{label_prefix}{fmt_span(w.get('windowDurationMins'))}",
                "leftPercent": left,
                "resetsAt": resets_iso,
                "low": left < 15,
            })
    return {"agent": "codex", "ok": True, "windows": windows}


def check_pi_providers(probe_remote: bool, target_provider: str | None = None) -> list[dict]:
    cfg_path = pathlib.Path.home() / ".pi/agent/models.json"
    if not cfg_path.exists():
        return [{"agent": "pi", "ok": False, "error": "~/.pi/agent/models.json not found"}]
    try:
        data = json.loads(cfg_path.read_text(encoding="utf-8"))
        providers = data.get("providers") or {}
        if target_provider:
            if target_provider not in providers:
                return [{"agent": f"pi ({target_provider})", "ok": False, "error": f"provider {target_provider} not configured"}]
            items = [(target_provider, providers[target_provider])]
        else:
            items = list(providers.items())
        if not items:
            return [{"agent": "pi", "ok": False, "error": "no providers configured in models.json"}]

        results = []
        for pname, pcfg in items:
            models = pcfg.get("models") or []
            non_claude = [m["id"] for m in models if not m.get("id", "").lower().startswith("claude")]
            info: dict = {
                "agent": f"pi ({pname})",
                "ok": True,
                "localModelsTotal": len(models),
                "localNonClaude": len(non_claude),
                "keyConfigured": bool(pcfg.get("apiKey")),
            }
            if probe_remote:
                base_url = (pcfg.get("baseUrl") or "").rstrip("/")
                api_key = pcfg.get("apiKey") or ""
                if not base_url:
                    info["ok"] = False
                    info["remoteError"] = "missing baseUrl"
                else:
                    req = urllib.request.Request(
                        f"{base_url}/models",
                        headers={"Authorization": f"Bearer {api_key}", "User-Agent": "orca-quota-probe/1.0"},
                    )
                    t0 = time.time()
                    try:
                        with urllib.request.urlopen(req, timeout=10) as resp:
                            payload = json.loads(resp.read().decode("utf-8"))
                            remote_list = payload.get("data", payload) if isinstance(payload, dict) else payload
                            info["remoteModelsTotal"] = len(remote_list)
                            info["remoteLatencyMs"] = int((time.time() - t0) * 1000)
                    except Exception as exc:
                        info["ok"] = False
                        info["remoteError"] = str(exc)
            results.append(info)
        return results
    except Exception as exc:
        return [{"agent": "pi", "ok": False, "error": str(exc)}]


def main() -> int:
    parser = argparse.ArgumentParser(description="Zero-cost quota & readiness probe for Orca routing.")
    parser.add_argument("--probe-pi", dest="probe_pi", action="store_true", help="Also run GET /v1/models against configured Pi providers.")
    parser.add_argument("--provider", default=None, help="Limit Pi check to a single provider name.")
    parser.add_argument("--json", action="store_true", help="Emit JSON output.")
    args = parser.parse_args()

    channels = [check_agy(), check_codex(), *check_pi_providers(probe_remote=args.probe_pi, target_provider=args.provider)]
    report = {
        "checkedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "channels": channels,
    }

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0

    print(f"Quota & Channel Probe ({report['checkedAt']})")
    print("-" * 64)
    for ch in report["channels"]:
        name = ch["agent"]
        if not ch.get("ok"):
            print(f"[WARN] {name}: {ch.get('error') or ch.get('remoteError')}")
            continue
        if "windows" in ch:
            print(f"[OK]   {name}:")
            for w in ch["windows"]:
                flag = "  <-- LOW (<15%)" if w.get("low") else ""
                reset = f" (resets {w['resetsAt']})" if w.get("resetsAt") else ""
                print(f"         - {w['name']}: {w['leftPercent']}% left{reset}{flag}")
        else:
            extra = f", remote={ch['remoteModelsTotal']} ({ch['remoteLatencyMs']}ms)" if "remoteModelsTotal" in ch else ""
            print(f"[OK]   {name}: {ch['localModelsTotal']} local models ({ch['localNonClaude']} non-Claude){extra}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
