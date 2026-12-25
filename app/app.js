'use strict';
(async () => {
const $ = id => document.getElementById(id);
const LEVELS = [
  { sym: '✓', word: 'Clear', say: 'clear roads' },
  { sym: '▲', word: 'Icy spots', say: 'icy spots' },
  { sym: '■', word: 'Snow, chains likely', say: 'snow and likely chain control' },
  { sym: '✕', word: 'Closure risk', say: 'a risk of closure' },
];
const PASS = { south: 1, kirkwood: 2, bearvalley: 3 };            // index into live.outlook; everyone else: Donner
const PLACES = [['Vallejo', 38.104, -122.256], ['Sacramento', 38.5816, -121.4944], ['Stockton', 37.9577, -121.2908],
  ['Jackson', 38.3488, -120.7741], ['Auburn', 38.8966, -121.0769], ['Placerville', 38.7296, -120.7985],
  ['Colfax', 39.1002, -120.9533], ['Echo Summit', 38.812, -120.033], ['Carson Pass', 38.694, -119.989],
  ['Donner Summit', 39.316, -120.33], ['Truckee', 39.328, -120.183], ['Angels Camp', 38.0684, -120.5396],
  ['Arnold', 38.2555, -120.3511]];

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k === 'class' ? n.className = v : n.setAttribute(k, v);
  n.append(...kids.filter(k => k !== null && k !== undefined));
  return n;
};
const swatch = l => el('span', { class: 'sw l' + l, 'aria-hidden': 'true' }, LEVELS[l].sym);

let geo, live, radar;
try {
  [geo, live, radar] = await Promise.all(['geo', 'live', 'radar'].map(n => fetch(`data/${n}.json`).then(r => {
    if (!r.ok) throw new Error(n);
    return r.json();
  })));
} catch (e) {
  $('headline').textContent = 'Data did not load';
  $('subline').textContent = 'Reload the page, or check Caltrans QuickMap.';
  return;
}

const H = live.hours, N = H.length;
const nowS = () => Date.now() / 1000;
const nowIdx = () => { let i = 0; while (i + 1 < N && H[i + 1] <= nowS()) i++; return i; };
let i0 = nowIdx();
const fmt = o => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', ...o });
const fDay = fmt({ weekday: 'short' }), fHour = fmt({ hour: 'numeric' }), fTime = fmt({ hour: 'numeric', minute: '2-digit' }),
  fH24 = fmt({ hour: '2-digit', hourCycle: 'h23' });
const when = s => `${fDay.format(s * 1000)} ${fHour.format(s * 1000)}`;
const hm = min => `${Math.floor(Math.round(min) / 60)} h ${String(Math.round(min) % 60).padStart(2, '0')} min`;

const state = { dest: 'donnerlake', dep: null, t: i0, p: null, mode: 'arrive', radar: true, chains: true, incidents: true, signs: false };
try { const d = localStorage.getItem('dest'); if (geo.routes.some(r => r.id === d)) state.dest = d; } catch (e) { /* private mode */ }

const route = () => geo.routes.find(r => r.id === state.dest);
const per = () => live.routes[state.dest];
const age = () => nowS() - live.generated;
const trafficFresh = () => age() < 5400 && !live.missing.includes('traffic');

/* ---------- trip model ---------- */
const driveMin = d => route().min + (d === i0 && trafficFresh() ? per().delay || 0 : 0);
const depTime = d => d === i0 ? Math.max(nowS(), H[d]) : H[d];
function levelAt(pid, frac, at) {
  const idx = Math.max(0, Math.floor((at - H[0]) / 3600));
  if (idx >= N) return null;
  let l = +live.points[pid].lv[idx];
  // Nobody knows when a control in force now will lift: full weight for 3 h, "not clear" for 9 h.
  const ahead = at - live.generated;
  if (ahead < 9 * 3600) for (const [a, b, c] of per().cc) if (frac >= a && frac <= b) l = Math.max(l, ahead < 3 * 3600 ? c : 1);
  // Caltrans signs reporting ice or snow: never "clear" there for the same 9 hours.
  if (ahead < 9 * 3600 && (per().ice || []).some(([a, b]) => frac >= a && frac <= b)) l = Math.max(l, 1);
  if (ahead < 3 * 3600 && live.closures.some(c => c.r.includes(state.dest))) l = 3;
  return l;
}
function trip(d) {
  const start = depTime(d), dur = driveMin(d) * 60;
  const levels = per().s.map(([pid, frac]) => levelAt(pid, frac, start + frac * dur));
  if (levels.includes(null)) return null;
  const max = Math.max(...levels);
  return { d, start, min: dur / 60, levels, max, share: levels.filter(l => l === max).length / levels.length };
}
function plan() {
  const trips = [];
  for (let d = i0; d < N; d++) trips.push(trip(d));
  const ok = trips.filter(Boolean);
  if (!ok.length) return { trips, ok, best: null, set: new Set() };
  const low = Math.min(...ok.map(t => t.max));
  const good = ok.filter(t => t.max === low);
  // among equal ratings, when roads are bad, the trip with the least of it wins
  const best = low >= 2 ? good.reduce((a, b) => b.share < a.share - .02 ? b : a) : good[0];
  let end = best.d;
  while (good.some(t => t.d === end + 1)) end++;
  const hour = t => +fH24.format(t.start * 1000);
  const day = hour(best) >= 6 && hour(best) < 19 ? null : ok.filter(t => hour(t) >= 6 && hour(t) < 18 && t.d > best.d)
    .sort((a, b) => a.max - b.max || a.d - b.d)[0];
  return { trips, ok, best, end, low, day, set: new Set(good.map(t => t.d)) };
}

// Current speeds apply to a trip that starts now, so later departures get no traffic marks.
const slowSpeed = (t, i) => {
  const v = t && t.d === i0 && trafficFresh() ? (per().sp || [])[i] : 0;
  return v && v < 50 ? v : 0;
};
function slowMiles(t) {
  const s = per().s;
  return s.slice(1).reduce((sum, b, i) => slowSpeed(t, i) ? sum + Math.hypot((b[2] - s[i][2]) * 54, (b[3] - s[i][3]) * 69) : sum, 0);
}

/* ---------- header, hero, hours ---------- */
let P;
function renderDests() {
  $('dests').replaceChildren(...geo.routes.map(r => {
    const b = el('button', { 'aria-pressed': String(r.id === state.dest) }, r.name);
    b.onclick = () => {
      state.dest = r.id; state.dep = null; state.t = i0; state.p = null;
      try { localStorage.setItem('dest', r.id); } catch (e) { /* ignore */ }
      renderAll(); fitTrip();
    };
    return b;
  }));
}
const current = () => P.trips[(state.dep ?? P.best?.d ?? i0) - i0] || P.best;

function renderHero() {
  const r = route();
  $('routeline').textContent = `San Francisco → ${r.name} · via ${r.via.filter(v => !v.startsWith('FR')).map(v => v.replace(' ', '-')).join(', ')} · ${Math.round(r.km / 1.609)} mi`;
  const stale = age() > 2 * 3600;
  $('stale').hidden = !stale;
  if (stale) $('stale').textContent = `This snapshot is ${Math.round(age() / 3600)} h old. Road information may be wrong now. Check QuickMap before you go.`;
  const b = P.best;
  if (!b) {
    $('headline').textContent = 'Forecast expired';
    $('subline').textContent = 'This snapshot no longer covers a trip. Refresh the data to see current conditions.';
    $('nowline').replaceChildren();
    return;
  }
  const isNow = b.d === i0, winEnd = P.end > b.d ? ` · good until about ${when(H[P.end])}` : '';
  $('headline').textContent = P.low >= 3 ? `Wait if you can` : isNow ? (P.low >= 2 ? 'Least bad: leave now' : 'Good to leave now') : `Leave ${when(b.start)}`;
  $('subline').textContent = (P.low >= 3 ? `Every departure in this forecast meets ${LEVELS[3].say}. Least exposed: ${when(b.start)}. ` :
    `Expect ${LEVELS[b.max].say} on the way${winEnd}. `) + `About ${hm(b.min)}${b.max >= 2 ? ', longer with chains' : ''}.` +
    (per().cc.length && b.start - live.generated < 12 * 3600 ? ' Chain control is on now and may still be up: check before you go.' : '') +
    (P.day ? ` Prefer daylight? ${when(P.day.start)} (${LEVELS[P.day.max].word.toLowerCase()}).` : '');
  const t = trip(i0), pills = [];
  if (t) pills.push(el('span', { class: 'pill' }, swatch(t.max), `Leaving now: ${LEVELS[t.max].word.toLowerCase()}, ${hm(t.min)}`));
  if (trafficFresh() && per().delay !== undefined) pills.push(el('span', { class: 'pill' },
    el('span', { class: 'sw ' + (per().delay > 15 ? 'l1' : 'l0') }, '↦'), per().delay > 3 ? `Traffic now adds ${per().delay} min` : 'Traffic flowing now'));
  const n = live.chains.filter(c => c.r.includes(state.dest)).length;
  if (n) pills.push(el('span', { class: 'pill' }, swatch(2), 'Chain control in force'));
  for (const alert of live.outlook[PASS[state.dest] ?? 0]?.alerts || []) pills.push(el('span', { class: 'pill' }, el('span', { class: 'sw l1', 'aria-hidden': 'true' }, '!'), alert));
  $('nowline').replaceChildren(...pills);
}

function renderHours() {
  const sel = current()?.d;
  let lastDay = '';
  $('hours').replaceChildren(...P.trips.map((t, k) => {
    const d = i0 + k, day = fDay.format(H[d] * 1000), head = day !== lastDay ? day : '';
    lastDay = day;
    const label = k === 0 ? 'now' : fHour.format(H[d] * 1000).replace(' AM', 'a').replace(' PM', 'p');
    const b = el('button', { class: 'hr' + (P.set.has(d) ? ' best' : ''), role: 'option', 'aria-selected': String(d === sel),
      'aria-label': `${when(H[d])}: ${t ? LEVELS[t.max].word : 'beyond forecast'}` },
      el('span', { class: 'day' }, head), t ? el('span', { class: 'sw l' + t.max }, LEVELS[t.max].sym) : el('span', { class: 'sw' }, '·'),
      el('span', {}, label));
    if (!t) b.disabled = true;
    else b.onclick = () => { stop(); state.dep = d; state.t = d; state.p = null; renderHours(); renderPicked(); draw(); };
    return b;
  }));
  $('legend').replaceChildren(...LEVELS.map((l, i) => el('li', {}, swatch(i), l.word)), el('li', {}, 'Outlined = best'));
}

/* ---------- elevation profile ---------- */
function placeFracs() {
  const out = [];
  for (const [name, lat, lon] of PLACES) {
    let best = null;
    for (const [x, y, f] of route().pts) {
      const d = Math.hypot((x - lon) * .78, y - lat);
      if (!best || d < best.d) best = { d, f };
    }
    if (best.d < .045 && best.f > .03 && best.f < .97) out.push({ name, f: best.f });
  }
  return out.sort((a, b) => a.f - b.f);
}
function renderPicked() {
  const t = current(), svg = $('profile');
  svg.replaceChildren();
  if (!t) { $('picked').textContent = ''; return; }
  const r = route(), prof = r.prof, total = prof.at(-1)[1];
  const top = Math.max(2400, ...prof.map(p => p[2]));
  const VW = Math.max(300, Math.round(svg.clientWidth || 900)), narrow = VW < 560;
  svg.setAttribute('viewBox', `0 0 ${VW} 200`);
  const X = km => 6 + km / total * (VW - 12), Y = m => 150 - m / top * 118;
  const S = (tag, a, text) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const k in a) n.setAttribute(k, a[k]);
    if (text) n.textContent = text;
    svg.append(n);
    return n;
  };
  S('path', { d: `M${X(0)},150 ` + prof.map(p => `L${X(p[1])},${Y(p[2])}`).join(' ') + ` L${X(total)},150Z`, fill: 'var(--r3)', opacity: .35 });
  const lvAt = f => {
    let k = 0, dist = 2;
    per().s.forEach(([, frac], i) => { if (Math.abs(frac - f) < dist) { dist = Math.abs(frac - f); k = i; } });
    return t.levels[k];
  };
  const runs = [];
  prof.forEach((p, i) => {
    if (!i) return;
    const l = lvAt(p[0]), q = prof[i - 1];
    if (!runs.length || runs.at(-1).l !== l) runs.push({ l, d: `M${X(q[1])},${Y(q[2])}` });
    runs.at(-1).d += ` L${X(p[1])},${Y(p[2])}`;
  });
  for (const run of runs) S('path', { d: run.d, fill: 'none', stroke: 'var(--ink)', 'stroke-width': 9, 'stroke-linejoin': 'round' });
  for (const run of runs) {
    S('path', { d: run.d, fill: 'none', stroke: `var(--l${run.l})`, 'stroke-width': 6, 'stroke-linejoin': 'round' });
    if (run.l === 1) S('path', { d: run.d, fill: 'none', stroke: 'var(--ink)', 'stroke-width': 6, 'stroke-dasharray': '3 8' });
    if (run.l === 3) S('path', { d: run.d, fill: 'none', stroke: '#fff', 'stroke-width': 2.5, 'stroke-dasharray': '1.5 6' });
  }
  const atFrac = f => prof.reduce((a, b) => Math.abs(b[0] - f) < Math.abs(a[0] - f) ? b : a);
  S('text', { x: 6, y: 172 }, 'SF'); S('text', { x: 6, y: 192, class: 'mu' }, fTime.format(t.start * 1000));
  S('text', { x: VW - 6, y: 172, 'text-anchor': 'end' }, r.name);
  S('text', { x: VW - 6, y: 192, 'text-anchor': 'end', class: 'mu' }, fTime.format((t.start + t.min * 60) * 1000));
  const used = [];
  const summitsFirst = placeFracs().sort((a, b) => /Summit|Pass/.test(b.name) - /Summit|Pass/.test(a.name));
  for (const pl of summitsFirst) {
    const p = atFrac(pl.f), x = X(p[1]);
    if (x < 90 || x > VW - 62 || used.some(u => Math.abs(u - x) < 118)) continue;
    used.push(x);
    S('line', { x1: x, y1: Y(p[2]) - 8, x2: x, y2: Y(p[2]) - 20, stroke: 'var(--mu)', 'stroke-width': 1.5 });
    S('text', { x, y: Y(p[2]) - 25, 'text-anchor': 'middle', class: 'mu' }, p[2] < 100 ? pl.name : `${pl.name} ${(Math.round(p[2] * 3.281 / 100) * 100).toLocaleString('en-US')} ft`);
    S('text', { x, y: 192, 'text-anchor': 'middle', class: 'mu' }, fTime.format((t.start + pl.f * t.min * 60) * 1000));
  }
  $('picked').textContent = `Leaving ${t.d === i0 ? 'now' : when(t.start)}, arriving about ${fDay.format((t.start + t.min * 60) * 1000)} ${fTime.format((t.start + t.min * 60) * 1000)}: ${LEVELS[t.max].word.toLowerCase()}${t.max ? ` on ${Math.max(1, Math.round(t.levels.filter(l => l === t.max).length / t.levels.length * 100))}% of the way` : ' all the way'}.`;
  if (t.d === i0 && trafficFresh()) {
    const mi = slowMiles(t);
    $('picked').textContent += mi ? ` Slow right now on about ${Math.max(1, Math.round(mi))} mi.` : ' No slow stretches right now where there are sensors.';
  }
  if ((per().ice || []).length && t.start - live.generated < 9 * 3600) $('picked').textContent += ' Caltrans signs report ice or snow on the way.';
  const dest = r.pts.at(-1), q = `${dest[1]},${dest[0]}`;
  $('links').replaceChildren(...[
    ['Live traffic in Google Maps', `https://www.google.com/maps/dir/?api=1&origin=San+Francisco%2C+CA&destination=${q}&travelmode=driving`],
    ['Apple Maps', `https://maps.apple.com/?saddr=San+Francisco%2C+CA&daddr=${q}&dirflg=d`],
    ['Caltrans QuickMap', 'https://quickmap.dot.ca.gov/']].map(([name, url]) => el('a', { href: url, target: '_blank', rel: 'noopener' }, name)));
}

/* ---------- map ---------- */
const cv = $('map'), ctx = cv.getContext('2d');
const merc = lat => Math.asinh(Math.tan(lat * Math.PI / 180));
const [W, S_, E, Nn] = geo.bounds, IW = 1200, IH = IW * (merc(Nn) - merc(S_)) / ((E - W) * Math.PI / 180);
const wx = lon => (lon - W) / (E - W) * IW;
const wy = lat => (merc(Nn) - merc(lat)) / (merc(Nn) - merc(S_)) * IH;
const view = { x: IW / 2, y: IH / 2, z: .6 };
const sx = x => (x - view.x) * view.z + cv.clientWidth / 2;
const sy = y => (y - view.y) * view.z + cv.clientHeight / 2;
const pt = (lon, lat) => [sx(wx(lon)), sy(wy(lat))];
const dark = matchMedia('(prefers-color-scheme: dark)');
const img = new Image();
const loadTerrain = () => { img.onload = () => draw(); img.src = dark.matches ? 'terrain-dark.jpg' : 'terrain-light.jpg'; };
dark.addEventListener('change', loadTerrain);

const RADAR = { a: [178, 205, 250, 150], b: [130, 168, 240, 175], c: [86, 123, 222, 195], d: [58, 76, 184, 215],
  A: [245, 228, 166, 140], B: [232, 196, 104, 170], C: [204, 154, 52, 190], D: [156, 108, 24, 210], x: [176, 130, 214, 195] };
const rc = document.createElement('canvas');
rc.width = radar.w; rc.height = radar.h;
function paintRadar(t) {
  const c = rc.getContext('2d'), im = c.createImageData(radar.w, radar.h), f = radar.frames[t] || '';
  for (let i = 0; i < f.length; i++) {
    const col = RADAR[f[i]];
    if (col) im.data.set(col, i * 4);
  }
  c.putImageData(im, 0, 0);
}

function fit(lons, lats, pad = 34) {
  const x0 = wx(Math.min(...lons)), x1 = wx(Math.max(...lons)), y0 = wy(Math.max(...lats)), y1 = wy(Math.min(...lats));
  view.x = (x0 + x1) / 2; view.y = (y0 + y1) / 2;
  view.z = Math.min((cv.clientWidth - 2 * pad) / (x1 - x0), (cv.clientHeight - 2 * pad) / (y1 - y0));
  draw();
}
const fitTrip = () => fit(route().pts.map(p => p[0]), route().pts.map(p => p[1]));
const fitPasses = () => fit([-121.05, -119.85], [38.4, 39.45], 8);

function line(points, width, color, dash = []) {
  ctx.beginPath();
  points.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
  ctx.lineWidth = width; ctx.strokeStyle = color; ctx.setLineDash(dash); ctx.lineJoin = 'round'; ctx.lineCap = dash.length ? 'butt' : 'round';  // round caps would close the gaps
  ctx.stroke(); ctx.setLineDash([]);
}
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
let hits = [];

function segments() {                              // route polyline cut at the 5 km samples
  const r = route(), s = per().s;
  return s.slice(1).map((b, i) => {
    const a = s[i];
    const mid = r.pts.filter(p => p[2] > a[1] && p[2] < b[1]).map(p => [p[0], p[1]]);
    return { i, a, b, path: [[a[2], a[3]], ...mid, [b[2], b[3]]] };
  });
}
// The one clock the map shows. Radar, road colors and markers all follow it.
// On your drive it is the time you are at the ring; until you move it, that is the worst stretch.
function moment(t) {
  const hourOf = at => Math.min(N - 1, Math.max(0, Math.floor((at - H[0]) / 3600)));
  if (state.mode === 'time') return { at: Math.max(H[state.t], nowS()), frame: state.t };
  if (state.mode === 'traffic' || !t) return { at: nowS(), frame: i0 };
  const p = state.p ?? (t.max ? per().s[t.levels.indexOf(t.max)][1] : 1);
  const at = t.start + p * t.min * 60;
  return { at, frame: hourOf(at), p };
}
function draw() {
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !P) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = w * dpr; cv.height = h * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = css('--water'); ctx.fillRect(0, 0, w, h);
  if (img.complete && img.naturalWidth) ctx.drawImage(img, sx(0), sy(0), IW * view.z, IH * view.z);
  for (const ring of geo.lake) {
    ctx.beginPath(); ring.forEach(([x, y], i) => { const p = pt(x, y); i ? ctx.lineTo(...p) : ctx.moveTo(...p); });
    ctx.fillStyle = css('--water'); ctx.fill();
  }
  line([pt(-120, 39.65), pt(-120, 39), pt(-119.55, 38.69)], 1.5, 'rgba(110,125,140,.8)', [6, 5]);
  const t = current(), m = moment(t);
  if (state.radar) { paintRadar(m.frame); ctx.globalAlpha = .6; ctx.drawImage(rc, sx(0), sy(0), IW * view.z, IH * view.z); ctx.globalAlpha = 1; }

  for (const r of geo.routes) if (r.id !== state.dest) line(r.pts.map(p => pt(p[0], p[1])), 2.5, 'rgba(90,105,125,.55)');
  const segs = segments(), ink = '#12233a';
  const slow = state.mode === 'arrive' ? segs.filter(s => slowSpeed(t, s.i)) : [];
  for (const s of slow) line(s.path.map(p => pt(...p)), 22, css('--slow'), slowSpeed(t, s.i) < 30 ? [] : [3, 5]);
  for (const s of segs) line(s.path.map(p => pt(...p)), 10, dark.matches ? '#cfd9e4' : ink);
  for (const s of segs) {
    const path = s.path.map(p => pt(...p));
    if (state.mode === 'traffic') {
      const v = trafficFresh() ? (per().sp || [])[s.i] : 0;
      if (!v) line(path, 6, '#c3ccd6', [3, 6]);
      else if (v >= 50) line(path, 6, '#fff');
      else if (v >= 30) line(path, 7, '#e69f00');
      else line(path, 8, '#b04a00');
    } else {
      const lv = state.mode === 'arrive' && t ? t.levels[s.i + 1] : levelAt(s.b[0], s.b[1], m.at) ?? 0;
      line(path, 6.5, ['#d6ebfd', '#e69f00', '#0b5fad', '#14181d'][lv]);
      if (lv === 1) line(path, 6.5, ink, [3, 7]);
      if (lv === 3) line(path, 2.5, '#fff', [2, 6]);
    }
  }

  hits = [];
  const fresh = m.at - live.generated < 3 * 3600;  // reports say nothing about later hours
  const marker = (lon, lat, shape, fill, label, info) => {
    const [x, y] = pt(lon, lat);
    ctx.beginPath();
    if (shape === 'tri') { ctx.moveTo(x, y - 9); ctx.lineTo(x + 9, y + 7); ctx.lineTo(x - 9, y + 7); ctx.closePath(); }
    else if (shape === 'dia') { ctx.moveTo(x, y - 6); ctx.lineTo(x + 6, y); ctx.lineTo(x, y + 6); ctx.lineTo(x - 6, y); ctx.closePath(); }
    else ctx.rect(x - 8, y - 8, 16, 16);
    ctx.fillStyle = fill; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = ink; ctx.stroke();
    if (label) { ctx.fillStyle = ink; ctx.font = 'bold 9px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, x, y + (shape === 'tri' ? 2 : .5)); }
    hits.push({ x, y, info });
  };
  if (fresh && state.signs) for (const s of live.signs) marker(s.lon, s.lat, 'dia', '#fff', '', `Sign, ${s.name}: ${s.text}`);
  if (fresh && state.chains) {
    let drawn = [];
    for (const c of live.chains) {
      const p = pt(c.lon, c.lat);
      if (drawn.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 18)) continue;
      drawn.push(p);
      marker(c.lon, c.lat, 'sq', '#fff', c.status.replace('-', ''), `${c.status} chain control at ${c.name} (${c.hw} ${c.dir}bound)`);
    }
  }
  if (fresh && state.incidents) for (const c of live.incidents) marker(c.lon, c.lat, 'tri', '#e69f00', '!', `${c.kind}: ${c.where}, reported ${c.time}`);
  for (const c of live.closures) marker(c.lon, c.lat, 'sq', '#14181d', '', `${c.hw} closed at ${c.name}`);

  // you, at the time shown
  if (m.p !== undefined) {
    const p = route().pts.reduce((a, b) => Math.abs(b[2] - m.p) < Math.abs(a[2] - m.p) ? b : a);
    const [x, y] = pt(p[0], p[1]);
    ctx.beginPath(); ctx.arc(x, y, 9, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = ink; ctx.stroke();
  }
  const runs = [];
  for (const s of slow) runs.at(-1)?.at(-1).i === s.i - 1 ? runs.at(-1).push(s) : runs.push([s]);
  ctx.font = '700 11px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const tagged = [];
  for (const run of runs.sort((a, b) => b.length - a.length)) {
    const mid = run[Math.floor(run.length / 2)], [x, y] = pt((mid.a[2] + mid.b[2]) / 2, (mid.a[3] + mid.b[3]) / 2);
    if (tagged.length === 3 || tagged.some(q => Math.hypot(q[0] - x, q[1] - y) < 60)) continue;
    tagged.push([x, y]);
    const text = `${Math.min(...run.map(s => slowSpeed(t, s.i)))} mph`, width = ctx.measureText(text).width + 12;
    ctx.beginPath(); ctx.rect(x - width / 2, y + 14, width, 18); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = ink; ctx.stroke(); ctx.fillStyle = ink; ctx.fillText(text, x, y + 23);
  }
  ctx.font = '600 12px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const labels = [['San Francisco', 37.775, -122.419], ['Sacramento', 38.582, -121.494], ['Auburn', 38.897, -121.077],
    ['Truckee', 39.328, -120.183], ['South Lake Tahoe', 38.935, -119.977], ['Reno', 39.53, -119.814], ['Placerville', 38.73, -120.799],
    [route().name, route().pts.at(-1)[1], route().pts.at(-1)[0]]];
  const used = [];
  for (const [name, lat, lon] of labels.reverse()) {
    const [x, y] = pt(lon, lat), width = ctx.measureText(name).width;
    const bx = x + 8 + width > w ? x - 8 - width : x + 8;
    if (used.some(u => bx < u[0] + u[2] && bx + width > u[0] && Math.abs(y - u[1]) < 14)) continue;
    used.push([bx, y, width]);
    ctx.beginPath(); ctx.arc(x, y, 3, 0, 7); ctx.fillStyle = ink; ctx.fill();
    ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(255,255,255,.92)'; ctx.strokeText(name, bx, y); ctx.fillStyle = ink; ctx.fillText(name, bx, y);
  }
  showClock(t, m);
}
function showClock(t, m) {
  const clock = at => `${fDay.format(at * 1000)} ${fTime.format(at * 1000)}`;
  const slider = $('time'), drive = m.p !== undefined;
  $('play').parentElement.hidden = state.mode === 'traffic';
  slider.min = drive ? 0 : i0; slider.max = drive ? 100 : N - 1;
  slider.value = drive ? Math.round(m.p * 100) : state.t;
  $('timelabel').textContent = drive ? clock(m.at) : state.t === i0 ? 'Now' : when(H[state.t]);
  $('modenote').textContent = drive
    ? `Leaving ${t.d === i0 ? 'now' : when(t.start)}: each stretch is colored for the time you reach it. The ring is you at ${clock(m.at)}, and the radar shows that time. Slide to drive along.`
    : state.mode === 'time' ? `One moment for the whole map: road colors and radar both show ${state.t === i0 ? 'now' : when(H[state.t])}, whenever you leave. Slide through the hours.`
    : state.mode === 'traffic' ? (trafficFresh() ? 'Speeds measured by Caltrans road sensors now. This is not a forecast.' : 'The traffic readings are too old to show. Refresh the data.')
    : 'This forecast no longer covers a drive.';
}

function renderMapControls() {
  for (const b of $('colorMode').children) {
    b.setAttribute('aria-pressed', String(b.dataset.v === state.mode));
    b.onclick = () => { stop(); state.mode = b.dataset.v; renderMapControls(); draw(); };
  }
  $('layers').replaceChildren(...[['radar', 'Forecast radar'], ['chains', '□ Chain control'], ['incidents', '△ Incidents'], ['signs', '◇ Road signs']].map(([k, name]) => {
    const b = el('button', { 'aria-pressed': String(state[k]) }, name);
    b.onclick = () => { state[k] = !state[k]; renderMapControls(); draw(); };
    return b;
  }));
  const box = c => el('span', { class: 'box', style: `background:${c}` });
  const items = state.mode === 'traffic'
    ? [[box('#fff'), '50 mph and up'], [box('#e69f00'), '30 to 50 mph'], [box('#b04a00'), 'under 30 mph'], [box('#c3ccd6'), 'no sensor (dotted)']]
    : LEVELS.map((l, i) => [swatch(i), l.word]);
  if (state.mode === 'arrive') items.push([el('span', { class: 'ring' }), 'You, at the time shown']);
  if (state.mode === 'arrive') items.push([box('repeating-linear-gradient(90deg,var(--slow) 0 3px,transparent 3px 6px)'), 'Slow now, under 50 mph (solid under 30). Shown when leaving now']);
  if (state.radar) items.push([box('linear-gradient(90deg,#b2cdfa,#3a4cb8)'), 'Snow, light to heavy'],
    [box('linear-gradient(90deg,#f5e4a6,#9c6c18)'), 'Rain, light to heavy'], [box('#b082d6'), 'Sleet or freezing rain']);
  $('maplegend').replaceChildren(...items.map(([a, b]) => el('li', {}, a, b)));
}

const pointers = new Map();
let moved = 0;
function zoom(factor, cx = cv.clientWidth / 2, cy = cv.clientHeight / 2) {
  const x = (cx - cv.clientWidth / 2) / view.z + view.x, y = (cy - cv.clientHeight / 2) / view.z + view.y;
  view.z = Math.min(9, Math.max(.3, view.z * factor));
  view.x = x - (cx - cv.clientWidth / 2) / view.z; view.y = y - (cy - cv.clientHeight / 2) / view.z;
  $('bubble').hidden = true;
  draw();
}
cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.offsetX, e.offsetY]); moved = 0; });
cv.addEventListener('pointermove', e => {
  const old = pointers.get(e.pointerId);
  if (!old) return;
  const next = [e.offsetX, e.offsetY];
  if (pointers.size === 2) {
    const other = [...pointers].find(([id]) => id !== e.pointerId)[1];
    zoom(Math.hypot(next[0] - other[0], next[1] - other[1]) / (Math.hypot(old[0] - other[0], old[1] - other[1]) || 1),
      (next[0] + other[0]) / 2, (next[1] + other[1]) / 2);
  } else {
    view.x -= (next[0] - old[0]) / view.z; view.y -= (next[1] - old[1]) / view.z;
    $('bubble').hidden = true;
    draw();
  }
  moved += Math.abs(next[0] - old[0]) + Math.abs(next[1] - old[1]);
  pointers.set(e.pointerId, next);
});
for (const type of ['pointerup', 'pointercancel']) cv.addEventListener(type, e => {
  pointers.delete(e.pointerId);
  if (type !== 'pointerup' || moved > 6) return;
  const hit = hits.filter(h => Math.hypot(h.x - e.offsetX, h.y - e.offsetY) < 16).at(-1), b = $('bubble');
  b.hidden = !hit;
  if (!hit) return;
  b.textContent = hit.info;
  b.style.left = Math.max(6, Math.min(hit.x - 60, cv.clientWidth - 250)) + 'px';
  b.style.top = Math.max(6, hit.y + 14 > cv.clientHeight - 90 ? hit.y - 80 : hit.y + 14) + 'px';
});
cv.addEventListener('wheel', e => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); zoom(Math.exp(-e.deltaY * .01), e.offsetX, e.offsetY); }, { passive: false });
$('zin').onclick = () => zoom(1.5);
$('zout').onclick = () => zoom(1 / 1.5);
$('vtrip').onclick = fitTrip;
$('vmtn').onclick = fitPasses;

let timer = null;
function stop() { clearInterval(timer); timer = null; $('play').textContent = '▶'; }
$('play').onclick = () => {
  if (timer) return stop();
  const drive = state.mode === 'arrive';
  if (drive && !(state.p < 1)) state.p = 0;       // from the start, or again after arriving
  if (!drive && state.t >= N - 1) state.t = i0;
  $('play').textContent = '❚❚';
  timer = setInterval(() => {
    if (drive ? state.p >= 1 : state.t >= N - 1) return stop();
    if (drive) state.p = Math.min(1, state.p + .02); else state.t++;
    draw();
  }, drive ? 120 : 450);
  draw();
};
$('time').oninput = e => {
  stop();
  if (state.mode === 'arrive') state.p = e.target.value / 100; else state.t = +e.target.value;
  draw();
};

/* ---------- weather symbols ---------- */
// Shape carries the meaning; the forecast wording stays beside it.
const CLOUD = 'M9 20h14a5 5 0 0 0 .6-10A7.5 7.5 0 0 0 9.8 9 5.6 5.6 0 0 0 9 20z';
const flake = (x, y) => `M${x} ${y - 3.2}v6.4M${x - 2.8} ${y - 1.6}l5.6 3.2M${x - 2.8} ${y + 1.6}l5.6-3.2`;
const drop = x => `M${x} 23l-2 6`;
const SUN = 'M16 10.5a5.5 5.5 0 1 0 .01 0zM16 3v4M16 25v4M3 16h4M25 16h4M7 7l2.8 2.8M22.2 22.2L25 25M7 25l2.8-2.8M22.2 9.8L25 7';
function weatherIcon(short, night) {
  const s = short.toLowerCase();
  const kind = /snow|flurr|blizzard/.test(s) ? (/heavy|blizzard/.test(s) ? 'heavy' : 'snow')
    : /sleet|freezing rain|ice|wintry/.test(s) ? 'mix' : /rain|shower|drizzle|thunder/.test(s) ? 'rain'
    : /fog/.test(s) ? 'fog' : /wind|breezy|blustery/.test(s) ? 'wind'
    : /partly|mostly sunny|mostly clear/.test(s) ? 'partly' : /cloud|overcast/.test(s) ? 'cloud' : 'clear';
  const moon = 'M20 5a11 11 0 1 0 7 17A9 9 0 0 1 20 5z';
  const paths = {
    heavy: [CLOUD, flake(8, 26) + flake(16, 27) + flake(24, 26)], snow: [CLOUD, flake(11, 26) + flake(21, 26)],
    mix: [CLOUD, drop(12) + flake(21, 26)], rain: [CLOUD, drop(11) + drop(17) + drop(23)],
    fog: ['', 'M5 10h22M8 15h20M4 20h20M9 25h18'], wind: ['', 'M3 12h17a3.5 3.5 0 1 0-3.5-4M3 18h22a3.5 3.5 0 1 1-3.5 4M3 24h10'],
    partly: [night ? 'M13 3a7 7 0 1 0 6 10 6 6 0 0 1-6-10z' : 'M11 6a5 5 0 1 0 .01 0zM11 1v2M2 11h2M4.5 4.5L6 6M17.5 4.5L16 6', 'M11 27h13a4.5 4.5 0 0 0 .5-9 6.5 6.5 0 0 0-12-1.5A5.3 5.3 0 0 0 11 27z'],
    cloud: ['M9 24h14a5.5 5.5 0 0 0 .6-11A8 8 0 0 0 9.6 12 6 6 0 0 0 9 24z', ''], clear: [night ? moon : SUN, ''],
  }[kind];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 32 32'); svg.setAttribute('class', `wx wx-${kind}`); svg.setAttribute('aria-hidden', 'true');
  paths.forEach((d, i) => {
    if (!d) return;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d); path.setAttribute('class', i ? 'fg' : 'bg');
    svg.append(path);
  });
  return svg;
}

/* ---------- lists ---------- */
function renderRoad() {
  const mine = list => list.filter(x => x.r.includes(state.dest));
  const block = (title, rows, none) => [el('h4', {}, title), rows.length ? el('ul', {}, ...rows.map(r => el('li', {}, r))) : el('ul', {}, el('li', {}, none))];
  const gone = name => live.missing.includes(name) ? 'Feed unavailable in this snapshot.' : null;
  const byHw = {};
  for (const c of mine(live.chains)) (byHw[`${c.hw} ${c.dir}bound, ${c.status}`] ||= []).push(c.name);
  const signs = [...new Map(mine(live.signs).map(s => [s.text, s])).values()].slice(0, 6);
  const pass = live.outlook[PASS[state.dest] ?? 0];
  $('road').replaceChildren(
    ...block(`Weather warnings${pass ? ' at ' + pass.name : ''}`, pass?.alerts || [], gone('outlook') || 'No National Weather Service alert.'),
    ...block('Closures', mine(live.closures).map(c => `${c.hw} closed at ${c.name}`), gone('closures') || 'No full closure reported on this route.'),
    ...block('Chain control', Object.entries(byHw).map(([k, v]) => `${k}: ${v[0]}${v.length > 1 ? ' to ' + v.at(-1) : ''}`), gone('chains') || 'None in force on this route.'),
    ...block('CHP incidents', mine(live.incidents).map(c => `${c.kind}: ${c.where} (${c.time.replace(/\s\d{4}\s/, ', ')})`), gone('incidents') || 'None reported on this route.'),
    ...block('Highway signs', signs.map(s => `${s.name}: ${s.text}`), gone('signs') || 'No road messages.'),
    el('p', { class: 'eyebrow' }, `Snapshot of ${fDay.format(live.generated * 1000)} ${fTime.format(live.generated * 1000)} Pacific.`));
}
function renderWeek() {
  const w = live.outlook[PASS[state.dest] ?? 0];
  if (!w) { $('week').replaceChildren('Outlook unavailable.'); return; }
  $('weektitle').textContent = `Week ahead at ${w.name}`;
  $('week').replaceChildren(...w.days.map(d => el('div', { class: 'wd', title: d.text },
    el('b', {}, d.name), el('div', { class: 'now' }, weatherIcon(d.short, /night/i.test(d.name)), el('span', { class: 't' }, `${d.temp}°F`)), el('div', {}, d.short))));
}

function renderAll() {
  i0 = nowIdx();
  state.t = Math.max(state.t, i0);
  P = plan();
  renderDests(); renderHero(); renderHours(); renderPicked(); renderMapControls(); renderRoad(); renderWeek();
  draw();
}

const hot = window.claude?.hot;
hot?.snapshot(() => ({ dest: state.dest, mode: state.mode }));
const start = saved => {
  if (saved?.dest) Object.assign(state, { dest: saved.dest, mode: saved.mode });
  renderAll(); loadTerrain(); fitTrip();
};
hot?.ready ? hot.ready(start) : start(hot?.data);
new ResizeObserver(() => draw()).observe(cv);
setInterval(() => { if (!timer) renderAll(); }, 5 * 60 * 1000);
})();
