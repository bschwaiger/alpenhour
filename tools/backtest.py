#!/usr/bin/env python3
"""Score the road ratings against documented past closures.

Run: .venv/bin/python tools/backtest.py tools/storms.json [cache folder]

tools/storms.json lists the storms, with closure times as reported by the linked news pages.

Weather is the archived NOAA HRRR one-hour forecast, so this tests the rating rules with
near-perfect weather, not the skill of a forecast made a day ahead.
"""
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import update as U  # noqa: E402

FIELDS = ["gust", "tground", "asnow", "apcp"]
# The stretch of each highway that actually closes over the crest.
PASSES = {"I-80": ("truckee", lambda lon, lat: -120.80 <= lon <= -120.20),
          "US-50": ("south", lambda lon, lat: -120.35 <= lon <= -119.95 and lat < 38.95)}


def hours_between(start, end):
    t = start.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    while t <= end:
        yield t
        t += timedelta(hours=1)


def load(episode):
    """Hourly pass series {road: [(time, [(snow in, ground F, gust mph, wet)] per point)]}."""
    start, end = (datetime.fromisoformat(episode[k]) for k in ("window_start", "window_end"))
    hours = list(hours_between(start, end))
    early = list(hours_between(hours[0] - timedelta(hours=36), hours[0] - timedelta(hours=1)))

    def one(job):
        t, variables = job
        try:
            return U.hrrr(t - timedelta(hours=1), 1, variables)
        except Exception as e:  # a gap in the archive is reported, not filled
            print("  missing", t.isoformat(), e)
            return None
    U.hrrr(hours[0] - timedelta(hours=1), 1, FIELDS)  # sets the region before threads start
    with ThreadPoolExecutor(8) as pool:
        frames = list(pool.map(one, [(t, FIELDS) for t in hours]))
        past = list(pool.map(one, [(t, U.PAST_VARS) for t in early]))
    first = next(f for f in frames if f)
    lat, lon = first["_lat"], first["_lon"]
    routes = U.sample_routes()
    out = {}
    for road, (rid, inside) in PASSES.items():
        cells = sorted({int(np.argmin(((lon - x) * .78) ** 2 + (lat - y) ** 2))
                        for x, y, *_ in routes[rid]["picked"] if inside(x, y)})
        apcp = [np.array([f["apcp"][c] for c in cells]) if f else np.zeros(len(cells)) for f in past + frames]
        series = []
        for i, f in enumerate(frames):
            recent = np.max(apcp[max(0, len(past) + i - 36):len(past) + i + 1], axis=0)
            series.append([(float(f["asnow"][c]) * 39.37, float(f["tground"][c] - 273.15) * 1.8 + 32,
                            float(f["gust"][c]) * 2.237, bool(recent[k] >= .25)) if f else (0, 40, 0, False)
                           for k, c in enumerate(cells)])
        earlier = [[float(f["asnow"][c]) * 39.37 if f else 0 for f in past] for c in cells]
        out[road] = list(zip(hours, series)), earlier
    return out


def levels(series, earlier, rate):
    """Worst level over the pass for every hour."""
    per_point = []
    for k in range(len(series[0][1])):
        snow, ground, gust, wet = zip(*(hour[1][k] for hour in series))
        per_point.append(rate(list(snow), [round(g) for g in ground], list(gust), list(wet), earlier[k]))
    return [max(col) for col in zip(*per_point)]


def truth(episode, road, t):
    """'closed' or 'open' for the hour starting at t, or None where the record does not say."""
    closed = unknown = False
    for c in episode["roads"].get(road, {}).get("closures", []):
        start, to = c.get("from") or c.get("closed_by"), c.get("to")
        a = datetime.fromisoformat(start) if start else None
        b = datetime.fromisoformat(to) if to else None
        cause = (c.get("cause") or "unclear").lower()
        weather = any(w in cause for w in ("weather", "condition", "snow", "spin", "avalanche", "whiteout", "visib"))
        mid = t + timedelta(minutes=30)
        if a is None:                       # only the reopening was reported
            unknown |= b is None or mid < b
            continue
        if not c.get("from"):               # "already closed by": the onset lies some hours earlier
            unknown |= a - timedelta(hours=12) <= mid < a
        if b is None:                       # reopening never found: unknown from the closure on
            unknown |= mid >= a
        elif a <= mid < b:
            if weather and not c.get("brief"):
                closed = True
            else:
                unknown = True
    return "closed" if closed else None if unknown else "open"


def score(data, episodes, rate):
    """Hour counts and caught closures over the given episodes."""
    n = {"hit": 0, "miss": 0, "false": 0, "quiet": 0, "closures": 0, "caught": 0, "severe": 0, "chain_roads": 0, "chain_seen": 0}
    for e in episodes:
        for road, (series, earlier) in data[e["id"]].items():
            lv = levels(series, earlier, rate)
            if e["roads"].get(road, {}).get("chain_control_only"):
                n["chain_roads"] += 1
                n["chain_seen"] += max(lv) >= 2
            real = [truth(e, road, t) for t, _ in series]
            for level, r in zip(lv, real):
                if r:
                    n["hit" if r == "closed" and level == 3 else "miss" if r == "closed" else
                      "false" if level == 3 else "quiet"] += 1
                    n["severe"] += r == "closed" and level < 2
            runs, run = [], []
            for level, r in zip(lv, real):
                if r == "closed":
                    run.append(level)
                elif run:
                    runs.append(run)
                    run = []
            runs += [run] if run else []
            n["closures"] += len(runs)
            n["caught"] += sum(3 in r for r in runs)
    return n


def summary(n):
    found = n["hit"] / max(1, n["hit"] + n["miss"])
    right = n["hit"] / max(1, n["hit"] + n["false"])
    return (f"closures caught {n['caught']}/{n['closures']}; closed hours flagged {n['hit']}/{n['hit'] + n['miss']} "
            f"({found:.0%}); flagged hours that were closed {right:.0%}; false-alarm hours {n['false']}; "
            f"closed hours rated below chains {n['severe']}; chain-only roads flagged {n['chain_seen']}/{n['chain_roads']}")


def main():
    episodes = json.loads(Path(sys.argv[1]).read_text())
    if len(sys.argv) > 2:
        U.CACHE = Path(sys.argv[2])
    data = {}
    for e in episodes:
        print(e["id"], e["window_start"], "to", e["window_end"])
        data[e["id"]] = load(e)
    print("\ncurrent rules:", summary(score(data, episodes, U.rate)))
    for e in episodes:
        print(f"  {e['id']}: {summary(score(data, [e], U.rate))}")
    return data, episodes


if __name__ == "__main__":
    main()
