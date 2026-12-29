// Runs in the page during the first playing of a war (readme-clips.mjs): notes what is worth filming.
// An event: { k: kind, t: seconds, x, z: where, n: how much of it, ... }. The later playing films from its time on.
(() => {
  const events = (window.__events = []);
  const seen = new Set();
  const r = Math.round;
  const HEAVY = new Set(['salvo_rocket', 'missile', 'tactical_missile', 'battleship_gun', 'howitzer_shell', 'destroyer_gun', 'torpedo', 'rail_light', 'rail_heavy', 'rail_super']);
  let nextFight = 0;
  /** Not in the woods and not at sea or on a bridge (ground 2, 5 and up). */
  const inOpen = (w, x, z) => [[0, 0], [40, 0], [-40, 0], [0, 40], [0, -40]].every(([dx, dz]) => ![2, 5, 6].includes(w.terrain.groundAt(x + dx, z + dz)));
  /** How much stands around a place and may hide it: houses and woods within 50 m, 0 to 1. */
  const hidden = (w, x, z) => {
    let n = 0;
    for (let dx = -50; dx <= 50; dx += 10) for (let dz = -50; dz <= 50; dz += 10) if (w.terrain.buildingH(x + dx, z + dz) > 0 || w.terrain.groundAt(x + dx, z + dz) === 2) n++;
    return n / 121;
  };
  const landing = (w, p) => {
    const gy = w.terrain.heightAt(p.pos.x, p.pos.z);
    const s = (p.vel.y + Math.sqrt(Math.max(0, p.vel.y * p.vel.y + 2 * 9.81 * (p.pos.y - gy)))) / 9.81;
    return { x: p.pos.x + p.vel.x * s, z: p.pos.z + p.vel.z * s, s };
  };
  window.__note = (w) => {
    const t = w.time;
    // Heavy weapons, by the shells in the air: one event a volley.
    for (const p of w.projectiles) {
      const id = p.weapon?.id;
      if (id === 'torpedo') { // (it runs on the water: its event notes the enemy ship it came nearest to)
        const run = seen.has(p.id) && events.findLast((e) => e.k === id && e.ids.includes(p.id));
        if (run) {
          run.end = t;
          for (const o of w.ships) {
            const d = o.hp > 0 && w.isHostile(p.owner, o.owner) ? Math.hypot(o.pos.x - p.pos.x, o.pos.z - p.pos.z) : Infinity;
            if (d < 60 && d < (run.near ?? Infinity)) Object.assign(run, { near: d, hit: o.id, at: t, ex: o.pos.x, ez: o.pos.z });
          }
        }
      }
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      if (!HEAVY.has(id)) continue;
      const src = w.units.get(p.sourceId);
      if (!src) continue;
      const to = landing(w, p);
      const last = events.findLast((e) => e.k === id && e.owner === p.owner && Math.hypot(e.x - src.pos.x, e.z - src.pos.z) < 150 && Math.hypot(e.tx - to.x, e.tz - to.z) < 160 && t - e.last < 4);
      if (last) { last.n++; last.last = t; last.ids.push(p.id); last.end = Math.max(last.end, t + to.s); last.tx += (to.x - last.tx) / last.n; last.tz += (to.z - last.tz) / last.n; continue; }
      const near = w.spatial.query(to.x, to.z, 90).filter((u) => u.hp > 0 && w.isHostile(p.owner, u.owner)).length;
      events.push({ k: id, t, last: t, owner: p.owner, unit: p.sourceId, x: src.pos.x, z: src.pos.z, tx: to.x, tz: to.z, land: t + to.s, end: t + to.s, n: 1, foes: near, ids: [p.id], hidden: hidden(w, src.pos.x, src.pos.z), dry: inOpen(w, to.x, to.z), open: inOpen(w, src.pos.x, src.pos.z) && inOpen(w, to.x, to.z) });
    }
    // Bombs: one event a raid over one place.
    for (const b of w.bombs) {
      const key = `b${b.owner}:${r(b.x)}:${r(b.z)}:${r(b.at)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const at = typeof b.at === 'number' ? b.at : t;
      const last = events.findLast((e) => e.k === 'bombs' && e.owner === b.owner && Math.hypot(e.x - b.x, e.z - b.z) < 260 && t - e.last < 6);
      if (last) { last.n++; last.last = t; last.x += (b.x - last.x) / last.n; last.z += (b.z - last.z) / last.n; continue; }
      events.push({ k: 'bombs', t, last: t, owner: b.owner, x: b.x, z: b.z, heading: b.heading, at, n: 1 });
    }
    // Bombers in formation before a town of their raid.
    for (const p of w.planes) {
      if (p.kind !== 'bomber' || p.state !== 'out' || !p.raid) continue;
      const stop = p.raid.stops[p.raid.leg];
      const key = `r${p.owner}:${p.raid.leg}:${stop && r(stop.x)}:${stop && r(stop.z)}`;
      if (!stop || seen.has(key) || Math.hypot(stop.x - p.x, stop.z - p.z) > 420) continue;
      seen.add(key);
      events.push({ k: 'raid', t, owner: p.owner, x: stop.x, z: stop.z, heading: p.heading, n: w.planes.filter((o) => o.owner === p.owner && o.kind === 'bomber' && o.state === 'out').length });
    }
    // Landings: one event for each time landing craft put off, counted while they are on the water.
    for (const u of w.units.values()) {
      if (u.hp <= 0 || u.rail?.stage !== 'craft') continue;
      const last = events.findLast((e) => e.k === 'landing' && e.owner === u.owner && t - e.last < 20 && Math.hypot(e.x - u.pos.x, e.z - u.pos.z) < 400);
      if (!last) { events.push({ k: 'landing', t, last: t, owner: u.owner, x: u.pos.x, z: u.pos.z, heading: u.heading, ex: u.pos.x, ez: u.pos.z, ids: [u.id], n: 1 }); continue; }
      last.last = t;
      if (!last.ids.includes(u.id)) { last.ids.push(u.id); last.n++; }
      last.ex = u.pos.x; last.ez = u.pos.z; // (in the end: where the last of them went ashore)
    }
    for (const e of events) if (e.k === 'landing' && e.ashore === undefined && t - e.last > 3) e.ashore = e.ids.filter((id) => (w.units.get(id)?.hp ?? 0) > 0).length;
    // New railway track: one event a line, with the time its first and its last length lay.
    for (const j of w.transport?.jobView ?? []) {
      if (!j.way || j.kind !== 'rail' || !(j.progress > 0)) continue;
      const key = `${j.owner}:${r(j.way[0])}:${r(j.way[1])}:${j.way.length}:${r(j.way.at(-1))}`;
      let e = events.findLast((o) => o.k === 'track' && o.key === key);
      if (!e) {
        // (filmed where the fewest houses and trees stand by it: `part` of the way along)
        const pts = [];
        let long = 0;
        for (let i = 0; i < j.way.length; i += 2) { if (i) long += Math.hypot(j.way[i] - j.way[i - 2], j.way[i + 1] - j.way[i - 1]); pts.push({ x: j.way[i], z: j.way[i + 1], s: long, i }); }
        const houses = (p) => { let n = 0; for (let dx = -60; dx <= 60; dx += 12) for (let dz = -60; dz <= 60; dz += 12) if (w.terrain.buildingH(p.x + dx, p.z + dz) > 0 || w.terrain.groundAt(p.x + dx, p.z + dz) === 2) n++; return n; };
        const spot = pts.filter((p) => p.s > long * 0.3 && p.s < long * 0.8).map((p) => ({ ...p, houses: houses(p) })).sort((a, b) => a.houses - b.houses)[0] ?? pts[pts.length >> 1];
        const next = pts[Math.min(pts.length - 1, spot.i / 2 + 1)];
        events.push((e = { k: 'track', key, t, owner: j.owner, x: spot.x, z: spot.z, part: spot.s / long, houses: spot.houses, heading: Math.atan2(next.z - spot.z, next.x - spot.x), n: long, at: [] }));
      }
      e.last = t;
      e.done = j.progress;
      if (j.progress - (e.at.at(-1)?.[1] ?? -1) > 0.02) e.at.push([t, j.progress]);
    }
    // An aircraft shot down, with the others about it.
    for (const p of w.planes) {
      if (p.state !== 'falling' || seen.has(`f${p.id}`)) continue;
      seen.add(`f${p.id}`);
      const about = w.planes.filter((o) => o.id !== p.id && Math.hypot(o.x - p.x, o.z - p.z) < 260 && Math.abs(o.y - p.y) < 120);
      events.push({ k: 'shotdown', t, plane: p.id, x: p.x, z: p.z, n: about.length });
    }
    // Aircraft taking off one behind the other (`heading`: the way they leave), and fighters among the aircraft of an enemy: the most of them at one time.
    for (const p of w.planes) {
      const up = p.state === 'takeoff' && p.ship === null;
      if (!up && !(p.kind === 'fighter' && (p.state === 'out' || p.state === 'over'))) continue;
      const near = w.planes.filter((o) => Math.hypot(o.x - p.x, o.z - p.z) < (up ? 200 : 140) && (up ? o.owner === p.owner && o.state === 'takeoff' : o.state !== 'takeoff' && o.state !== 'ready' && o.state !== 'refit' && o.state !== 'landing' && o.state !== 'taxi'));
      const n = near.length;
      if (up ? n < 2 : !near.some((o) => w.isHostile(o.owner, p.owner))) continue;
      const k = up ? 'takeoff' : 'dogfight';
      const last = events.findLast((e) => e.k === k && t - e.last < 6 && Math.hypot(e.x - p.x, e.z - p.z) < 400);
      if (last) { last.last = t; if (n > last.n) { last.n = n; last.peak = t; last.plane = p.id; } continue; }
      const field = up && w.econ.find((b) => b.id === p.base);
      events.push({ k, t, last: t, owner: p.owner, x: field ? field.pos.x : p.x, z: field ? field.pos.z : p.z, heading: field ? field.facing + (p.dir < 0 ? Math.PI : 0) : p.heading, n, peak: t, plane: p.id });
    }
    if (t < nextFight) return;
    // Where the reconnaissance aircraft are.
    for (const p of w.planes) if (p.kind === 'recon' && (p.state === 'out' || p.state === 'over')) events.push({ k: 'recon', t, owner: p.owner, x: p.x, z: p.z });
    nextFight = t + 5;
    // Fights: where most squads, guns and tanks of two sides have just fired, by the ground they are on.
    const firing = [...w.units.values()].filter((u) => u.hp > 0 && !u.fixed && !u.ship && t - u.lastFiredAt < 4);
    let best = null;
    for (const u of firing) {
      const near = firing.filter((o) => Math.hypot(o.pos.x - u.pos.x, o.pos.z - u.pos.z) < 90);
      const sides = new Set(near.map((o) => o.owner)).size;
      if (sides < 2) continue;
      if (!best || near.length > best.n) best = { n: near.length, x: near.reduce((s, o) => s + o.pos.x, 0) / near.length, z: near.reduce((s, o) => s + o.pos.z, 0) / near.length, tanks: near.filter((o) => /tank/.test(o.def.id)).length, least: Math.min(...[...new Set(near.map((o) => o.owner))].map((side) => near.filter((o) => o.owner === side).length)) };
    }
    if (best) events.push({ k: 'fight', t, open: inOpen(w, best.x, best.z), ground: w.terrain.groundAt(best.x, best.z), ...best });
    // Tanks on the move together.
    let col = null;
    for (const u of w.units.values()) {
      if (u.hp <= 0 || !/tank/.test(u.def.id) || !(u.speedNow > 1)) continue;
      const near = w.spatial.query(u.pos.x, u.pos.z, 70).filter((o) => o.owner === u.owner && o.hp > 0);
      const tanks = near.filter((o) => /tank/.test(o.def.id) && o.speedNow > 1).length;
      const foot = near.filter((o) => o.def.id === 'infantry').length;
      // (`cars`: all vehicles about it, `gap`: how near two of them are to each other: where many meet some drive into each other)
      const cars = near.filter((o) => o.def.kind === 'vehicle');
      const gap = Math.min(60, ...cars.flatMap((o, i) => cars.slice(i + 1).map((q) => Math.hypot(o.pos.x - q.pos.x, o.pos.z - q.pos.z))));
      if (!col || tanks * 2 + Math.min(foot, 4) > col.n) col = { n: tanks * 2 + Math.min(foot, 4), gap, cars: cars.length, hidden: hidden(w, u.pos.x, u.pos.z), x: u.pos.x, z: u.pos.z, heading: u.heading, tanks, foot, unit: u.id };
    }
    if (col) events.push({ k: 'tanks', t, open: inOpen(w, col.x, col.z) && inOpen(w, col.x + Math.cos(col.heading) * 50, col.z + Math.sin(col.heading) * 50), ...col });
    // Squadrons under way: the warships about a large one that steer as it does, and what else swims there.
    for (const s of w.ships) {
      if (s.hp <= 0 || !['battleship', 'carrier'].includes(s.def.id)) continue;
      const near = w.ships.filter((o) => o.hp > 0 && Math.hypot(o.pos.x - s.pos.x, o.pos.z - s.pos.z) < 260);
      const n = near.filter((o) => o.owner === s.owner && ['battleship', 'carrier', 'destroyer'].includes(o.def.id) && Math.cos(o.heading - s.heading) > 0.85).length;
      if (n >= 3) events.push({ k: 'fleet', t, x: s.pos.x, z: s.pos.z, heading: s.heading, unit: s.id, n, others: near.length - n });
    }
  };
})();
