#!/usr/bin/env python3
"""Fail the publishing run, after the site is up, if a road feed broke. GitHub then tells the owner."""
import json
import sys
from pathlib import Path

live = json.loads((Path(__file__).resolve().parent.parent / "app" / "data" / "live.json").read_text())
SAFETY = {"chains", "closures", "signs", "outlook"}
broken = sorted(SAFETY & set(live["missing"]))
other = sorted(set(live["missing"]) - SAFETY)
if other:  # flaky and not safety-relevant: a warning on the run, no alarm
    print("::warning::feeds not available:", ", ".join(other))
if broken:
    print("::error::road feeds not available:", ", ".join(broken))
if live.get("unknown"):
    print("::error::unrecognized chain status:", ", ".join(live["unknown"]))
sys.exit(1 if broken or live.get("unknown") else 0)
