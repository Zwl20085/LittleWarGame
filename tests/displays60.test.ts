import { readdirSync, readFileSync, statSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { registerOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { thinkCommanders } from '../src/sim/groups/groupCommanders';
import type { CommandFail } from '../src/sim/commands';
import { ARRIVAL, homeArrival } from '../src/sim/capitalState';
import { BODY_UNITS } from '../src/sim/commandTable';
import type { Match } from '../src/sim/sim';
import type { Faction, FortKind } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { staffLine } from '../src/ui/groupsPanel';
import { applySetDirective } from '../src/sim/commands/directive';
import { textIn } from '../src/ui/i18n';
import { minimapOrders } from '../src/ui/minimapOrders';

/** Displays the new command structure had lost, and texts that were missing (6.0). */
const data = loadGameData();
const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 5000, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_displays60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [], rivers: [] });
let match: Match;
let w: World;
beforeEach(() => { match = emptyMatch(data, map, places, 1, 300, 1); w = match.world; });

describe('an enemy army on its way to the capital', () => {
  const come = (ours: (p: { x: number }) => boolean = () => true) => homeArrival(w, 0, ours);
  const march = (n: number, x: number, heading = Math.PI, seen = true): void => {
    for (let i = 0; i < n; i++) {
      const u = w.spawnUnit(1, 'infantry', { x, z: 1480 + i * 10 }, {});
      u.moving = true; u.speedNow = 1.5; u.heading = heading;
      if (seen) w.visibleTo[0].add(u.id);
    }
  };
  it('says when a body of it is here, by its way and pace', () => {
    march(6, 1060);
    const a = come()!;
    expect(a.units).toBe(6);
    const s = ((1000 - w.data.rules.victory.siege_blocks_production_radius_m!) * ARRIVAL.detour) / 1.5;
    expect(a.etaS).toBeGreaterThan(s * 0.97);
    expect(a.etaS).toBeLessThan(s * 1.03);
  });
  it('says nothing of scouts, of an army going elsewhere or standing, or of one far off', () => {
    march(BODY_UNITS - 1, 1060);
    expect(come()).toBeNull();
    march(6, 1200, 0);
    expect(come()).toBeNull();
    march(6, 3500);
    expect(come()).toBeNull();
    for (const u of w.units.values()) { u.heading = Math.PI; u.moving = false; }
    expect(come()).toBeNull();
  });
  it('and nothing of one the side does not know of', () => {
    (w.config as { infoMode: string }).infoMode = 'fog';
    march(6, 1060, Math.PI, false);
    expect(come()).toBeNull();
    for (const u of w.units.values()) w.visibleTo[0].add(u.id);
    expect(come()).not.toBeNull();
  });
  it('nor of one that stands on the line or beyond it: only who has come through', () => {
    march(6, 1060);
    expect(come((p) => p.x < 1000)).toBeNull();
  });
});

describe('the side\'s commanders in the list of groups', () => {
  it('one who fell: how many are left and the seconds until the next', () => {
    const f = w.factions[0];
    for (let i = 0; i < 24; i++) w.spawnUnit(0, 'infantry', { x: 1500 + (i % 6) * 15, z: 1500 + Math.floor(i / 6) * 15 }, {});
    f.p = 1e5; f.m = 1e5;
    for (let i = 0; i < 6; i++) { thinkGroups(w, f); thinkCommanders(w, f); }
    const before = staffLine(w, 0)!;
    expect(before.n).toBeGreaterThan(0);
    const c = [...w.unitsOf(0)].find((u) => u.def.id === 'commander')!;
    c.hp = 0; w.removeDead();
    thinkCommanders(w, f);
    const after = staffLine(w, 0)!;
    expect([after.n, after.all]).toEqual([before.n - 1, before.all]);
    expect(registerOf(f).staff!.due).toContain(w.time + data.rules.command.commander_respawn_seconds);
  });
  it('the seconds count down; nobody missing: no seconds', () => {
    const f = w.factions[0];
    const reg = registerOf(f);
    reg.staff = { seen: 2, due: [w.time + 45] };
    expect(staffLine(w, 0)).toEqual({ n: 2, all: 3, due: 45 });
    reg.staff = { seen: 3, due: [] };
    expect(staffLine(w, 0)).toEqual({ n: 3, all: 3, due: null });
  });
});

describe('orders on the minimap', () => {
  it('the operation\'s arms, the arrows and lines drawn; no single group\'s way, no finished arrow', () => {
    const option = { id: 7, kind: 'single', entry: { x: 0, z: 0 }, axis: [{ x: 600, z: 0 }, { x: 900, z: 900 }], enemy: 1 };
    const task = { kind: 'attack', byPlayer: false, area: { a: { x: 900, z: 900 }, b: { x: 900, z: 1000 } } };
    const axis = (id: number, state: string): object => ({ id, axis: [{ x: 0, z: 0 }, { x: 500, z: 500 }], force: [1], state, reason: '', issuedAt: 0 });
    const f = {
      id: 0, forcePlan: { given: { 3: 'attack:7' }, op: { option, phase: 'assault', since: 0 } }, groups: { list: [{ id: 3, members: [1], centre: { x: 0, z: 500 }, task }] },
      command: { tasks: { list: [axis(1, 'active'), axis(2, 'done')] } }, drawn: { lines: [{ id: 1, points: [{ x: 0, z: 0 }, { x: 0, z: 400 }] }] },
    } as unknown as Faction;
    const o = minimapOrders(f);
    expect(o.arrows.map((a) => a.mine)).toEqual([false, true]);
    expect(o.arrows[0].points).toHaveLength(3);
    expect(o.lines).toHaveLength(1);
  });
});

describe('the same directive again', () => {
  it('keeps the direction already named, also with force; another directive or another direction does not', () => {
    const f = w.factions[0];
    const give = (c: object): void => { expect(applySetDirective(match, f, { type: 'setDirective', kind: 'offensive', ...c })).toEqual({ ok: true }); };
    give({ axis: { x: 3000, z: 1500 } });
    const axis = f.directive.axis!;
    expect(axis.x).toBeGreaterThan(2900);
    give({ force: true });
    expect([f.directive.axis, f.directive.forced]).toEqual([axis, true]);
    give({ axis: { x: 2000, z: 1500 } });
    expect(f.directive.axis!.x).toBeLessThan(2100);
    give({ kind: 'defend' });
    expect(f.directive.axis).toBeNull();
    give({});
    expect(f.directive.axis).toBeNull();
  });
  it('a line named again is not a second zone', () => {
    const f = w.factions[0];
    applySetDirective(match, f, { type: 'setDirective', kind: 'fortify', line: { a: { x: 1500, z: 1400 }, b: { x: 1500, z: 1600 } } });
    const n = f.zones.length;
    applySetDirective(match, f, { type: 'setDirective', kind: 'fortify', force: true });
    expect([f.zones.length, !!f.directive.line, f.directive.forced]).toEqual([n, true, true]);
  });
});

describe('texts', () => {
  const both = (key: string): string[] => (['zh', 'en'] as const).filter((l) => textIn(l, key) === undefined).map((l) => `${key} (${l})`);
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = `${dir}/${n}`; return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []; });
  const src = files('src/sim').map((p) => readFileSync(p, 'utf8')).join('\n');

  it('every note the simulation can log has one in both languages', () => {
    const whole = [...new Set([...src.matchAll(/'(log\.[\w.]*\w)'/g)].map((m) => m[1]))];
    expect(whole.length).toBeGreaterThan(80);
    // the keys put together at run time: every one of them must be listed here with its endings
    const ends: Record<string, string[]> = {
      'log.directive.': ['offensive', 'advance', 'defend', 'fortify', 'contract'],
      'log.op.begun.': ['single', 'single.bare', 'envelop', 'envelop.bare'],
      'log.op.done.': [], 'log.op.end.': [],
    };
    const camel = (s: string): string => s.replace(/ (\w)/g, (_, c: string) => c.toUpperCase());
    const news = readFileSync('src/sim/groups/opNews.ts', 'utf8');
    for (const [name, to] of [['DONE', 'log.op.done.'], ['WHY', 'log.op.end.']] as const) {
      const list = new RegExp(`const ${name}\\b[^\\n]*?\\[([^\\]]*)\\]`).exec(news);
      ends[to] = [...list![1].matchAll(/'([^']+)'/g)].map((m) => camel(m[1]));
      expect(ends[to].length).toBeGreaterThan(1);
    }
    const parts = [...new Set([...src.matchAll(/`(log\.[\w.]*)\$\{/g)].map((m) => m[1]))];
    expect(parts.filter((p) => !(p in ends))).toEqual([]);
    const keys = [...whole, ...Object.entries(ends).flatMap(([p, e]) => e.map((x) => p + x))];
    expect(keys.flatMap(both)).toEqual([]);
  });
  it('every kind of work has a name', () => {
    const kinds: Record<FortKind, true> = {
      field_cover: true, mg_bunker: true, trench: true, sandbag: true, pontoon: true, pillbox: true, bunker: true, fortress: true, at_emplacement: true,
      strongpoint: true, minefield: true, mg_nest: true, gun_casemate: true, mg_cupola: true, gun_fort: true, wire: true,
    };
    expect(Object.keys(kinds).flatMap((k) => both(`work.${k}`))).toEqual([]);
  });
  it('every reason an order is refused for has one', () => {
    const list = /export type CommandFail =([\s\S]*?);/.exec(readFileSync('src/sim/commands.ts', 'utf8'))![1];
    const fails = [...list.matchAll(/'(\w+)'/g)].map((m) => m[1] as CommandFail);
    expect(fails.length).toBeGreaterThan(30);
    expect(fails.flatMap((k) => both(`fail.${k}`))).toEqual([]);
  });
});
