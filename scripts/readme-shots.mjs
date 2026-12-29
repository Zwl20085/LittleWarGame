// What readme-clips.mjs films. WARS: the wars, and the shots taken in each; a shot is fixed, or a function of the notes of
// the war (readme-notes.js) that picks the best event of its kind. CLIPS: which clip is cut from which shots.
//
// A shot: `at` (second of the war), `secs`, `x` and `z` or `spot` (page code that returns them), `zoom`, `elev` and `yaw` of the camera,
// `follow` (the id of a unit), `plane` (of an aircraft to follow), `move` (a second: yaw, x, z; zoom as a factor), `ink` (arrows, lines and labels), `rings` (the red danger rings), `hud`,
// `clear` (turn the camera to a side from which no house or wood hides the place),
// `sharp` (no depth of field), `speed`, `day` (0 dawn to 1 dusk), `acts` (what the pointer clicks, or `hover`: `on` is page code that returns an element or a place on the screen).

const best = (notes, k, worth) => notes.events.filter((e) => e.k === k && worth(e) > 0).sort((a, b) => worth(b) - worth(a))[0];
/** Camera behind a thing that points along `heading`, `turn` to its side. */
const behind = (heading, turn = 0) => heading + Math.PI + turn;
const toward = (e) => Math.atan2(e.tz - e.z, e.tx - e.x);

/** The guns stand free to be seen, and what they fire comes down on land. */
const seen = (e) => (1 - Math.min(e.hidden * 4, 0.95)) * (e.dry ? 1 : 0.1);
const salvo = (n) => best(n, 'salvo_rocket', (e) => seen(e) * Math.min(e.n, 72) * (1 + Math.min(e.foes, 12)));
const missile = (n) => best(n, 'missile', (e) => seen(e) * (1 + e.foes));
const tactical = (n) => best(n, 'tactical_missile', (e) => seen(e) * (1 + e.foes));
const raid = (n) => best(n, 'raid', (e) => e.n);
const ship = (n) => best(n, 'battleship_gun', (e) => e.n * (1 + Math.min(e.foes, 4)));
const guns = (n) => best(n, 'howitzer_shell', (e) => (e.t > 500 ? seen(e) * e.n * e.n * (1 + e.foes) : 0));
/** The place that most shells of most kinds come down on within twelve seconds, best with a reconnaissance aircraft above it. */
const barrage = (n) => {
  const kinds = { howitzer_shell: 1, salvo_rocket: 0.3, tactical_missile: 4, rail_light: 3, rail_heavy: 5, rail_super: 8 };
  const falls = n.events.filter((e) => kinds[e.k]);
  const near = (e, o, m) => Math.hypot(e.tx - o.tx, e.tz - o.tz) < m;
  const all = falls.filter((e) => e.foes).map((e) => {
    const part = falls.filter((o) => o.owner === e.owner && near(e, o, 170) && o.land >= e.land - 1 && o.land < e.land + 11);
    const eyes = n.events.some((o) => o.k === 'recon' && o.owner === e.owner && Math.abs(o.t - e.land) < 20 && Math.hypot(o.x - e.tx, o.z - e.tz) < 300);
    const sum = part.reduce((s, o) => s + kinds[o.k] * o.n, 0);
    return { ...e, score: Math.min(sum, 60) * new Set(part.map((o) => o.k)).size * (eyes ? 1.5 : 1), kinds: [...new Set(part.map((o) => o.k))], eyes };
  });
  return all.sort((a, b) => b.score - a.score)[0];
};
const railGun = (k) => (n) => best(n, k, (e) => seen(e) * (1 + Math.min(e.foes, 8)));
const [giant, heavy, light] = ['rail_super', 'rail_heavy', 'rail_light'].map(railGun);
/** The aircraft shot down in a dogfight with the most others about it. */
const fell = (n, o) => n.events.filter((f) => f.k === 'shotdown' && f.t > o.t && f.t < o.last + 8 && Math.hypot(f.x - o.x, f.z - o.z) < 600).sort((a, b) => b.n - a.n)[0];
const beach = (n) => best(n, 'landing', (e) => e.ashore ?? 0);
/** The new track in the most open ground, from the time its end comes near to the time it has gone by. */
const track = (n) => {
  const e = best(n, 'track', (o) => (o.done > 0.9 ? o.n / (3 + o.houses) : 0));
  if (!e) return null;
  const when = (part) => (e.at.find(([, done]) => done >= part) ?? e.at.at(-1))[0];
  const near = 80 / e.n;
  return { ...e, from: when(e.part - near), dur: when(e.part + near) - when(e.part - near) };
};
const gunFires = (pick, zoom) => (n) => { const e = pick(n); return e && { at: e.t - 1, x: e.x, z: e.z, zoom, elev: 20, yaw: behind(toward(e), 1), clear: true, secs: 3.5 }; };

/** A shot of the film behind the start screen: large, in a low sun, at half speed (cut at 30 pictures a second: three quarters of real speed). */
const menu = (s) => s && { view: { width: 1920, height: 1080 }, speed: 0.5, day: 0.9, right: 0.3, secs: 9, ...s };

export const WARS = [
  {
    name: 'two', query: 'quick&map=gen&seed=7&factions=2&spectate', until: 2400,
    shots: {
      'rockets-fire': (n) => { const e = salvo(n); return e && { at: e.t, x: e.x, z: e.z, zoom: 3.2, elev: 24, yaw: behind(toward(e), 0.7), clear: true, secs: 3.5 }; },
      'rockets-land': (n) => { const e = salvo(n); return e && { at: e.land - 0.6, x: e.tx, z: e.tz, zoom: 1.5, elev: 32, secs: 6, move: { yaw: 0.03 } }; },
      'missile-fire': (n) => { const e = missile(n); return e && { at: e.t - 7, x: e.x, z: e.z, zoom: 4.2, elev: 18, yaw: behind(toward(e), 1), clear: true, secs: 9.5 }; },
      'missile-land': (n) => { const e = missile(n); return e && { at: e.land - 2, x: e.tx, z: e.tz, zoom: 1.1, elev: 30, secs: 6, rings: true }; },
      'tactical-fire': (n) => { const e = tactical(n); return e && { at: e.t - 3, x: e.x, z: e.z, zoom: 5, elev: 18, yaw: behind(toward(e), 1), clear: true, secs: 8 }; },
      'tactical-land': (n) => { const e = tactical(n); return e && { at: e.land - 1.5, x: e.tx, z: e.tz, zoom: 2, elev: 30, secs: 6 }; },
      bombers: (n) => { const e = raid(n); return e && { at: e.t, x: e.x, z: e.z, zoom: 1.0, elev: 34, yaw: behind(e.heading, 0.6), secs: 11 }; },
      'ship-fire': (n) => { const e = ship(n); return e && { at: e.t - 1.2, x: e.x, z: e.z, zoom: 3.4, elev: 20, yaw: behind(toward(e), 0.8), secs: 2.4 }; },
      'ship-land': (n) => { const e = ship(n); return e && { at: e.land - 0.7, x: e.tx, z: e.tz, zoom: 1.6, elev: 34, secs: 4 }; },
      assault: (n) => { const e = best(n, 'fight', (f) => (f.t > 400 && f.open ? f.n + f.least * 3 - f.tanks * 2 : 0)); return e && { at: e.t, x: e.x, z: e.z, zoom: 3.8, elev: 30, secs: 7, move: { yaw: 0.03 } }; },
      armour: (n) => { const e = best(n, 'tanks', (f) => (f.open ? f.n : 0)); return e && { at: e.t, x: e.x, z: e.z, follow: e.unit, zoom: 2.8, elev: 28, yaw: behind(e.heading, 0.6), secs: 7 }; },
      'guns-fire': (n) => { const e = guns(n); return e && { at: e.t - 0.6, x: e.x, z: e.z, zoom: 4, elev: 24, yaw: behind(toward(e), 0.7), clear: true, secs: 3 }; },
      barrage: (n) => { const e = barrage(n); return e && { at: e.land - 1, x: e.tx, z: e.tz, zoom: 1.6, elev: 34, clear: true, secs: 9, move: { yaw: 0.03 } }; },
      'heavy-fire': gunFires(heavy, 4),
      'light-fire': gunFires(light, 4.8),
      track: (n) => { const e = track(n); return e && { at: e.from, x: e.x, z: e.z, zoom: 2.2, elev: 32, yaw: behind(e.heading, 0.7), speed: Math.max(1, Math.min(30, e.dur / 8)), secs: 8 }; },
      torpedoes: (n) => { const e = best(n, 'torpedo', (o) => (o.near && o.ex > 250 && o.ez > 250 && o.ex < n.map.w - 250 && o.ez < n.map.d - 250 && o.at - o.t > 2.5 ? 60 - o.near + o.n : 0)); return e && { at: e.at - 3.5, x: e.ex, z: e.ez, zoom: 2.6, elev: 28, yaw: behind(Math.atan2(e.ez - e.z, e.ex - e.x), 0.6), secs: 6 }; },
      squadron: (n) => { const e = best(n, 'fleet', (o) => {
        const next = n.events.find((p) => p.k === 'fleet' && p.unit === o.unit && p.t > o.t && p.t < o.t + 6); // (under way, not lying in the roads)
        return o.t > 400 && Math.min(o.x, o.z, n.map.w - o.x, n.map.d - o.z) > 300 && next && Math.hypot(next.x - o.x, next.z - o.z) > 14 ? o.n / (1 + o.others) : 0;
      }); return e && { at: e.t, x: e.x, z: e.z, follow: e.unit, zoom: 1.5, elev: 26, yaw: behind(e.heading, 0.7), secs: 6 }; },
      airfield: (n) => { const e = best(n, 'takeoff', (o) => o.n); return e && { at: e.t + 5, x: e.x, z: e.z, zoom: 2.4, elev: 28, yaw: behind(e.heading, 0.9), secs: 10 }; },
      dogfight: (n) => { // (best with an aircraft shot down in it: follow that one)
        const e = best(n, 'dogfight', (o) => o.n * (1 + (fell(n, o)?.n ?? 0)));
        const fall = e && fell(n, e);
        return e && { at: fall ? fall.t - 6 : e.peak - 2, x: e.x, z: e.z, plane: fall ? fall.plane : e.plane, sharp: true, zoom: 2.2, elev: 34, yaw: behind(e.heading, 0.6), secs: 11 };
      },
      overview: (n) => ({ at: 900, x: n.map.w / 2, z: n.map.d / 2, zoom: 0.11, elev: 56, yaw: Math.PI / 2, ink: true, secs: 7, move: { zoom: 1.09 } }),
    },
  },
  {
    // (the start screen's: a war of its own, chosen for its bombers)
    name: 'menu', query: 'quick&map=gen&seed=11&factions=2&spectate', until: 1900,
    shots: {
      'menu-armour': (n) => { const e = best(n, 'tanks', (f) => (f.t > 600 && f.open && f.hidden < 0.12 && f.gap > 11 ? f.tanks * 3 - f.cars + Math.min(f.foot, 2) : 0)); return e && menu({ at: e.t, x: e.x, z: e.z, follow: e.unit, zoom: 3.2, elev: 32, clear: true, yaw: behind(e.heading, 0.8), move: { yaw: 0.012 } }); },
      'menu-bombers': (n) => { const e = raid(n); return e && menu({ at: e.t + 3, x: e.x, z: e.z, zoom: 1.1, elev: 28, yaw: behind(e.heading, 0.6) }); },
      'menu-airfield': (n) => { const e = best(n, 'takeoff', (f) => f.n); return e && menu({ at: Math.max(e.t, e.last - 18), x: e.x, z: e.z, zoom: 2.8, right: 0.1, elev: 24, speed: 0.8, yaw: behind(e.heading, 0.7), move: { yaw: 0.012 } }); },
      'menu-dogfight': (n) => { const e = best(n, 'dogfight', (f) => fell(n, f)?.n ?? 0); const fall = e && fell(n, e); return e && menu({ at: fall.t - 2.2, x: fall.x, z: fall.z, plane: fall.plane, sharp: true, zoom: 2.5, elev: 30, yaw: behind(e.heading, 0.7) }); },
      'menu-rockets': (n) => { const e = best(n, 'salvo_rocket', (o) => Math.min(o.n, 72) * (1 + Math.min(o.foes, 12))); return e && menu({ at: e.t - 0.3, x: e.x, z: e.z, zoom: 3, elev: 24, yaw: behind(toward(e), 0.7), clear: true, move: { yaw: 0.012 } }); },
      'menu-tactical': (n) => { const e = best(n, 'tactical_missile', (o) => (1 - Math.min(o.hidden * 15, 0.95)) * (1 + o.foes)); return e && menu({ at: e.t - 2.2, x: e.x, z: e.z, zoom: 5, elev: 20, speed: 0.6, yaw: behind(toward(e), 0.9), clear: true, move: { yaw: 0.012 } }); },
      'menu-ships': (n) => { const e = ship(n); return e && menu({ at: e.t - 1.5, x: e.x, z: e.z, zoom: 2.6, right: 0.12, elev: 26, yaw: behind(toward(e), 0.8), move: { yaw: 0.012 } }); },
    },
  },
  { // (the largest railway gun and a landing that comes off: not every war has them)
    name: 'giant', query: 'quick&map=gen&seed=5&factions=2&spectate', until: 2600,
    shots: {
      'giant-fire': gunFires(giant, 3),
      'menu-giant': (n) => { const e = giant(n); return e && menu({ at: e.t - 1.2, x: e.x, z: e.z, zoom: 3.2, elev: 20, yaw: behind(toward(e), 1), clear: true, move: { yaw: 0.012 } }); },
      'giant-land': (n) => { const e = giant(n); return e && { at: e.land - 1, x: e.tx, z: e.tz, zoom: 1.1, elev: 30, secs: 6 }; },
      landing: (n) => { const e = beach(n); return e && { at: e.last - 11, x: e.ex, z: e.ez, follow: e.ids.at(-1), zoom: 2.6, elev: 26, yaw: behind(Math.atan2(e.ez - e.z, e.ex - e.x), 0.7), secs: 11 }; },
    },
  },
  { name: 'ring', query: 'quick&map=gen&seed=2&factions=4&spectate', shots: { ring: { at: 240, spot: WONDER(), zoom: 0.95, elev: 22, day: 0.95, secs: 6, move: { yaw: 0.07 } } } },
  { name: 'dragon', query: 'quick&map=gen&seed=9&factions=4&spectate', shots: { dragon: { at: 240, spot: WONDER(), zoom: 0.8, elev: 30, day: 0.75, secs: 5, move: { yaw: 0.07 } } } },
  { name: 'peaks', query: 'quick&map=gen&seed=1&factions=4&land=mountains&spectate', shots: { peaks: { at: 200, spot: WONDER(), zoom: 0.36, elev: 17, day: 0.9, secs: 7, move: { yaw: 0.05 } }, 'menu-peaks': menu({ at: 220, spot: WONDER(), zoom: 0.36, elev: 17, move: { yaw: 0.012 } }) } },
  {
    name: 'mine', query: 'quick&map=gen&seed=7&factions=4&fog&pacts', view: { width: 1600, height: 900 },
    shots: {
      'war-room': {
        at: 720, hud: true, ink: true, lead: 24, zoom: 0.7, elev: 46, secs: 11,
        spot: 'const u = w.unitsOf(0).filter((o) => o.hp > 0 && !o.fixed && w.time - o.lastFiredAt < 8)[0]; return u ? { x: u.pos.x, z: u.pos.z } : w.hqPos(0);',
        acts: [
          { at: 2, on: "return document.querySelector('.directive-palette .obtn');" },
          { at: 4, on: 'return { x: 980, y: 260 };' },
        ],
      },
      report: { at: 1500, hud: true, ink: true, lead: 1, zoom: 0.6, elev: 45, secs: 2, spot: 'g.hud.report.toggle(); return w.hqPos(0);', acts: [{ at: 0, on: "const s = document.querySelector('.pact-slip'); return s?.offsetParent ? s.querySelector('.btn:last-child') : null;" }, { at: 1, hover: true, on: "const c = document.querySelector('.rep-chart'); if (!c) return null; const b = c.getBoundingClientRect(); return { x: b.x + b.width * 0.7, y: b.y + b.height * 0.5 };" }] },
    },
  },
  {
    name: 'river', query: 'quick&map=gen&seed=256&factions=2&spectate', shots: {
      'menu-river': menu({ at: 75, zoom: 1.7, elev: 20, spot: RIVER_TOWN(), move: { yaw: 0.012 } }),
    },
  },
  { name: 'title', query: '', title: true, shots: { title: { at: 0, secs: 2.6 } } },
];

/** Page code: the great landmark of the map, seen from the side the sun lights. */
function WONDER() { return "const f = w.map.features.find((o) => o.kind === 'wonder'); return { x: f.pos.x, z: f.pos.z, yaw: 1.1 };"; }

/** Page code: the town that lies closest to a river, seen from the water. */
function RIVER_TOWN() { return `const m = w.map; const near = (p, l) => { let b = null; for (const q of l) { const d = Math.hypot(q.x - p.x, q.z - p.z); if (!b || d < b.d) b = { x: q.x, z: q.z, d }; } return b; };
  const water = m.rivers.flatMap((r) => r.points.flatMap((p, i) => { const q = r.points[i + 1] ?? p; return Array.from({ length: 20 }, (_, k) => ({ x: p.x + (q.x - p.x) * k / 20, z: p.z + (q.z - p.z) * k / 20 })); }));
  const t = m.towns.filter((o) => o.kind !== 'village').map((o) => ({ o, w: near(o, water) })).sort((a, b) => a.w.d / a.o.r - b.w.d / b.o.r)[0];
  return { x: (t.o.x + t.w.x) / 2, z: (t.o.z + t.w.z) / 2, yaw: Math.atan2(t.w.z - t.o.z, t.w.x - t.o.x) };`; }

export const CLIPS = [
  { name: 'title', film: 'public/assets/menu', every: 1, crf: 43, parts: [['menu-river'], ['menu-armour'], ['menu-airfield'], ['menu-ships'], ['menu-dogfight'], ['menu-peaks'], ['menu-tactical', 1], ['menu-rockets'], ['menu-giant'], ['menu-bombers']] },
  { name: 'hero', every: 1, quality: 40, parts: [['overview', 0, 1.4], ['armour', 1.8, 1.4], ['rockets-fire', 0.6, 1.4], ['rockets-land', 1.2, 1.6], ['ship-fire', 0.8, 1.3], ['bombers', 7.2, 1.8], ['ring', 0, 1.4], ['missile-fire', 6.4, 1.8], ['missile-land', 1.7, 1.8], ['title', 0, 2.6]] },
  { name: 'war-room', width: 1120, quality: 40, every: 4, parts: [['war-room']] },
  { name: 'rockets', parts: [['rockets-fire'], ['rockets-land']] },
  { name: 'missile', parts: [['tactical-fire', 2, 5], ['tactical-land', 0, 5], ['missile-fire', 1], ['missile-land']] },
  { name: 'bombers', parts: [['bombers']] },
  { name: 'airfield', parts: [['airfield']] },
  { name: 'dogfight', parts: [['dogfight']] },
  { name: 'battleships', parts: [['ship-fire'], ['ship-land']] },
  { name: 'railway-guns', parts: [['light-fire', 0.6, 2], ['heavy-fire', 0.6, 2.4], ['giant-fire', 0.5, 3], ['giant-land']] },
  { name: 'railway', parts: [['track']] },
  { name: 'landing', parts: [['landing']] },
  { name: 'squadron', parts: [['squadron', 0, 5], ['torpedoes']] },
  { name: 'assault', parts: [['assault']] },
  { name: 'armour', parts: [['armour']] },
  { name: 'mountains', parts: [['peaks']] },
  { name: 'wonder', parts: [['ring', 0, 4], ['dragon', 0, 4]] },
  { name: 'overview', parts: [['overview']] },
  { name: 'howitzers', parts: [['guns-fire'], ['barrage']] },
  { name: 'report', still: true, parts: [['report']] },
];
