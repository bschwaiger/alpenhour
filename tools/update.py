#!/usr/bin/env python3
"""Refresh app/data/live.json and radar.json from public sources.

Run: .venv/bin/python tools/update.py
Weather: NOAA HRRR, open copy on AWS. Week outlook and alerts: api.weather.gov.
Roads: Caltrans CWWP2 (districts 3 and 10) and the CHP incident feed.
Only road facts are kept: no incident notes, no free text about people.
"""
import json
import math
import re
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import eccodes
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "app" / "data"
CACHE = ROOT / ".cache"
UA = {"User-Agent": "alpenhour/0.1 (road conditions map)"}
HOURS = 48
GEO = json.loads((DATA / "geo.json").read_text())
W, S, E, N = GEO["bounds"]


def get(url, tries=4, headers=None):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={**UA, **(headers or {})}), timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise
            err = e
        except Exception as e:
            err = e
        time.sleep(3 * (i + 1))
    raise err


def km(lon1, lat1, lon2, lat2):
    x = (lon2 - lon1) * math.cos(math.radians((lat1 + lat2) / 2))
    return 111.32 * math.hypot(x, lat2 - lat1)


# ------------------------------------------------------------------ HRRR
# NOAA's open copy on AWS: read the index, then only the fields needed.

AWS = "https://noaa-hrrr-bdp-pds.s3.amazonaws.com"
FIELDS = {"refc": ("REFC", "entire atmosphere"), "gust": ("GUST", "surface"), "tground": ("TMP", "surface"),
          "t2m": ("TMP", "2 m above ground"), "asnow": ("ASNOW", "surface"), "apcp": ("APCP", "surface"),
          "csnow": ("CSNOW", "surface"), "cicep": ("CICEP", "surface"), "cfrzr": ("CFRZR", "surface"),
          "crain": ("CRAIN", "surface")}
ALL_VARS = list(FIELDS)
PAST_VARS = ["apcp", "asnow"]
_region = {}


def url_of(cycle, fh):
    return f"{AWS}/hrrr.{cycle:%Y%m%d}/conus/hrrr.t{cycle:%H}z.wrfsfcf{fh:02d}.grib2"


def fetch_range(url, start, end):
    return get(url, headers={"Range": f"bytes={start}-{end}"})


def decode(raw):
    g = eccodes.codes_new_from_message(raw)
    try:
        if "idx" not in _region:
            lat = eccodes.codes_get_array(g, "latitudes")
            lon = (eccodes.codes_get_array(g, "longitudes") + 180) % 360 - 180
            m = (lat > S - .08) & (lat < N + .08) & (lon > W - .08) & (lon < E + .08)
            _region.update(idx=np.where(m)[0], lat=lat[m], lon=lon[m])
        return eccodes.codes_get_values(g)[_region["idx"]].astype(np.float32)
    finally:
        eccodes.codes_release(g)


def hrrr(cycle, fh, variables):
    """Wanted fields of one model file as {name: values in our region}. Cached."""
    CACHE.mkdir(exist_ok=True)
    path = CACHE / f"{cycle:%Y%m%d%H}_{fh:02d}_{len(variables)}_{W}{S}{E}{N}.npz"
    if path.exists():
        d = dict(np.load(path))
        _region.setdefault("lat", d["_lat"])
        _region.setdefault("lon", d["_lon"])
        return d
    url = url_of(cycle, fh)
    lines = [l.split(":") for l in get(url + ".idx").decode().splitlines()]
    out = {}
    for name in variables:
        var, level = FIELDS[name]
        want = f"{fh - 1}-{fh} hour acc" if name == "apcp" else None
        for i, l in enumerate(lines):
            if l[3] != var or l[4] != level or (want and not l[5].startswith(want)):
                continue
            if name == "asnow" and not l[5].startswith(("0-", )):
                continue
            end = int(lines[i + 1][1]) - 1 if i + 1 < len(lines) else ""
            out[name] = decode(fetch_range(url, int(l[1]), end))
            break
    if "asnow" in variables and fh == 0:
        out["asnow"] = np.zeros_like(next(iter(out.values())))
    missing = [v for v in variables if v not in out]
    if missing:
        raise ValueError(f"{cycle:%HZ} f{fh:02d} lacks {missing}")
    out["_lat"], out["_lon"] = _region["lat"], _region["lon"]
    np.savez_compressed(path, **out)
    return out


def exists(cycle, last):
    """Is every forecast hour up to `last` published? NOAA does not upload them in order."""
    prefix = f"hrrr.{cycle:%Y%m%d}/conus/hrrr.t{cycle:%H}z.wrfsfcf"
    try:
        listing = get(f"{AWS}/?list-type=2&prefix={prefix}", tries=2).decode()
    except Exception:
        return False
    published = set(re.findall(r"wrfsfcf(\d\d)\.grib2\.idx<", listing))
    return all(f"{fh:02d}" in published for fh in range(last + 1))


def pick_cycles(now):
    top = now.replace(minute=0, second=0, microsecond=0)
    fresh = next(c for c in (top - timedelta(hours=i) for i in range(1, 8)) if exists(c, 18))
    long = next(c for c in (top - timedelta(hours=i) for i in range(1, 19))
                if c.hour % 6 == 0 and exists(c, 48))
    return fresh, long


def load_weather(now):
    top = now.replace(minute=0, second=0, microsecond=0)
    fresh, long = pick_cycles(now)
    print("HRRR runs:", f"{fresh:%d %HZ}", "and", f"{long:%d %HZ}")
    plan = []
    for i in range(HOURS):
        t = top + timedelta(hours=i)
        for cycle, limit in ((fresh, 18), (long, 48)):
            fh = int((t - cycle).total_seconds() // 3600)
            if 1 <= fh <= limit:
                plan.append((t, cycle, fh))
                break
    old = [top - timedelta(hours=i) for i in range(36, 0, -1)]
    jobs = {(c, fh) for _, c, fh in plan} | {(c, fh - 1) for _, c, fh in plan if fh > 1}
    hrrr(plan[0][1], plan[0][2], ALL_VARS)  # sets the region before threads start
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(lambda j: hrrr(j[0], j[1], ALL_VARS), jobs))
        past = list(pool.map(lambda t: hrrr(t - timedelta(hours=1), 1, PAST_VARS), old))
    hours, frames = [], []
    for t, cycle, fh in plan:
        d = hrrr(cycle, fh, ALL_VARS)
        prev = hrrr(cycle, fh - 1, ALL_VARS)["asnow"] if fh > 1 else 0
        d["snow_in"] = np.clip(d["asnow"] - prev, 0, None) * 39.37
        hours.append(t)
        frames.append(d)
    return hours, frames, past, [fresh, long]


def radar(hours, frames):
    """Regular lat/lon grid, one character per cell and hour.
    '.' dry, a-d snow (light to heavy), A-D rain, x freezing rain or sleet."""
    step = 0.035
    cols, rows = int((E - W) / step), int((N - S) / step)
    lat, lon = frames[0]["_lat"], frames[0]["_lon"]
    k = math.cos(math.radians(38.6))
    idx = np.empty(rows * cols, int)
    for r in range(rows):
        la = N - (r + .5) * step
        near = np.where(np.abs(lat - la) < .07)[0]
        for c in range(cols):
            lo = W + (c + .5) * step
            idx[r * cols + c] = near[np.argmin(((lon[near] - lo) * k) ** 2 + (lat[near] - la) ** 2)]
    out = []
    for f in frames:
        z = f["refc"][idx]
        level = np.digitize(z, [10, 22, 32, 42])
        cold = f["t2m"][idx] <= 274.3
        snow = (f["csnow"][idx] > 0) | (cold & (f["crain"][idx] == 0))
        mix = (f["cfrzr"][idx] > 0) | (f["cicep"][idx] > 0)
        chars = np.full(rows * cols, ".")
        for n in range(1, 5):
            m = level == n
            chars[m & snow] = "abcd"[n - 1]
            chars[m & ~snow] = "ABCD"[n - 1]
        chars[(level > 0) & mix] = "x"
        out.append("".join(chars))
    return {"w": cols, "h": rows, "frames": out}


# ------------------------------------------------------------------ routes

def sample_routes():
    """Points about every 5 km along each route."""
    out = {}
    for r in GEO["routes"]:
        pts, along, samples = r["pts"], 0.0, []
        for (x1, y1, f1), (x2, y2, f2) in zip(pts, pts[1:]):
            d = km(x1, y1, x2, y2)
            n = max(1, int(math.ceil(d)))
            for i in range(n):
                t = i / n
                samples.append((x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, f1 + (f2 - f1) * t, along + d * t))
            along += d
        picked, last = [], -99
        for s in samples:
            if s[3] - last >= 5:
                picked.append(s)
                last = s[3]
        picked.append((pts[-1][0], pts[-1][1], 1.0, along))
        out[r["id"]] = {"dense": samples, "picked": picked}
    for rid, r in list(out.items()):  # the drive back: same road, other direction
        out[rid + BACK] = {k: [(x, y, 1 - f, along - a) for x, y, f, a in reversed(r[k])] for k in r}
    return out


BACK = "~back"
OPPOSITE = {"E": "W", "W": "E", "N": "S", "S": "N", "East": "West", "West": "East"}


def fits(rid, direction, up):
    """Is traffic in `direction` going the way route `rid` goes? `up` is the direction on the way to Tahoe."""
    want = OPPOSITE[up] if rid.endswith(BACK) else up
    return direction not in OPPOSITE or direction == want


def rate(snow, ground, gust, wet, earlier=()):
    """Fixed rules. 0 nothing flagged, 1 slick, 2 chains likely, 3 closure risk.
    snow is inches per forecast hour, earlier the hourly inches before the first of them.
    The closure thresholds were set on past storms with tools/backtest.py."""
    history = list(earlier)[-35:]
    full, k, out = history + list(snow), len(history), []
    for i, s in enumerate(snow):
        acc6, acc24 = sum(full[max(0, k + i - 5):k + i + 1]), sum(full[max(0, k + i - 23):k + i + 1])
        cold = ground[i] <= 34
        if acc24 >= 20 or (s >= 1.5 and cold) or (gust[i] >= 40 and s >= 1):
            out.append(3)
        elif (s >= .5 and cold) or (acc6 >= 4 and ground[i] <= 36):
            out.append(2)
        elif (s >= .1) or (ground[i] <= 32 and wet[i]):
            out.append(1)
        else:
            out.append(0)
    return out


def route_weather(frames, past, routes):
    lat, lon = frames[0]["_lat"], frames[0]["_lon"]
    k = math.cos(math.radians(38.6))
    ids, points, per_route = {}, [], {}
    for rid, r in routes.items():
        seq = []
        for x, y, frac, _ in r["picked"]:
            g = int(np.argmin(((lon - x) * k) ** 2 + (lat - y) ** 2))
            if g not in ids:
                ids[g] = len(points)
                snow = [round(float(f["snow_in"][g]), 2) for f in frames]
                ground = [round(float(f["tground"][g] - 273.15) * 1.8 + 32) for f in frames]
                gust = [round(float(f["gust"][g]) * 2.237) for f in frames]
                # wet: any measurable precipitation in this hour or the 36 before it (refreezes through the next night)
                series = [float(p["apcp"][g]) for p in past] + [float(f["apcp"][g]) for f in frames]
                earlier = [float(p["asnow"][g]) * 39.37 for p in past]
                wet = [any(v >= .25 for v in series[max(0, len(past) + i - 36):len(past) + i + 1])
                       for i in range(len(frames))]
                points.append({"lv": "".join(map(str, rate(snow, ground, gust, wet, earlier))),
                               "sn": [round(s, 1) for s in snow], "tg": ground, "gu": gust})
            seq.append([ids[g], round(frac, 4), round(x, 4), round(y, 4)])
        per_route[rid] = {"s": seq, "cc": [], "ice": []}
    return points, per_route


# ------------------------------------------------------------------ roads

def along_route(routes, lon, lat, limit=1.2):
    """[(route id, time fraction)] for routes passing within `limit` km."""
    hits = []
    for rid, r in routes.items():
        best = min(r["dense"], key=lambda s: (s[0] - lon) ** 2 * .61 + (s[1] - lat) ** 2)
        if km(best[0], best[1], lon, lat) <= limit:
            hits.append((rid, best[2]))
    return hits


def caltrans(kind, code, district):
    url = f"https://cwwp2.dot.ca.gov/data/d{district}/{kind}/{code}StatusD{district:02d}.json"
    return json.loads(get(url))["data"]


def highway(name):
    return {"I-80": "I-80", "US-50": "US-50", "SR-88": "SR-88", "SR-89": "SR-89", "SR-267": "SR-267",
            "SR-28": "SR-28", "SR-4": "SR-4"}.get(name)


# Chain-feed values: truck-only rules are ignored, known car rules are read, anything else is shown and reported.
CC_IGNORE = ("R-0", "MAX", "TTSD", "TS", "")
CC_KNOWN = ("R-1", "R-2", "R-3", "HT", "RC", "ROAD CLOSED")
UNKNOWN = set()


def chain_control(routes, per_route):
    out, spans, ok = [], {}, False
    for district in (3, 10):
        for row in caltrans("cc", "cc", district):
            cc = row["cc"]
            loc = cc["location"]
            hw = highway(loc.get("route"))
            status = cc["statusData"]["status"]
            if not hw or cc.get("inService") != "true":
                continue
            ok = True
            if status in CC_IGNORE:
                continue  # MAX, TTSD and similar are truck-only rules
            if status not in CC_KNOWN:
                UNKNOWN.add(status)
                print("UNKNOWN chain status", repr(status), hw, loc.get("locationName"))
            lon, lat = float(loc["longitude"]), float(loc["latitude"])
            hits = along_route(routes, lon, lat)
            if status == "ROAD CLOSED":  # a gate at the far end of a drive closes the road beyond it, not the drive
                hits = [h for h in hits if .005 < h[1] < .995]
            if hw in ("I-80", "US-50"):  # the two freeways post each direction separately
                hits = [h for h in hits if fits(h[0], loc["direction"], "East")]
            if not hits:
                continue
            out.append({"hw": hw, "name": loc["locationName"], "dir": loc["direction"], "status": status,
                        "lon": round(lon, 4), "lat": round(lat, 4), "r": sorted({h[0] for h in hits})})
            for rid, frac in hits:
                spans.setdefault((rid, hw, 3 if status in ("HT", "RC", "ROAD CLOSED") else 2), []).append(frac)
    if not ok:
        raise ValueError("no chain control records")
    for (rid, _, level), fr in spans.items():
        per_route[rid]["cc"].append([round(min(fr) - .005, 4), round(max(fr) + .005, 4), level])
    return out


def closures(routes):
    now, out, seen = time.time(), [], set()
    for district in (3, 10):
        for row in caltrans("lcs", "lcs", district):
            c, loc = row["lcs"]["closure"], row["lcs"]["location"]
            b, t = loc["begin"], c["closureTimestamp"]
            # every full closure counts unless it is clearly only a ramp or a stopping place
            if c.get("typeOfClosure") != "Full" or re.search(r"Ramp|Rest Area|Vista|Scale|Park", c.get("facility") or ""):
                continue
            try:
                if not int(t["closureStartEpoch"]) <= now <= int(t["closureEndEpoch"]):
                    continue
                lon, lat = float(b["beginLongitude"]), float(b["beginLatitude"])
            except (KeyError, ValueError):
                continue
            hits = [h for h in along_route(routes, lon, lat, .3) if .005 < h[1] < .995]
            if hits and (b.get("beginRoute"), b.get("beginLocationName")) not in seen:
                seen.add((b.get("beginRoute"), b.get("beginLocationName")))
                out.append({"hw": b.get("beginRoute"), "name": b.get("beginLocationName"),
                            "lon": round(lon, 4), "lat": round(lat, 4), "r": sorted({h[0] for h in hits})})
    return out


# Signs also carry Amber and Silver Alerts with plate numbers: keep road messages only.
SIGN_OK = re.compile(r"MIN|CHAIN|CLOSED|SNOW|\bICE|ICY|SPIN|DELAY|LANE|WIND|FOG|ROAD|SLOW|TRUCK|AHEAD")
SIGN_NO = re.compile(r"ALERT|AMBER|SILVER|FEATHER|EBONY|\bLIC|PLATE|SUSPECT|MISSING|CHILD|\b\d[A-Z]{3}\d{3}\b|\b[A-Z0-9]{7}\b(?<=\d[A-Z0-9]{6})")


def signs(routes):
    out = []
    for district in (3, 10):
        for row in caltrans("cms", "cms", district):
            cms = row["cms"]
            loc, msg = cms["location"], cms.get("message", {})
            phases = []
            for p in ("phase1", "phase2"):
                block = msg.get(p, {})
                text = " ".join(block.get(f"{p}Line{n}", "").strip() for n in (1, 2, 3)).strip()
                if text:
                    phases.append(" ".join(text.split()))
            text = " | ".join(phases)
            if not text or SIGN_NO.search(text.upper()) or not SIGN_OK.search(text.upper()):
                continue
            try:
                lon, lat = float(loc["longitude"]), float(loc["latitude"])
            except (KeyError, ValueError):
                continue
            hits = [h for h in along_route(routes, lon, lat, .8) if fits(h[0], loc.get("direction"), "East")]
            if hits:
                out.append({"text": text, "dir": loc.get("direction"), "name": loc.get("locationName"),
                            "lon": round(lon, 4), "lat": round(lat, 4), "r": sorted({h[0] for h in hits})})
    return out


# A sign that reports ice or snow on the road outranks a clear forecast nearby.
SIGN_ICE = re.compile(r"\bICE\b|\bICY\b|SNOW AND ICE")
ICE_REACH_KM = 10  # either side of the sign


def ice_spans(routes, per_route, found):
    """Add [from, to] time fractions around every ice or snow sign to each route."""
    for sign in found:
        if not SIGN_ICE.search(sign["text"].upper()):
            continue
        # ice on the road counts for both directions, whichever way the sign faces
        for rid, _ in along_route(routes, sign["lon"], sign["lat"], .8):
            dense = routes[rid]["dense"]
            here = min(dense, key=lambda s: (s[0] - sign["lon"]) ** 2 * .61 + (s[1] - sign["lat"]) ** 2)[3]
            near = [s[2] for s in dense if abs(s[3] - here) <= ICE_REACH_KM]
            per_route[rid]["ice"].append([round(min(near), 4), round(max(near), 4)])


# Incident types that are about the road. Everything else, and all notes, are dropped.
CHP_OK = re.compile(r"Collision|Hazard|Closure|Road|Fire|Flood|Slide|SIG|Wrong Way|Snow|Ice|Chain")
CHP_PLACE = re.compile(r"\b(I\d+|Us\d+|Sr\d+)\b", re.I)


def chp(routes):
    out = []
    for log in ET.fromstring(get("https://media.chp.ca.gov/sa_xml/sa.xml")).iter("Log"):
        t = {k: (log.findtext(k) or "").strip().strip('"').strip() for k in
             ("LogTime", "LogType", "Location", "LATLON")}
        try:
            a, b = t["LATLON"].split(":")
            lat, lon = int(a) / 1e6, -abs(int(b) / 1e6)
        except ValueError:
            continue
        kind = re.sub(r"^[0-9A-Za-z]{2,6}-", "", t["LogType"])
        if not CHP_OK.search(kind) or not CHP_PLACE.search(t["Location"]):
            continue
        hits = along_route(routes, lon, lat)
        if not hits:
            continue
        where = re.sub(r"(^|/\s*)\d{2,6}\s+(?!Block)", r"\1", t["Location"])  # no house numbers
        where = re.sub(r"\b(I|Us|Sr)(\d+)\b", lambda m: f"{m[1].upper()}-{m[2]}", where)
        out.append({"kind": kind.replace("Trfc", "Traffic").replace("Inj", "injury"), "where": where,
                    "time": re.sub(r"\s+", " ", t["LogTime"]), "lon": round(lon, 4), "lat": round(lat, 4),
                    "r": sorted({h[0] for h in hits})})
    return out


# ------------------------------------------------------------------ traffic
# Caltrans PeMS public 5-minute files: measured speeds, no account.

PEMS = "https://pems.dot.ca.gov/feeds"
# Signed direction that leads from San Francisco toward Tahoe on each highway.
TOWARD = {"4": "E", "80": "E", "50": "E", "580": "E", "205": "E", "5": "N", "88": "E", "89": "S", "267": None}


def stations(routes):
    """{station id: [(route id, km along route)]} for mainline sensors on a route."""
    path = CACHE / "vds_config.xml"
    if not path.exists() or time.time() - path.stat().st_mtime > 86400:
        path.write_bytes(get(f"{PEMS}/vds_config.xml"))
    cells = {}
    for rid, r in routes.items():
        for x, y, _, along in r["dense"]:
            cells.setdefault((round(x * 50), round(y * 50)), []).append((rid, x, y, along))
    out = {}
    for vds in ET.parse(path).getroot().iter("vds"):
        a = vds.attrib
        hw = a.get("freeway_id", "")
        if a.get("type") != "ML" or hw not in TOWARD:
            continue
        try:
            lon, lat = float(a["longitude"]), float(a["latitude"])
        except (KeyError, ValueError):
            continue
        best = {}
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for rid, x, y, along in cells.get((round(lon * 50) + dx, round(lat * 50) + dy), []):
                    d = km(x, y, lon, lat)
                    if d <= .6 and d < best.get(rid, (9, 0))[0]:
                        best[rid] = (d, along)
        found = [(rid, along) for rid, (_, along) in best.items()
                 if not TOWARD[hw] or fits(rid, a.get("freeway_dir"), TOWARD[hw])]
        if found:
            out[a["id"]] = found
    return out


def traffic(routes, per_route):
    """Speed per route segment (0 = no sensor) and the delay it adds in minutes."""
    where, speeds, stamps = stations(routes), {}, []
    for district in (3, 4, 10):
        lines = get(f"{PEMS}/D{district}/Data/5min/5minagg_latest.txt").decode().splitlines()
        stamps.append(lines[0].strip())
        for line in lines[1:]:
            f = line.split(",")
            if len(f) != 11:
                continue
            if f[0] in where:
                try:
                    v, observed = float(f[3]), float(f[10])
                except ValueError:
                    continue
                if 3 <= v <= 100 and observed > 0:
                    speeds[f[0]] = v
    if not speeds:
        raise ValueError("no usable PeMS speeds")
    for rid, r in routes.items():
        picked = r["picked"]
        total_min = next(g["min"] for g in GEO["routes"] if g["id"] == rid.removesuffix(BACK))
        bins = [[] for _ in picked[1:]]
        for sid, v in speeds.items():
            for hit, along in where[sid]:
                if hit == rid:
                    i = max(0, min(len(bins) - 1, sum(1 for q in picked if q[3] <= along) - 1))
                    bins[i].append(v)
        sp, delay, covered = [], 0.0, 0.0
        for (a, b), vs in zip(zip(picked, picked[1:]), bins):
            length = b[3] - a[3]
            free = length / max((b[2] - a[2]) * total_min / 60, 1e-6) / 1.609  # mph
            if not vs:
                sp.append(0)
                continue
            v = float(np.median(vs))
            sp.append(round(v))
            ref = min(max(free, 25), 62)
            delay += max(0, length / 1.609 / v - length / 1.609 / ref) * 60
            covered += length
        per_route[rid].update(sp=sp, delay=round(delay), cover=round(covered / picked[-1][3], 2))
    return sorted(stamps)[0]


def outlook():
    out = []
    for name, lat, lon in (("Donner Summit (I-80)", 39.316, -120.33), ("Echo Summit (US-50)", 38.812, -120.033),
                           ("Carson Pass (SR-88)", 38.694, -119.989),
                           ("Bear Valley (SR-4)", 38.4646, -120.043)):
        point = json.loads(get(f"https://api.weather.gov/points/{lat},{lon}"))
        periods = json.loads(get(point["properties"]["forecast"]))["properties"]["periods"]
        alerts = json.loads(get(f"https://api.weather.gov/alerts/active?point={lat},{lon}"))["features"]
        out.append({"name": name,
                    "alerts": sorted({a["properties"]["event"] for a in alerts}),
                    "days": [{"name": p["name"], "start": p["startTime"], "temp": p["temperature"], "short": p["shortForecast"],
                              "text": p["detailedForecast"]} for p in periods]})
    return out


def main():
    started = datetime.now(timezone.utc)
    routes = sample_routes()
    hours, frames, past, cycles = load_weather(started)
    points, per_route = route_weather(frames, past, routes)
    live = {"generated": int(started.timestamp()), "hours": [int(t.timestamp()) for t in hours],
            "runs": [int(c.timestamp()) for c in cycles], "points": points, "routes": per_route, "missing": []}
    for name, fn in (("chains", lambda: chain_control(routes, per_route)), ("closures", lambda: closures(routes)),
                     ("signs", lambda: signs(routes)), ("traffic", lambda: traffic(routes, per_route)), ("incidents", lambda: chp(routes)), ("outlook", outlook)):
        try:
            live[name] = fn()
        except Exception as e:  # one broken feed must not stop the others
            print("FEED FAILED", name, type(e).__name__, e)
            live[name] = []
            live["missing"].append(name)
    ice_spans(routes, per_route, live["signs"])
    live["unknown"] = sorted(UNKNOWN)
    (DATA / "live.json").write_text(json.dumps(live, separators=(",", ":")))
    (DATA / "radar.json").write_text(json.dumps(radar(hours, frames), separators=(",", ":")))
    for f in [*CACHE.glob("*.npz"), *CACHE.glob("*.grib2")]:
        if time.time() - f.stat().st_mtime > 36 * 3600:
            f.unlink()
    print("hours", len(hours), "points", len(points), *(f"{k} {len(live[k])}" for k in
          ("chains", "closures", "signs", "incidents", "outlook")), "missing", live["missing"])
    print("traffic stamp", live["traffic"], {k: (v.get("delay"), v.get("cover")) for k, v in per_route.items()})
    for r in GEO["routes"]:
        worst = [max(int(points[s[0]]["lv"][i]) for s in per_route[r["id"]]["s"]) for i in range(len(hours))]
        print(f"  {r['name']:17}", "".join(map(str, worst)))
    for f in ("live.json", "radar.json"):
        print(f, (DATA / f).stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
