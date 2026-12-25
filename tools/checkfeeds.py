#!/usr/bin/env python3
"""Flag a broken road feed after the site is up; a red run makes GitHub tell the owner."""
import json
import sys
from datetime import datetime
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
# GitHub mails every red run, so a fault that persists turns only the first run of each hour red.
sys.exit(1 if (broken or live.get("unknown")) and datetime.now().minute < 5 else 0)
