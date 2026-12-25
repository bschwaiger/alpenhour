#!/usr/bin/env python3
"""Append this hour's ratings, road reports and speeds to the history, to check the rules later.

Run: python tools/record.py live.json history-folder
One JSON line per hour in history-folder/YYYY-MM.jsonl. No incidents and no sign texts.
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

live = json.loads(Path(sys.argv[1]).read_text())
made = datetime.fromtimestamp(live["generated"], timezone.utc)
file = Path(sys.argv[2]) / f"{made:%Y-%m}.jsonl"
hour = f"{made:%Y-%m-%dT%H}"
if file.exists() and any(line.startswith('{"hour":"' + hour) for line in file.read_text().splitlines()):
    sys.exit(0)  # this hour is already recorded

record = {
    "hour": hour,
    "generated": live["generated"],
    "first": live["hours"][0],
    # per route: the worst rating along it, one digit for each forecast hour
    "ratings": {route: "".join(max(live["points"][s[0]]["lv"][i] for s in v["s"]) for i in range(len(live["hours"])))
                for route, v in live["routes"].items()},
    "chains": [[c["hw"], c["dir"], c["status"], c["name"]] for c in live["chains"]],
    "closures": [[c["hw"], c["name"]] for c in live["closures"]],
    "speeds": {route: v.get("sp") for route, v in live["routes"].items()},
    "delay": {route: v.get("delay") for route, v in live["routes"].items()},
    "missing": live["missing"],
}
file.parent.mkdir(parents=True, exist_ok=True)
with file.open("a") as out:
    out.write(json.dumps(record, separators=(",", ":")) + "\n")
print("recorded", hour)
