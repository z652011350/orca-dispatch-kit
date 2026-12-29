#!/usr/bin/env python3
"""Read the local Dispatch Watchtower routing table without launching an agent."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path


DEFAULT_PATH = "~/.config/orca-dispatch-kit/routing.json"
AGENTS = ("antigravity", "codex", "pi", "claude")
EFFORTS = ("low", "medium", "high", "xhigh", "ultra", "max")
TIERS = ("T0", "T1", "T2", "T3", "T4")
MODEL = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._:+/-]{0,199}")


def slot(tiers, primary, fallback):
    def route(agent, effort):
        return {"agent": agent, "model": "", "effort": effort}

    return {
        "enabled": True,
        "tiers": list(tiers),
        "primary": route(*primary),
        "fallback": route(*fallback),
        "notes": "",
    }


# Keep this fallback usable when the skill is installed without the plugin.
DEFAULTS = {
    "S1": slot(TIERS, ("antigravity", "high"), ("codex", "high")),
    "S2": slot(["T1", "T2", "T3"], ("codex", "high"), ("pi", "high")),
    "S3": slot(["T0", "T4"], ("pi", "low"), ("antigravity", "low")),
    "S4": slot(["T2", "T3"], ("antigravity", "xhigh"), ("codex", "high")),
    "S5": slot(["T0", "T1", "T2"], ("antigravity", "medium"), ("codex", "medium")),
}


def valid_route(route: object) -> bool:
    return (
        isinstance(route, dict)
        and route.keys() == {"agent", "model", "effort"}
        and route["agent"] in AGENTS
        and route["effort"] in EFFORTS
        and isinstance(route["model"], str)
        and (not route["model"] or MODEL.fullmatch(route["model"]) is not None)
    )


def valid_slot(value: object) -> bool:
    if not isinstance(value, dict) or value.keys() != DEFAULTS["S1"].keys():
        return False
    tiers, notes = value["tiers"], value["notes"]
    return (
        isinstance(value["enabled"], bool)
        and isinstance(tiers, list)
        and 1 <= len(tiers) <= len(TIERS)
        and all(t in TIERS for t in tiers)
        and len(set(tiers)) == len(tiers)
        and valid_route(value["primary"])
        and valid_route(value["fallback"])
        and isinstance(notes, str)
        and len(notes) <= 500
        and not re.search(r"[\x00-\x08\x0b-\x1f\ud800-\udfff]", notes)
    )


def load_config() -> dict:
    path = Path(os.environ.get("ORCA_ROUTING_CONFIG") or DEFAULT_PATH).expanduser()
    try:
        if path.stat().st_size > 128 * 1024:
            raise ValueError("Routing file too large")
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return {"version": 1, "slots": DEFAULTS}
    if not (
        isinstance(data, dict)
        and data.keys() == {"version", "slots"}
        and type(data["version"]) in (int, float)
        and data["version"] == 1
        and isinstance(data["slots"], dict)
        and data["slots"].keys() == DEFAULTS.keys()
        and all(valid_slot(item) for item in data["slots"].values())
    ):
        raise ValueError("Invalid routing configuration")
    return data


def print_table(slots: dict) -> None:
    def describe(route):
        model = route["model"] or "(default)"
        return f"{route['agent']} · {model} · {route['effort']}"

    rows = [("Slot", "Enabled", "Tiers", "Primary", "Fallback", "Notes")]
    for key, item in slots.items():
        rows.append(
            (
                key,
                "yes" if item["enabled"] else "no",
                ",".join(item["tiers"]),
                describe(item["primary"]),
                describe(item["fallback"]),
                " ".join(item["notes"].split()),
            )
        )
    widths = [max(map(len, column)) for column in zip(*rows)]
    for row in rows:
        print("  ".join(cell.ljust(width) for cell, width in zip(row, widths)).rstrip())


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--slot", choices=DEFAULTS, help="Show only this capability slot")
    parser.add_argument("--json", action="store_true", help="Print the configuration or selected slot as JSON")
    args = parser.parse_args()
    try:
        config = load_config()
    except (OSError, ValueError, RuntimeError):
        print("Cannot read routing configuration. Check the file and version 1 schema.", file=sys.stderr)
        return 1
    slots = config["slots"]
    if args.json:
        print(json.dumps(slots[args.slot] if args.slot else config, ensure_ascii=False, indent=2))
    else:
        print_table({key: slots[key] for key in ([args.slot] if args.slot else DEFAULTS)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
