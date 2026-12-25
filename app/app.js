'use strict';
(async () => {
const $ = id => document.getElementById(id);
// A page that breaks must say so instead of showing an empty map.
let broke = false;
const broken = () => {
  broke = true;
  const b = $('stale');
  b.hidden = false;
  b.textContent = 'Part of this page failed to load. Do not rely on it: check Caltrans QuickMap.';
};
addEventListener('error', broken);
addEventListener('unhandledrejection', broken);
const LEVELS = [
  { sym: '○', word: 'Nothing flagged', say: 'no flagged hazard' },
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

let H = live.hours, N = H.length;
// When the road reports on screen were read; newer than the build once they load live.
let roadAt = live.generated, roads = null;
const nowS = () => Date.now() / 1000;
const nowIdx = () => { let i = 0; while (i + 1 < N && H[i + 1] <= nowS()) i++; return i; };
let i0 = nowIdx();
const fmt = o => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', ...o });
const fDay = fmt({ weekday: 'short' }), fHour = fmt({ hour: 'numeric' }), fTime = fmt({ hour: 'numeric', minute: '2-digit' }),
  fH24 = fmt({ hour: '2-digit', hourCycle: 'h23' }), fDate = fmt({ weekday: 'short', month: 'short', day: 'numeric' });
const when = s => `${fDay.format(s * 1000)} ${fHour.format(s * 1000)}`;
const hm = min => `${Math.floor(Math.round(min) / 60)} h ${String(Math.round(min) % 60).padStart(2, '0')} min`;

const state = { back: false, dest: 'donnerlake', dep: null, t: i0, p: null, mode: 'drive', radar: true, chains: true, incidents: true, signs: false };
try { const d = localStorage.getItem('dest'); if (geo.routes.some(r => r.id === d)) state.dest = d; } catch (e) { /* private mode */ }

// The drive back is the same road, reversed; its chain control, traffic and signs are the other direction's.
const reversed = geo.routes.map(r => {
  const km = r.prof.at(-1)[1];
  return { ...r, id: r.id + '~back', via: [...r.via].reverse(), pts: [...r.pts].reverse().map(([x, y, f]) => [x, y, 1 - f]),
    prof: [...r.prof].reverse().map(([f, d, up]) => [1 - f, km - d, up]) };
});
const key = (id = state.dest) => id + (state.back ? '~back' : '');
const byKey = k => [...geo.routes, ...reversed].find(r => r.id === k);
const route = () => byKey(key());
const per = () => live.routes[key()];
const destPoint = () => geo.routes.find(r => r.id === state.dest).pts.at(-1);
const age = () => nowS() - live.generated;
const trafficFresh = () => age() < 5400 && !live.missing.includes('traffic');

/* ---------- trip model ---------- */
const driveMin = d => route().min + (d === i0 && trafficFresh() ? per().delay || 0 : 0);
const depTime = d => d === i0 ? Math.max(nowS(), H[d]) : H[d];
function levelAt(pid, frac, at, id = key()) {
  const idx = Math.max(0, Math.floor((at - H[0]) / 3600));
  if (idx >= N) return null;
  let l = +live.points[pid].lv[idx];
  // Nobody knows when a control in force now will lift: full weight for 3 h, "not clear" for 9 h.
  const ahead = at - roadAt;
  if (ahead < 9 * 3600) for (const [a, b, c] of live.routes[id].cc) if (frac >= a && frac <= b) l = Math.max(l, ahead < 3 * 3600 ? c : 1);
  // Caltrans signs reporting ice or snow: never "clear" there for the same 9 hours.
  if (ahead < 9 * 3600 && (live.routes[id].ice || []).some(([a, b]) => frac >= a && frac <= b)) l = Math.max(l, 1);
  if (ahead < 3 * 3600 && live.closures.some(c => c.r.includes(id))) l = 3;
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

// Speeds are measured, never forecast: the map shows the latest ones and the legend says from when.
const speedNow = (i, id = key()) => {
  const v = trafficFresh() ? (live.routes[id].sp || [])[i] : 0;
  return v && v < 50 ? v : 0;
};
const slowSpeed = (t, i) => t && t.d === i0 ? speedNow(i) : 0;
function slowMiles(t) {
  const s = per().s;
  return s.slice(1).reduce((sum, b, i) => slowSpeed(t, i) ? sum + Math.hypot((b[2] - s[i][2]) * 54, (b[3] - s[i][3]) * 69) : sum, 0);
}

/* ---------- header, hero, hours ---------- */
let P;
function renderDests() {
  const both = !!live.routes[geo.routes[0].id + '~back'];
  $('direction').style.display = both ? '' : 'none';
  $('wheretitle').textContent = state.back ? 'Coming back from' : 'Where to';
  for (const b of $('direction').children) {
    b.setAttribute('aria-pressed', String((b.dataset.v === 'back') === state.back));
    b.onclick = () => {
      stop(); state.back = b.dataset.v === 'back'; state.dep = null; state.t = i0; state.p = null;
      renderAll(); fitTrip();
    };
  }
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
  $('routeline').textContent = `${state.back ? `${r.name} → San Francisco` : `San Francisco → ${r.name}`} · via ${r.via.filter(v => !v.startsWith('FR')).map(v => v.replace(' ', '-')).join(', ')} · ${Math.round(r.km / 1.609)} mi`;
  const notes = [];
  if (age() > 1800) notes.push(`Traffic, incidents and forecast are ${age() < 7200 ? `${Math.round(age() / 60)} min` : `${Math.round(age() / 3600)} h`} old and may be wrong now.`);
  if (roads?.failed.length) notes.push(`Live ${roads.failed.join(', ')} could not be loaded; showing the copy from ${fTime.format(live.generated * 1000)}.`);
  if ((live.unknown || []).length) notes.push(`Caltrans reports a road status this page does not know: ${live.unknown.join(', ')}.`);
  const names = { chains: 'chain control', closures: 'closures', signs: 'highway signs', incidents: 'incidents', traffic: 'traffic', outlook: 'weather warnings' };
  if (live.missing.length) notes.push(`Not available: ${live.missing.map(m => names[m] || m).join(', ')}. Roads may be worse than shown.`);
  if (broke) return broken();
  $('stale').hidden = !notes.length;
  $('stale').textContent = notes.length ? `${notes.join(' ')} Check QuickMap before you go.` : '';
  const b = P.best;
  if (!b) {
    $('headline').textContent = 'Forecast expired';
    $('subline').textContent = 'This snapshot no longer covers a trip. Refresh the data to see current conditions.';
    $('nowline').replaceChildren();
    return;
  }
  const isNow = b.d === i0, winEnd = P.end > b.d ? ` · same rating until about ${when(H[P.end])}` : '';
  $('headline').textContent = P.low >= 3 ? `Wait if you can` : `Least flagged: ${isNow ? 'now' : when(b.start)}`;
  $('subline').textContent = (P.low >= 3 ? `Every departure in this forecast meets ${LEVELS[3].say}. Least exposed: ${when(b.start)}. ` :
    (b.max ? `Expect ${LEVELS[b.max].say} on the way${winEnd}. ` : `No hazard flagged for this drive${winEnd}. `)) + `About ${hm(b.min)}${b.max >= 2 ? ', longer with chains' : ''}.` +
    (per().cc.length && b.start - roadAt < 12 * 3600 ? ' Chain control is on now and may still be up: check before you go.' : '') +
    (P.day ? ` Prefer daylight? ${when(P.day.start)} (${LEVELS[P.day.max].word.toLowerCase()}).` : '');
  const t = trip(i0), pills = [];
  if (t) pills.push(el('span', { class: 'pill' }, swatch(t.max), `Leaving now: ${LEVELS[t.max].word.toLowerCase()}, ${hm(t.min)}`));
  if (trafficFresh() && per().delay !== undefined) pills.push(el('span', { class: 'pill' },
    el('span', { class: 'sw ' + (per().delay > 15 ? 'l1' : 'l0') }, '↦'), per().delay > 3 ? `Traffic now adds ${per().delay} min` : 'Traffic flowing now'));
  const n = live.chains.filter(c => c.status !== 'ROAD CLOSED' && c.r.includes(key())).length;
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
    else b.onclick = () => { stop(); state.dep = d; state.t = d; state.p = null; state.mode = 'drive'; renderMapControls(); renderHours(); renderPicked(); draw(); };
    return b;
  }));
  $('legend').replaceChildren(...LEVELS.map((l, i) => el('li', {}, swatch(i), l.word)), el('li', {}, 'Outlined = least flagged'));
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
// A boxy electric SUV seen from the side, facing the direction of travel: 60 x 28 units, wheels resting at y = 28.
const CAR = {
  size: .9,
  body: 'M3 22.5L2.4 9Q2.6 4 8 3.6H34.5L43.5 11.2L55 12.2Q58.4 12.8 58.4 16V21Q58.2 22.8 55.5 23H4.5Z',
  trim: [
    ['M6 3.8Q6.6 2 9 2H32.5Q34.6 2 35.8 3.8Z', '#12233a'],                              // roof
    ['M6.2 5.8H14.2V11.2H5.8ZM16 5.8H24.6V11.2H16ZM26.4 5.8H34L40.4 11.2H26.4Z', '#2c4466'],   // glass
    ['M5.5 23V19.5L9.5 14.6H18.5L22.5 19.5V23ZM37.5 23V19.5L41.5 14.6H50.5L54.5 19.5V23ZM22 20.4H38V23H22Z', '#12233a'],  // arches, rocker
    ['M39.6 10.4H42.4V13H39.6Z', '#12233a'],                                            // mirror
    ['M52.6 13.4H58V15.2H52.6Z', '#ffc733'],                                            // headlight bar
  ],
  wheels: [14, 46],
};
const WHEEL = [[6, '#12233a'], [3.2, '#dbe4ee'], [1.1, '#12233a']];
function drawCar(x, y, west) {
  ctx.save(); ctx.translate(x, y); ctx.scale(west ? -CAR.size : CAR.size, CAR.size); ctx.translate(-30, -28);
  const body = new Path2D(CAR.body), disc = (cx, r, fill) => { ctx.beginPath(); ctx.arc(cx, 22, r, 0, 7); ctx.fillStyle = fill; ctx.fill(); };
  ctx.lineJoin = 'round'; ctx.lineWidth = 6; ctx.strokeStyle = '#fff'; ctx.stroke(body);
  for (const cx of CAR.wheels) disc(cx, 7.6, '#fff');
  ctx.lineWidth = 1.3; ctx.strokeStyle = '#12233a'; ctx.fillStyle = '#fff'; ctx.fill(body); ctx.stroke(body);
  for (const [d, fill] of CAR.trim) { ctx.fillStyle = fill; ctx.fill(new Path2D(d)); }
  for (const cx of CAR.wheels) for (const [r, fill] of WHEEL) disc(cx, r, fill);
  ctx.restore();
}
const carSVG = () => `<path d="${CAR.body}" fill="none" stroke="#fff" stroke-width="6" stroke-linejoin="round"/>` +
  `<path d="${CAR.body}" fill="#fff" stroke="#12233a" stroke-width="1.3" stroke-linejoin="round"/>` +
  CAR.trim.map(([d, fill]) => `<path d="${d}" fill="${fill}"/>`).join('') +
  CAR.wheels.map(cx => WHEEL.map(([r, fill]) => `<circle cx="${cx}" cy="22" r="${r}" fill="${fill}"/>`).join('')).join('');

// Elevation chart: road colors and the car follow whatever the map shows.
let chart = null;
function paintProfile(t, m, at) {
  if (!chart || !t) return;
  const { X, Y, VW, road, car, prof } = chart, s = per().s;
  const lvAt = f => {
    let k = 0, dist = 2;
    s.forEach(([, frac], i) => { if (Math.abs(frac - f) < dist) { dist = Math.abs(frac - f); k = i; } });
    return levelAt(s[k][0], s[k][1], m.at) ?? 0;
  };
  const runs = [];
  prof.forEach((p, i) => {
    if (!i) return;
    const l = lvAt(p[0]), q = prof[i - 1];
    if (!runs.length || runs.at(-1).l !== l) runs.push({ l, d: `M${X(q[1])},${Y(q[2])}` });
    runs.at(-1).d += ` L${X(p[1])},${Y(p[2])}`;
  });
  const path = (d, stroke, width, dash) => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linejoin="round"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  road.innerHTML = runs.map(r => path(r.d, 'var(--ink)', 9)).join('') + runs.map(r => path(r.d, `var(--l${r.l})`, 6) +
    (r.l === 1 ? path(r.d, 'var(--ink)', 6, '3 8') : r.l === 3 ? path(r.d, '#fff', 2.5, '1.5 6') : '')).join('');

  car.style.display = at === undefined ? 'none' : '';
  if (at === undefined) return;
  const i = Math.max(1, prof.findIndex(p => p[0] >= at)), a = prof[i - 1], b = prof[i] || a;
  const u = Math.min(1, Math.max(0, (at - a[0]) / (b[0] - a[0] || 1)));
  const x = Math.min(VW - 29, Math.max(29, X(a[1] + u * (b[1] - a[1])))), y = Y(a[2] + u * (b[2] - a[2]));
  car.setAttribute('transform', `translate(${x} ${y - 3}) scale(${CAR.size}) translate(-30 -28)`);
}

function renderPicked() {
  const t = current(), svg = $('profile');
  svg.replaceChildren();
  if (!t) { $('picked').textContent = $('depchip').textContent = ''; return; }
  $('depchip').textContent = `leaving ${t.d === i0 ? 'now' : when(t.start)}`;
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
  const road = S('g', {});
  const atFrac = f => prof.reduce((a, b) => Math.abs(b[0] - f) < Math.abs(a[0] - f) ? b : a);
  S('text', { x: 6, y: 172 }, state.back ? r.name : 'SF'); S('text', { x: 6, y: 192, class: 'mu' }, fTime.format(t.start * 1000));
  S('text', { x: VW - 6, y: 172, 'text-anchor': 'end' }, state.back ? 'SF' : r.name);
  S('text', { x: VW - 6, y: 192, 'text-anchor': 'end', class: 'mu' }, fTime.format((t.start + t.min * 60) * 1000));
  const used = [];
  const summitsFirst = placeFracs().sort((a, b) => /Summit|Pass/.test(b.name) - /Summit|Pass/.test(a.name));
  for (const pl of summitsFirst) {
    const p = atFrac(pl.f), x = X(p[1]);
    if (x < 90 || x > VW - 62 || used.some(u => Math.abs(u - x) < 118)) continue;
    used.push(x);
    S('line', { x1: x, y1: Y(p[2]) - 8, x2: x, y2: Y(p[2]) - 20, stroke: 'var(--mu)', 'stroke-width': 1.5 });
    S('text', { x, y: Y(p[2]) - 25, 'text-anchor': 'middle', class: 'mu' }, p[2] < 100 ? pl.name : `${pl.name} ${(Math.round(p[2] * 3.281 / 100) * 100).toLocaleString('en-US')} ft`);
    // no time label where it would run into the departure or arrival time
    if (x > 90 && x < VW - 130) S('text', { x, y: 192, 'text-anchor': 'middle', class: 'mu' }, fTime.format((t.start + pl.f * t.min * 60) * 1000));
  }
  const car = S('g', {});
  car.innerHTML = carSVG();
  chart = { X, Y, VW, road, car, prof };
  $('picked').textContent = `Leaving ${t.d === i0 ? 'now' : when(t.start)}, arriving about ${fDay.format((t.start + t.min * 60) * 1000)} ${fTime.format((t.start + t.min * 60) * 1000)}: ${LEVELS[t.max].word.toLowerCase()}${t.max ? ` on ${Math.max(1, Math.round(t.levels.filter(l => l === t.max).length / t.levels.length * 100))}% of the way` : ''}.`;
  if (t.d === i0 && trafficFresh()) {
    const mi = slowMiles(t);
    $('picked').textContent += mi ? ` Slow right now on about ${Math.max(1, Math.round(mi))} mi.` : ' No slow stretches right now where there are sensors.';
  }
  if ((per().ice || []).length && t.start - roadAt < 9 * 3600) $('picked').textContent += ' Caltrans signs report ice or snow on the way.';
  const dest = destPoint(), far = `${dest[1]},${dest[0]}`, home = 'San+Francisco%2C+CA';
  const [from, q] = state.back ? [far, home] : [home, far];
  $('links').replaceChildren(...[
    ['Live traffic in Google Maps', `https://www.google.com/maps/dir/?api=1&origin=${from}&destination=${q}&travelmode=driving`],
    ['Apple Maps', `https://maps.apple.com/?saddr=${from}&daddr=${q}&dirflg=d`],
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

function segments(id) {                            // route polyline cut at the 5 km samples
  const r = byKey(id), s = live.routes[id].s;
  return s.slice(1).map((b, i) => {
    const a = s[i];
    const mid = r.pts.filter(p => p[2] > a[1] && p[2] < b[1]).map(p => [p[0], p[1]]);
    return { id, i, a, b, path: [[a[2], a[3]], ...mid, [b[2], b[3]]] };
  });
}

// The time the map and chart show: the car's moment on your drive, or the hour on the slider.
function moment(t) {
  const hourOf = at => Math.min(N - 1, Math.max(0, Math.floor((at - H[0]) / 3600)));
  if (state.mode === 'time' || !t) { const at = Math.max(H[state.t], nowS()); return { at, frame: state.t }; }
  const p = state.p ?? 0, at = t.start + p * t.min * 60;
  return { at, frame: hourOf(at), p };
}
function draw() {
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !P) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = w * dpr; cv.height = h * dpr; }
  // The view never leaves the map image: no bare margins when zooming, dragging or on a wide screen.
  view.z = Math.max(view.z, w / IW, h / IH);
  view.x = Math.min(IW - w / 2 / view.z, Math.max(w / 2 / view.z, view.x));
  view.y = Math.min(IH - h / 2 / view.z, Math.max(h / 2 / view.z, view.y));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = css('--water'); ctx.fillRect(0, 0, w, h);
  if (img.complete && img.naturalWidth) ctx.drawImage(img, sx(0), sy(0), IW * view.z, IH * view.z);
  for (const ring of geo.lake) {
    ctx.beginPath(); ring.forEach(([x, y], i) => { const p = pt(x, y); i ? ctx.lineTo(...p) : ctx.moveTo(...p); });
    ctx.fillStyle = css('--water'); ctx.fill();
  }
  line([pt(-120, 39.65), pt(-120, 39), pt(-119.55, 38.69)], 1.5, 'rgba(110,125,140,.8)', [6, 5]);
  const t = current(), m = moment(t), driving = state.mode === 'drive' && !!t;
  if (state.radar) { paintRadar(m.frame); ctx.globalAlpha = .6; ctx.drawImage(rc, sx(0), sy(0), IW * view.z, IH * view.z); ctx.globalAlpha = 1; }

  // Every road shows the same things in both views; on your drive the chosen route is drawn heavier.
  const ink = '#12233a';
  const ids = geo.routes.map(r => key(r.id)).filter(id => live.routes[id]).sort((a, b) => (a === key()) - (b === key()));
  const roads = ids.map(id => ({ segs: segments(id), main: !driving || id === key() }));
  const segs = roads.flatMap(r => r.segs);
  const slowAt = s => speedNow(s.i, s.id);
  const slow = segs.filter(slowAt);
  for (const s of slow) line(s.path.map(p => pt(...p)), 20, css('--slow'), slowAt(s) < 30 ? [] : [3, 5]);
  for (const road of roads) {
    const [outer, inner] = road.main ? [10, 6.5] : [7, 4];
    for (const s of road.segs) line(s.path.map(p => pt(...p)), outer, dark.matches ? '#cfd9e4' : ink);
    for (const s of road.segs) {
      const path = s.path.map(p => pt(...p)), lv = levelAt(s.b[0], s.b[1], m.at, s.id) ?? 0;
      line(path, inner, ['#d6ebfd', '#e69f00', '#0b5fad', '#14181d'][lv]);
      if (lv === 1) line(path, inner, ink, [3, 7]);
      if (lv === 3) line(path, inner * .38, '#fff', [2, 6]);
    }
  }

  hits = [];
  // Road reports stay on the map in every view; the legend says when they were pulled.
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
  if (state.signs) for (const s of live.signs) marker(s.lon, s.lat, 'dia', '#fff', '', `Sign, ${s.name}: ${s.text}`);
  if (state.chains) {
    let drawn = [];
    for (const c of live.chains.filter(c => c.status !== 'ROAD CLOSED')) {
      const p = pt(c.lon, c.lat);
      if (drawn.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 18)) continue;
      drawn.push(p);
      marker(c.lon, c.lat, 'sq', '#fff', c.status.replace('-', ''), `${c.status} chain control at ${c.name} (${c.hw} ${c.dir}bound)`);
    }
  }
  if (state.incidents) for (const c of live.incidents) marker(c.lon, c.lat, 'tri', '#e69f00', '!', `${c.kind}: ${c.where}, reported ${c.time}`);
  for (const c of [...live.closures, ...live.chains.filter(c => c.status === 'ROAD CLOSED')]) marker(c.lon, c.lat, 'sq', '#14181d', '', `${c.hw} closed at ${c.name}`);

  const carAt = driving ? m.p : undefined;
  if (carAt !== undefined) {
    const near = f => route().pts.reduce((a, b) => Math.abs(b[2] - f) < Math.abs(a[2] - f) ? b : a);
    const p = near(carAt), [x, y] = pt(p[0], p[1]);
    drawCar(x, y - 3, near(Math.min(1, carAt + .03))[0] < near(Math.max(0, carAt - .03))[0]);
  }
  paintProfile(t, m, carAt);
  const runs = [];
  for (const s of slow) runs.at(-1)?.at(-1).id === s.id && runs.at(-1).at(-1).i === s.i - 1 ? runs.at(-1).push(s) : runs.push([s]);
  ctx.font = '700 11px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const tagged = [];
  for (const run of runs.sort((a, b) => b.length - a.length)) {
    const mid = run[Math.floor(run.length / 2)], [x, y] = pt((mid.a[2] + mid.b[2]) / 2, (mid.a[3] + mid.b[3]) / 2);
    if (tagged.length === 3 || tagged.some(q => Math.hypot(q[0] - x, q[1] - y) < 60)) continue;
    tagged.push([x, y]);
    const text = `${Math.min(...run.map(slowAt))} mph${m.at - nowS() > 3600 ? ' now' : ''}`, width = ctx.measureText(text).width + 12;
    ctx.beginPath(); ctx.rect(x - width / 2, y + 14, width, 18); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = ink; ctx.stroke(); ctx.fillStyle = ink; ctx.fillText(text, x, y + 23);
  }
  ctx.font = '600 12px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const labels = [['San Francisco', 37.775, -122.419], ['Sacramento', 38.582, -121.494], ['Auburn', 38.897, -121.077],
    ['Truckee', 39.328, -120.183], ['South Lake Tahoe', 38.935, -119.977], ['Reno', 39.53, -119.814], ['Placerville', 38.73, -120.799],
    [route().name, destPoint()[1], destPoint()[0]]];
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
  const driving = state.mode === 'drive' && !!t, slider = $('time');
  $('play').textContent = playLabel();
  slider.min = driving ? 0 : i0; slider.max = driving ? 100 : N - 1;
  slider.value = driving ? Math.round(m.p * 100) : state.t;
  $('timelabel').textContent = `${fDate.format(m.at * 1000)} · ${fTime.format(m.at * 1000)}`;
  for (const id of ['drivehead', 'profile', 'links']) $(id).style.display = driving ? '' : 'none';
  // Midnight marks under the time-of-day slider.
  $('ticks').replaceChildren(...(driving ? [] : H.map((at, k) => k > i0 && k < N - 1 && +fH24.format(at * 1000) === 0 ?
    el('span', { style: `left:${(k - i0) / (N - 1 - i0) * 100}%` }, fDay.format(at * 1000)) : null).filter(Boolean)));
}

function renderMapControls() {
  for (const b of $('colorMode').children) {
    b.setAttribute('aria-pressed', String(b.dataset.v === state.mode));
    b.onclick = () => { stop(); if (b.dataset.v !== state.mode) { state.mode = b.dataset.v; state.t = i0; } renderMapControls(); draw(); };
  }
  $('layers').replaceChildren(...[['radar', 'Forecast radar'], ['chains', '□ Chain control'], ['incidents', '△ Incidents'], ['signs', '◇ Road signs']].map(([k, name]) => {
    const b = el('button', { 'aria-pressed': String(state[k]) }, name);
    b.onclick = () => { state[k] = !state[k]; renderMapControls(); draw(); };
    return b;
  }));
  const box = c => el('span', { class: 'box', style: `background:${c}` });
  const items = LEVELS.map((l, i) => [swatch(i), l.word]);
  // The legend is the same in every view.
  items.push([box('repeating-linear-gradient(90deg,var(--slow) 0 3px,transparent 3px 6px)'),
    trafficFresh() ? 'Slow traffic, under 50 mph (solid under 30)' : 'Slow traffic: no current data']);
  if (state.radar) items.push([box('linear-gradient(90deg,#b2cdfa,#3a4cb8)'), 'Snow, light to heavy'],
    [box('linear-gradient(90deg,#f5e4a6,#9c6c18)'), 'Rain, light to heavy'], [box('#b082d6'), 'Sleet or freezing rain']);
  const asOf = `${fDay.format(live.generated * 1000)} ${fTime.format(live.generated * 1000)}`;
  $('maplegend').replaceChildren(...items.map(([a, b]) => el('li', {}, a, b)), el('li', {}, `${roadStamp()}. Traffic and incidents: as of ${asOf}. Not a forecast.`));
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
const playLabel = () => timer ? '❚❚ Pause' : state.mode === 'drive' ? '▶ Preview drive' : '▶ Play forecast';
function stop() { clearInterval(timer); timer = null; $('play').textContent = playLabel(); }
$('play').onclick = () => {
  if (timer) return stop();
  const drive = state.mode === 'drive';
  if (drive && !(state.p < 1)) state.p = 0;       // from the start, or again after arriving
  if (!drive && state.t >= N - 1) state.t = i0;
  timer = setInterval(() => {
    if (drive ? state.p >= 1 : state.t >= N - 1) return stop();
    if (drive) state.p = Math.min(1, state.p + .02); else state.t++;
    draw();
  }, drive ? 120 : 450);
  draw();
};
$('time').oninput = e => {
  stop();
  if (state.mode === 'drive') state.p = e.target.value / 100; else state.t = +e.target.value;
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

/* ---------- live road reports ---------- */
// Chain control, closures, signs and weather warnings are read straight from Caltrans and the
// National Weather Service when the page opens. The rules below mirror tools/update.py.
const LIVE = !window.claude;                       // a claude.ai copy of the page may not fetch
const roadStamp = () => roads && !roads.failed.includes('chain control')
  ? `Chain control, closures and signs: live, read ${fTime.format(roads.at * 1000)}`
  : `Chain control, closures and signs: ${LIVE && !roads ? 'checking for live reports, showing' : 'copy of'} ${fTime.format(live.generated * 1000)}`;

const kmBetween = (x1, y1, x2, y2) => 111.32 * Math.hypot((x2 - x1) * Math.cos((y1 + y2) / 2 * Math.PI / 180), y2 - y1);
const dense = Object.fromEntries([...geo.routes, ...reversed].map(r => {
  const out = [];
  let along = 0;
  for (let i = 1; i < r.pts.length; i++) {
    const [x1, y1, f1] = r.pts[i - 1], [x2, y2, f2] = r.pts[i], d = kmBetween(x1, y1, x2, y2), n = Math.max(1, Math.ceil(d));
    for (let j = 0; j < n; j++) out.push([x1 + (x2 - x1) * j / n, y1 + (y2 - y1) * j / n, f1 + (f2 - f1) * j / n, along + d * j / n]);
    along += d;
  }
  return [r.id, out];
}));
// [route id, sample] for every route passing within `limit` km
function passing(lon, lat, limit) {
  const hits = [];
  for (const [id, pts] of Object.entries(dense)) {
    let best = pts[0], low = Infinity;
    for (const p of pts) {
      const d = (p[0] - lon) ** 2 * .61 + (p[1] - lat) ** 2;
      if (d < low) { low = d; best = p; }
    }
    if (kmBetween(best[0], best[1], lon, lat) <= limit) hits.push([id, best]);
  }
  return hits;
}
const OPPOSITE = { E: 'W', W: 'E', N: 'S', S: 'N', East: 'West', West: 'East' };
const fits = (id, direction, up) => !(direction in OPPOSITE) || direction === (id.endsWith('~back') ? OPPOSITE[up] : up);
const midway = f => f > .005 && f < .995;
const round4 = v => Math.round(v * 1e4) / 1e4;

const HIGHWAYS = ['I-80', 'US-50', 'SR-88', 'SR-89', 'SR-267', 'SR-28', 'SR-4'];
const CC_IGNORE = ['R-0', 'MAX', 'TTSD', 'TS', ''], CC_KNOWN = ['R-1', 'R-2', 'R-3', 'HT', 'RC', 'ROAD CLOSED'];
function readChains(rows) {
  const list = [], spans = new Map(), unknown = new Set();
  let seen = false;
  for (const { cc } of rows) {
    const loc = cc.location, hw = loc.route, status = cc.statusData.status;
    if (!HIGHWAYS.includes(hw) || cc.inService !== 'true') continue;
    seen = true;
    if (CC_IGNORE.includes(status)) continue;
    if (!CC_KNOWN.includes(status)) unknown.add(status);
    const lon = +loc.longitude, lat = +loc.latitude;
    let hits = passing(lon, lat, 1.2);
    if (status === 'ROAD CLOSED') hits = hits.filter(([, p]) => midway(p[2]));
    if (hw === 'I-80' || hw === 'US-50') hits = hits.filter(([id]) => fits(id, loc.direction, 'East'));
    if (!hits.length) continue;
    list.push({ hw, name: loc.locationName, dir: loc.direction, status, lon: round4(lon), lat: round4(lat), r: hits.map(h => h[0]) });
    const level = ['HT', 'RC', 'ROAD CLOSED'].includes(status) ? 3 : 2;
    for (const [id, p] of hits) {
      const k = `${id}|${hw}|${level}`;
      (spans.get(k) || spans.set(k, []).get(k)).push(p[2]);
    }
  }
  if (!seen) throw new Error('no chain control records');
  return { list, spans, unknown: [...unknown] };
}
function readClosures(rows) {
  const now = nowS(), list = [], seen = new Set();
  for (const { lcs } of rows) {
    const c = lcs.closure, b = lcs.location.begin, t = c.closureTimestamp;
    if (c.typeOfClosure !== 'Full' || /Ramp|Rest Area|Vista|Scale|Park/.test(c.facility || '')) continue;
    if (!(+t.closureStartEpoch <= now && now <= +t.closureEndEpoch)) continue;
    const lon = +b.beginLongitude, lat = +b.beginLatitude, name = `${b.beginRoute}|${b.beginLocationName}`;
    const hits = passing(lon, lat, .3).filter(([, p]) => midway(p[2]));
    if (!hits.length || seen.has(name)) continue;
    seen.add(name);
    list.push({ hw: b.beginRoute, name: b.beginLocationName, lon: round4(lon), lat: round4(lat), r: hits.map(h => h[0]) });
  }
  return list;
}
// Signs also carry Amber and Silver Alerts with plate numbers: keep road messages only.
const SIGN_OK = /MIN|CHAIN|CLOSED|SNOW|\bICE|ICY|SPIN|DELAY|LANE|WIND|FOG|ROAD|SLOW|TRUCK|AHEAD/;
const SIGN_NO = /ALERT|AMBER|SILVER|FEATHER|EBONY|\bLIC|PLATE|SUSPECT|MISSING|CHILD|\b\d[A-Z]{3}\d{3}\b|\b\d[A-Z0-9]{6}\b/;
function readSigns(rows) {
  const list = [], ice = {};
  for (const { cms } of rows) {
    const loc = cms.location, msg = cms.message || {};
    const text = ['phase1', 'phase2'].map(p => [1, 2, 3].map(n => (msg[p]?.[`${p}Line${n}`] || '').trim()).join(' ').trim().replace(/\s+/g, ' '))
      .filter(Boolean).join(' | ');
    if (!text || SIGN_NO.test(text.toUpperCase()) || !SIGN_OK.test(text.toUpperCase())) continue;
    const lon = +loc.longitude, lat = +loc.latitude, near = passing(lon, lat, .8);
    const hits = near.filter(([id]) => fits(id, loc.direction, 'East'));
    if (hits.length) list.push({ text, dir: loc.direction, name: loc.locationName, lon: round4(lon), lat: round4(lat), r: hits.map(h => h[0]) });
    if (!/\bICE\b|\bICY\b|SNOW AND ICE/.test(text.toUpperCase())) continue;
    for (const [id, p] of near) {                  // ice counts for both directions, 10 km either side
      const around = dense[id].filter(q => Math.abs(q[3] - p[3]) <= 10).map(q => q[2]);
      (ice[id] ||= []).push([round4(Math.min(...around)), round4(Math.max(...around))]);
    }
  }
  return { list, ice };
}

const getJSON = url => fetch(url, { signal: AbortSignal.timeout(20000), cache: 'no-store' }).then(r => {
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
});
const caltrans = (kind, code) => Promise.all([3, 10].map(d =>
  getJSON(`https://cwwp2.dot.ca.gov/data/d${d}/${kind}/${code}StatusD${String(d).padStart(2, '0')}.json`)))
  .then(all => all.flatMap(j => j.data));
const PASSES = [[39.316, -120.33], [38.812, -120.033], [38.694, -119.989], [38.4646, -120.043]];
async function loadRoads() {
  const [chains, closures, signs, alerts] = await Promise.allSettled([
    caltrans('cc', 'cc').then(readChains), caltrans('lcs', 'lcs').then(readClosures), caltrans('cms', 'cms').then(readSigns),
    Promise.all(PASSES.map(([lat, lon]) => getJSON(`https://api.weather.gov/alerts/active?point=${lat},${lon}`)
      .then(j => [...new Set(j.features.map(f => f.properties.event))].sort())))]);
  const failed = [], done = name => { live.missing = live.missing.filter(m => m !== name); };
  if (chains.status === 'fulfilled') {
    live.chains = chains.value.list; live.unknown = chains.value.unknown; done('chains');
    for (const [id, r] of Object.entries(live.routes)) {
      r.cc = [...chains.value.spans].filter(([k]) => k.startsWith(`${id}|`))
        .map(([k, f]) => [Math.min(...f) - .005, Math.max(...f) + .005, +k.split('|')[2]]);
    }
  } else failed.push('chain control');
  if (closures.status === 'fulfilled') { live.closures = closures.value; done('closures'); } else failed.push('closures');
  if (signs.status === 'fulfilled') {
    live.signs = signs.value.list; done('signs');
    for (const [id, r] of Object.entries(live.routes)) r.ice = signs.value.ice[id] || [];
  } else failed.push('highway signs');
  if (alerts.status === 'fulfilled') { alerts.value.forEach((a, i) => { if (live.outlook[i]) live.outlook[i].alerts = a; }); done('outlook'); } else failed.push('weather warnings');
  roads = { at: nowS(), failed };
  roadAt = chains.status === 'fulfilled' ? roads.at : live.generated;
}

// An open page picks up newer builds and reads the road reports again.
let refreshed = 0;
async function refresh() {
  refreshed = nowS();
  try {
    const [next, frames] = await Promise.all(['live', 'radar'].map(n => getJSON(`data/${n}.json`)));
    if (next.generated > live.generated) {
      const dep = state.dep === null ? null : H[state.dep], at = H[state.t];
      live = next; radar = frames; H = live.hours; N = H.length; i0 = nowIdx(); roadAt = live.generated;
      state.dep = dep === null || H.indexOf(dep) < 0 ? null : H.indexOf(dep);
      state.t = H.indexOf(at) < 0 ? i0 : H.indexOf(at);
    }
  } catch (e) { console.warn('newer build not loaded', e); }   // the age banner says how old the data is
  if (LIVE) await loadRoads();
  if (!timer) renderAll();
}

/* ---------- lists ---------- */
function renderRoad() {
  const mine = list => list.filter(x => x.r.includes(key()));
  const block = (title, rows, none) => [el('h4', {}, title), rows.length ? el('ul', {}, ...rows.map(r => el('li', {}, r))) : el('ul', {}, el('li', {}, none))];
  const gone = name => live.missing.includes(name) ? 'Feed unavailable in this snapshot.' : null;
  const byHw = {};
  const along = c => dense[key()].reduce((a, p) => (p[0] - c.lon) ** 2 * .61 + (p[1] - c.lat) ** 2 < a[0] ? [(p[0] - c.lon) ** 2 * .61 + (p[1] - c.lat) ** 2, p[3]] : a, [Infinity, 0])[1];
  const shut = mine(live.chains).filter(c => c.status === 'ROAD CLOSED');
  for (const c of mine(live.chains).filter(c => c.status !== 'ROAD CLOSED')) (byHw[`${c.hw} ${c.dir}bound, ${c.status}`] ||= []).push(c);
  const signs = [...new Map(mine(live.signs).map(s => [s.text, s])).values()].slice(0, 6);
  const pass = live.outlook[PASS[state.dest] ?? 0];
  $('road').replaceChildren(
    ...block(`Weather warnings${pass ? ' at ' + pass.name : ''}`, pass?.alerts || [], gone('outlook') || 'No National Weather Service alert.'),
    ...block('Closures', [...mine(live.closures), ...shut].map(c => `${c.hw} closed at ${c.name}`), gone('closures') || 'No full closure reported on this route.'),
    ...block('Chain control', Object.entries(byHw).map(([k, list]) => {
      const v = list.sort((a, b) => along(a) - along(b)).map(c => c.name);   // first to last as you drive
      return `${k}: ${v[0]}${v.length > 1 ? ' to ' + v.at(-1) : ''}`;
    }), gone('chains') || 'None in force on this route.'),
    ...block('CHP incidents', mine(live.incidents).map(c => `${c.kind}: ${c.where} (${c.time.replace(/\s\d{4}\s/, ', ')})`), gone('incidents') || 'None reported on this route.'),
    ...block('Highway signs', signs.map(s => `${s.name}: ${s.text}`), gone('signs') || 'No road messages.'),
    el('p', { class: 'eyebrow' }, `${roadStamp()}. Traffic and incidents: as of ${fDay.format(live.generated * 1000)} ${fTime.format(live.generated * 1000)} Pacific.`));
}
// A rough road guess from the National Weather Service wording and temperature. Not the hourly rules.
function guess(p, snowedBefore) {
  const s = `${p.short} ${p.text}`.toLowerCase(), inches = Math.max(0, ...[...s.matchAll(/(\d+) inches/g)].map(x => +x[1]));
  if (/heavy snow|blizzard/.test(s) || (/snow/.test(s) && inches >= 8)) return 3;
  if (/snow|sleet|freezing rain|wintry/.test(s)) return 2;
  return p.temp <= 32 || (snowedBefore && p.temp <= 36) ? 1 : 0;
}
const WORDS = ['Nothing flagged', 'Icy spots possible', 'Chains possible', 'Closure possible'];
function renderWeek() {
  const w = live.outlook[PASS[state.dest] ?? 0], after = H[N - 1] + 3600;
  if (!w || !w.days[0]?.start) { $('week').replaceChildren('Outlook unavailable.'); return; }
  $('weektitle').textContent = `Outlook from ${when(after)} at ${w.name}`;
  let snowed = false;
  const days = new Map();
  for (const p of w.days) {
    const at = Date.parse(p.start) / 1000, level = guess(p, snowed);
    snowed = level >= 2;
    if (at + 12 * 3600 <= after) continue;       // already covered hour by hour above
    const key = fDate.format(at * 1000);
    if (!days.has(key)) days.set(key, []);
    days.get(key).push({ ...p, level, night: /night|evening/i.test(p.name) || +fH24.format(at * 1000) >= 18 });
  }
  $('week').replaceChildren(...[...days].map(([date, parts]) => {
    const level = Math.max(...parts.map(p => p.level));
    return el('div', { class: 'wd', title: parts.map(p => `${p.name}: ${p.text}`).join('\n') },
      el('b', {}, date),
      ...parts.map(p => el('div', { class: 'now' }, weatherIcon(p.short, p.night), el('span', { class: 't' }, `${p.temp}°`), el('span', {}, p.night ? 'night' : 'day'))),
      el('div', { class: 'road' }, swatch(level), el('span', {}, WORDS[level])));
  }));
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
  if (saved?.dest) Object.assign(state, { dest: saved.dest, mode: saved.mode === 'time' ? 'time' : 'drive' });
  renderAll(); loadTerrain(); fitTrip();
};
hot?.ready ? hot.ready(start) : start(hot?.data);
new ResizeObserver(() => draw()).observe(cv);
if (LIVE) loadRoads().then(() => renderAll());
refreshed = nowS();
setInterval(refresh, 5 * 60 * 1000);
addEventListener('visibilitychange', () => { if (!document.hidden && nowS() - refreshed > 240) refresh(); });
})();
