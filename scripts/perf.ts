import { readFileSync } from 'node:fs';
import { buildGameData } from '../src/data/loader';
import { createMatch, step } from '../src/sim/sim';
import { NavGrid } from '../src/sim/nav';
import { groupOf, groupsOf } from '../src/sim/groups/battleGroups';
import { populationCap } from '../src/sim/production';
const data = buildGameData(readFileSync('docs/data/units.csv', 'utf8'), readFileSync('docs/data/weapons.csv', 'utf8'), readFileSync('docs/data/rules.json', 'utf8'));
const mapId = (process.argv[2] ?? 'four_cities') as 'four_cities' | 'generated';
const secs = Number(process.argv[3] ?? 90);
// SIZE=large picks the large generated map (default medium).
const mapSize = process.env.SIZE === 'large' ? 'large' : 'medium';
const m = createMatch(data, { mapId, mapSize, factions: 4, infoMode: 'open', seed: Number(process.argv[4] ?? 7), difficulty: 'normal', playerSlot: 0, spectate: true });
const w = m.world;
const t0 = performance.now();
const stuckMap = new Map<number, { x: number; z: number; t: number }>();
import { Ground } from '../src/sim/terrain';
let lastBuilds = 0;
// Report every 60 s of game time: mean ms/tick and flow-field builds/s over the window.
const WINDOW = 1200;
// Per-tick cost distribution: the worst ticks are what stall frames at 8x, not the mean.
const tickMs = new Float64Array(20 * secs);
for (let i = 0; i < 20 * secs; i++) {
  const ts = performance.now();
  step(m); w.fx.length = 0;
  tickMs[i] = performance.now() - ts;
  if (i % WINDOW === WINDOW - 1) {
    let winMs = 0;
    for (let k = i - WINDOW + 1; k <= i; k++) winMs += tickMs[k];
    const held = w.factions.map((f) => w.objectives.filter((o) => o.owner === f.id).length).join('/');
    const inc = w.factions.map((f) => `${Math.round(f.incomeP)}p${Math.round(f.incomeM)}m`).join(' ');
    const arty = w.log.filter((l) => l.key === 'log.unitLost' && (l.params.unit === 'howitzer' || l.params.unit === 'mortar')).length;
    const spear = w.log.filter((l) => l.key === 'log.spearhead').length;
    const modes = w.factions.map((f) => groupsOf(w, f.id).map((g) => (g.task?.kind ?? '-')[0]).join('')).join(' ');
    let stuck = 0, stuckFord = 0, stuckWater = 0;
    for (const u of w.units.values()) {
      if (u.fixed || u.hp <= 0) continue;
      const prev = stuckMap.get(u.id);
      const wants = u.path.length > 0 && u.targetId === null;
      if (prev && wants && Math.hypot(u.pos.x - prev.x, u.pos.z - prev.z) < 3) {
        stuck++;
        let ford = false, water = false;
        for (let a = 0; a < 6.28; a += 0.8) { const g = w.terrain.groundAt(u.pos.x + Math.cos(a) * 25, u.pos.z + Math.sin(a) * 25); if (g === Ground.Ford) ford = true; if (g === Ground.Water) water = true; }
        if (ford) stuckFord++; else if (water) stuckWater++;
      }
      stuckMap.set(u.id, { x: u.pos.x, z: u.pos.z, t: w.time });
    }
    const bridges = w.forts.filter((x) => x.kind === 'pontoon').map((x) => Math.round(x.progress * 100)).join(',');
    const all = [...w.units.values()].filter((u) => !u.fixed && u.hp > 0);
    const crowd = all.reduce((a, u) => a + w.spatial.query(u.pos.x, u.pos.z, 30).filter((o) => o.owner === u.owner).length - 1, 0) / Math.max(1, all.length);
    const raidN = all.filter((u) => groupOf(w, u)?.task?.kind === 'raid').length, guardN = all.filter((u) => groupOf(w, u)?.task?.kind === 'block').length;
    const raids = w.log.filter((l) => l.key === 'log.raidLaunched').length;
    const trucksLost = w.log.filter((l) => l.key === 'log.unitLost' && l.params.unit === 'supply_truck').length;
    console.log(`t=${Math.round(w.time)}s units ${w.units.size} ${(winMs / WINDOW).toFixed(2)}ms/tick ${(winMs * 1000 / WINDOW / Math.max(1, w.units.size)).toFixed(2)}us/unit ff ${((NavGrid.builds - lastBuilds) / (WINDOW / 20)).toFixed(2)}/s held ${held} inc ${inc} lost ${w.factions.map((f) => f.lostUnits).join('/')} R ${w.factions.map((f) => Math.round(f.resolve)).join('/')} pop ${w.factions.map((f) => f.popPresent + '+' + f.popReserved).join('/')} stock ${w.factions.map((f) => Math.round(f.p) + '|' + Math.round(f.m)).join(' ')} artyLost ${arty} trucksLost ${trucksLost} raids ${raids} onRaid ${raidN} guards ${guardN} crowd ${crowd.toFixed(1)} stuck ${stuck}(ford ${stuckFord} water ${stuckWater}) pontoons [${bridges}] popCap ${w.factions.map((f) => populationCap(w, f)).join('/')} spear ${spear} modes ${modes}`);
    lastBuilds = NavGrid.builds;
  }
}
console.log(`units ${w.units.size} perTick ${((performance.now() - t0) / (20 * secs)).toFixed(1)}ms`);
{
  // Skip the first minute (warm-up / JIT) for the distribution.
  const sorted = Array.from(tickMs.subarray(Math.min(tickMs.length, 1200))).sort((a, b) => a - b);
  const q = (p: number): string => (sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0).toFixed(1);
  console.log(`tick ms p50 ${q(0.5)} p90 ${q(0.9)} p99 ${q(0.99)} max ${(sorted[sorted.length - 1] ?? 0).toFixed(1)} (over ${sorted.length} ticks after warm-up)`);
  // The slowest ticks with their phase in the 2 s / 1 s schedules (which periodic job spiked).
  const worst = Array.from(tickMs).map((ms, i) => ({ ms, i })).filter((x) => x.i >= 1200).sort((a, b) => b.ms - a.ms).slice(0, 10);
  console.log('slowest ticks:', worst.map((x) => `#${x.i} ${x.ms.toFixed(1)}ms (t%40=${x.i % 40} t%20=${x.i % 20})`).join(', '));
  console.log('field cache: builds', NavGrid.builds, 'evictions', NavGrid.evictions, 'rebuilds of evicted', NavGrid.rebuilds, `(${(100 * NavGrid.rebuilds / Math.max(1, NavGrid.builds)).toFixed(0)} %)`, 'distinct goals', NavGrid.goalCells.size, 'warms', (NavGrid as unknown as { fieldWarms?: number }).fieldWarms ?? '-');
}
const trucks = [...w.units.values()].filter((u) => u.def.id === 'supply_truck');
const states: Record<string, number> = {};
for (const t of trucks) states[t.truckState] = (states[t.truckState] ?? 0) + 1;
const nonTruck = [...w.units.values()].filter((u) => !u.fixed && u.def.id !== 'supply_truck');
console.log('trucks', trucks.length, JSON.stringify(states), 'avgAmmo', (nonTruck.reduce((a, u) => a + u.ammo, 0) / nonTruck.length).toFixed(2), 'supplied', (nonTruck.filter((u) => u.supplied).length / nonTruck.length).toFixed(2), 'depot', w.factions.map((f) => Math.round(f.depot)).join('/'));
console.log('raids', w.log.filter((l) => l.key === 'log.raid').length, 'convoyThreat', w.log.filter((l) => l.key === 'log.convoyThreat').length, 'trucksLost', w.log.filter((l) => l.key === 'log.unitLost' && l.params.unit === 'supply_truck').length);
console.log('fieldBuilds', NavGrid.builds, 'perSec', (NavGrid.builds / secs).toFixed(2), 'hits', NavGrid.fieldHits, 'expanded', NavGrid.expanded);
