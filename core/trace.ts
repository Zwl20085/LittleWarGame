// Who writes a field of a unit in the TypeScript core at a tick: core/run.sh trace <factions> <seed> <size> <info> <tick> <index in aliveUnits> <field>
import { readFileSync } from 'node:fs';
import { buildGameData } from '../src/data/loader';
import { createMatch, step } from '../src/sim/sim';

const [factions, seed, mapSize, infoMode, tick, at, field] = process.argv.slice(2);
const data = buildGameData(readFileSync('docs/data/units.csv', 'utf8'), readFileSync('docs/data/weapons.csv', 'utf8'), readFileSync('docs/data/rules.json', 'utf8'));
const m = createMatch(data, { mapId: 'generated', mapSize, factions: Number(factions), infoMode, seed: Number(seed), difficulty: 'normal', playerSlot: 0, spectate: true } as never);
for (let i = 1; i < Number(tick); i++) { step(m); m.world.fx.length = 0; }
const u = m.world.aliveUnits[Number(at)] as unknown as Record<string, unknown>;
let v = u[field];
console.log('unit', u.id, (u.def as { id: string }).id, field, JSON.stringify(v)?.slice(0, 200));
Object.defineProperty(u, field, { get: () => v, set: (x) => { v = x; console.log('=', JSON.stringify(x)?.slice(0, 200), new Error().stack!.split('\n').slice(2, 9).map((l) => l.trim().replace(/\(.*\/src\//, '(')).join('\n    ')); } });
step(m);
