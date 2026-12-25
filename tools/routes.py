#!/usr/bin/env python3
"""One-time build of the static geography: routes, lake outline, terrain image.

Run: .venv/bin/python tools/routes.py
Sources: OSRM demo server and Nominatim (OpenStreetMap, ODbL), AWS Terrain
Tiles (public elevation data). Output goes to app/data/ and app/.
"""
import io
import json
import math
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "app" / "data"
# Forced way-points (lat, lon) where the router's own choice is wrong in winter.
VIA = {"kirkwood": [(38.3488, -120.7741), (38.6713, -120.1180)]}
# The demo router's car speeds run slow for California highways; scale its times.
SPEEDUP = 0.82
UA = {"User-Agent": "alpenhour/0.1 (road conditions map)"}
BOUNDS = (-123.05, 37.35, -119.15, 39.85)  # west, south, east, north

ORIGIN = ("San Francisco", 37.7749, -122.4194)
DESTINATIONS = [
    ("donnerlake", "Donner South Shore / Sugar Bowl", 39.3193, -120.2413),  # state park
    ("south", "South Lake Tahoe", 38.9560, -119.9420),
    ("truckee", "Truckee", 39.3280, -120.1833),
    ("tahoecity", "Tahoe City", 39.1677, -120.1452),
    ("palisades", "Palisades Tahoe", 39.1967, -120.2357),
    ("northstar", "Northstar", 39.2746, -120.1210),
    ("incline", "Kings Beach / Incline", 39.2510, -119.9730),
    ("kirkwood", "Kirkwood", 38.6850, -120.0653),
    ("bearvalley", "Bear Valley", 38.4646, -120.0430),
]


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return r.read()


def km(a, b):
    """Distance between (lon, lat) points."""
    x = (b[0] - a[0]) * math.cos(math.radians((a[1] + b[1]) / 2))
    return 111.32 * math.hypot(x, b[1] - a[1])


def simplify(points, tol=0.0015):
    """Douglas-Peucker; returns kept indices."""
    keep = {0, len(points) - 1}
    stack = [(0, len(points) - 1)]
    pts = np.array(points)
    while stack:
        i, j = stack.pop()
        if j - i < 2:
            continue
        a, b = pts[i], pts[j]
        ab = b - a
        seg = pts[i + 1:j] - a
        norm = np.hypot(*ab) or 1e-12
        d = np.abs(ab[0] * seg[:, 1] - ab[1] * seg[:, 0]) / norm
        k = int(d.argmax())
        if d[k] > tol:
            m = i + 1 + k
            keep.add(m)
            stack += [(i, m), (m, j)]
    return sorted(keep)


def routes():
    out = []
    for key, name, lat, lon in DESTINATIONS:
        stops = [(ORIGIN[1], ORIGIN[2]), *VIA.get(key, []), (lat, lon)]
        url = ("https://router.project-osrm.org/route/v1/driving/" + ";".join(f"{b},{a}" for a, b in stops) +
               "?overview=full&geometries=geojson&annotations=duration&steps=true&continue_straight=true")
        r = json.loads(get(url))["routes"][0]
        coords = r["geometry"]["coordinates"]
        secs = [0.0]
        for d in (d for leg in r["legs"] for d in leg["annotation"]["duration"]):
            secs.append(secs[-1] + d)
        refs = []
        for step in (s for leg in r["legs"] for s in leg["steps"]):
            ref = step.get("ref", "")
            if ref and step["distance"] > 8000:
                first = ref.split(";")[0].strip()
                if not refs or refs[-1] != first:
                    refs.append(first)
        kept = simplify(coords)
        out.append({
            "id": key, "name": name,
            "km": round(r["distance"] / 1000, 1),
            "min": round(r["duration"] / 60 * SPEEDUP),
            "via": refs,
            "pts": [[round(coords[i][0], 4), round(coords[i][1], 4), round(secs[i] / secs[-1], 4)] for i in kept],
        })
        print(name, out[-1]["min"], "min", out[-1]["km"], "km", refs, len(kept), "points")
        time.sleep(1.5)  # demo server: at most one request per second
    return out


def lake():
    q = urllib.parse.urlencode({"q": "Lake Tahoe", "format": "json", "polygon_geojson": 1,
                                "polygon_threshold": 0.002, "limit": 1})
    g = json.loads(get("https://nominatim.openstreetmap.org/search?" + q))[0]["geojson"]
    rings = g["coordinates"] if g["type"] == "Polygon" else [p[0] for p in g["coordinates"]]
    return [[[round(x, 4), round(y, 4)] for x, y in rings[0]]]


def terrain():
    """Soft hillshade as two JPEGs (light and dark theme), Web Mercator."""
    z = 9
    def tx(lon): return (lon + 180) / 360 * 2 ** z
    def ty(lat): return (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * 2 ** z
    w, s, e, n = BOUNDS
    x0, x1, y0, y1 = tx(w), tx(e), ty(n), ty(s)
    cols = range(int(x0), int(x1) + 1)
    rows = range(int(y0), int(y1) + 1)
    mosaic = np.zeros((len(rows) * 256, len(cols) * 256), np.float32)
    for i, x in enumerate(cols):
        for j, y in enumerate(rows):
            raw = get(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png")
            a = np.asarray(Image.open(io.BytesIO(raw)).convert("RGB"), np.float32)
            mosaic[j * 256:(j + 1) * 256, i * 256:(i + 1) * 256] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    crop = mosaic[int((y0 - rows[0]) * 256):int((y1 - rows[0]) * 256),
                  int((x0 - cols[0]) * 256):int((x1 - cols[0]) * 256)]
    cell = 40075016 * math.cos(math.radians(38.6)) / (256 * 2 ** z)
    gy, gx = np.gradient(crop, cell)
    slope = np.arctan(2.2 * np.hypot(gx, gy))
    aspect = np.arctan2(-gx, gy)
    az, alt = math.radians(315), math.radians(45)
    shade = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
    height = np.clip(crop / 2800, 0, 1)
    water = crop <= 0.5

    def image(low, high, peak, sea, strength, name):
        base = np.array(low, float) + height[..., None] * (np.array(high, float) - low)
        base += np.clip(height - 0.65, 0, 1)[..., None] / 0.35 * (np.array(peak, float) - high)
        lit = base * (1 + strength * (shade - math.sin(alt)))[..., None]
        lit[water] = sea
        img = Image.fromarray(np.clip(lit, 0, 255).astype(np.uint8))
        img.save(ROOT / "app" / name, quality=82, optimize=True)
        print(name, img.size, (ROOT / "app" / name).stat().st_size // 1024, "KB")

    def elevation(lon, lat):
        cx, cy = int((tx(lon) - cols[0]) * 256), int((ty(lat) - rows[0]) * 256)
        return int(max(0, mosaic[cy, cx]))

    image((236, 237, 232), (214, 222, 222), (252, 253, 255), (184, 208, 224), .55, "terrain-light.jpg")
    image((28, 34, 42), (48, 60, 72), (120, 136, 152), (15, 38, 58), .7, "terrain-dark.jpg")
    return elevation


def profile(pts, total_km, elevation):
    """[time fraction, km, metres] about every 2 km."""
    out, along = [], [0.0]
    for a, b in zip(pts, pts[1:]):
        along.append(along[-1] + km(a, b))
    for i in range(int(total_km // 2) + 1):
        want = min(i * 2.0, along[-1])
        j = max(1, next((n for n, d in enumerate(along) if d >= want), len(along) - 1))
        t = (want - along[j - 1]) / ((along[j] - along[j - 1]) or 1)
        a, b = pts[j - 1], pts[j]
        lon, lat = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
        out.append([round(a[2] + (b[2] - a[2]) * t, 4), round(want * total_km / along[-1], 1), elevation(lon, lat)])
    return out


if __name__ == "__main__":
    DATA.mkdir(parents=True, exist_ok=True)
    geo = {"license": "Contains information from OpenStreetMap (c) OpenStreetMap contributors, made available under the Open Database License (ODbL) https://opendatacommons.org/licenses/odbl/1-0/",
           "bounds": BOUNDS, "origin": {"name": ORIGIN[0], "lon": ORIGIN[2], "lat": ORIGIN[1]},
           "routes": routes(), "lake": lake()}
    elevation = terrain()
    for r in geo["routes"]:
        r["prof"] = profile(r["pts"], r["km"], elevation)
    (DATA / "geo.json").write_text(json.dumps(geo, separators=(",", ":")))
    print("geo.json", (DATA / "geo.json").stat().st_size // 1024, "KB")
