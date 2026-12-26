import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { createRequire } from 'node:module';
import { buildGameData } from './src/data/loader';
import * as sim from './src/sim/sim';
import * as movement from './src/sim/movement';
import * as column from './src/sim/column';
import * as fpi from './src/sim/groups/forcePlanInput';
import * as fp from './src/sim/groups/forcePlan';
import * as command6 from './src/sim/groups/command6';
import * as battleGroups from './src/sim/groups/battleGroups';
import * as snapshot from './src/sim/snapshot';
import * as works from './src/sim/works';
import * as formation from './src/sim/formationTable';
import * as sectors from './src/sim/sectors';
import * as supplyState from './src/sim/supplyState';
import * as wayTo from './src/sim/groups/wayTo';
import * as transport from './src/sim/transport';
import * as slope from './src/sim/slopeTable';
import * as contracts from './src/sim/groups/contracts';
import * as deckLane from './src/sim/deckLane';
import * as spatial from './src/sim/spatial';
import * as upg from './src/sim/upgradestats';
const [, , seed, secs, name] = process.argv;
const data = buildGameData(readFileSync('docs/data/units.csv', 'utf8'), readFileSync('docs/data/weapons.csv', 'utf8'), readFileSync('docs/data/rules.json', 'utf8'));
const m = sim.createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: Number(seed), difficulty: 'normal', playerSlot: 0, spectate: true } as any);
const S = { sim, movement, column, fpi, fp, command6, battleGroups, snapshot, works, formation, sectors, supplyState, wayTo, transport, slope, contracts, deckLane, spatial, upg, data, require: createRequire(process.cwd() + '/x.js') };
while (m.world.time < Number(secs)) { sim.step(m); m.world.fx.length = 0; }
writeFileSync(`${name}.ready`, String(m.world.aliveUnits.length));
const idle = (): void => { setTimeout(async () => {
  if (existsSync(`${name}.in`)) {
    renameSync(`${name}.in`, `${name}.run`); const o: string[] = [];
    try { const AF = Object.getPrototypeOf(async () => {}).constructor; await new AF('S', 'm', 'out', readFileSync(`${name}.run`, 'utf8'))(S, m, (...a: any[]) => o.push(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' '))); } catch (e: any) { o.push('ERR ' + e.stack); }
    writeFileSync(`${name}.tmp`, o.join('\n') + '\n'); renameSync(`${name}.tmp`, `${name}.out`);
  }
  if (existsSync(`${name}.quit`)) process.exit(0);
  idle(); }, 200); };
idle();
