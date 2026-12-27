import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { buildGameData } from '../src/data/loader';
import { createMatch } from '../src/sim/sim';
import { assignDoctrines, DOCTRINE_AB, DOCTRINE_IDS, doctrineCaps, doctrineKnown, doctrineWeights, investWeight, markContact } from '../src/sim/doctrines';
import { nextWanted, upgradePriority } from '../src/sim/upgrades';
import { doctrineDirective as directive, doctrinePhase } from '../src/sim/doctrineai';
import { zoneEngineerMul } from '../src/sim/econZoneAi';
import type { DoctrineId } from '../src/sim/types';
import type { World } from '../src/sim/world';
import type { Faction } from '../src/sim/types';
import { lookAround } from './fixtures/known';

const data = loadGameData();

function duel(doctrines: DoctrineId[], seed = 21, spectate = true): World {
  return createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate, doctrines }).world;
}

const doctrineDirective = (w: World, f: Faction): ReturnType<typeof directive> => { lookAround(w, f); return directive(w, f); };

/** Keep only `keep` combat units of faction `f` alive (army ratio set-up). */
function thin(w: World, f: number, keep: number): void {
  let n = 0;
  for (const u of w.aliveUnits) {
    if (u.owner !== f || u.fixed || u.def.id === 'supply_truck' || u.def.id === 'commander') continue;
    if (n++ >= keep) u.hp = 0;
  }
}

const at = (w: World, s: number): void => { w.tick = Math.round(s * w.tickHz); };

describe('doctrines: assignment (V30_SPEC §1)', () => {
  it('draws all four different doctrines for a 4-FFA, deterministically per seed', () => {
    for (const seed of [1, 7, 11, 13, 99]) {
      const a = assignDoctrines(seed, 4);
      expect(new Set(a).size).toBe(4);
      expect(assignDoctrines(seed, 4)).toEqual(a);
    }
    // Different seeds do not all give the same order.
    const orders = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((s) => assignDoctrines(s, 4).join()));
    expect(orders.size).toBeGreaterThan(1);
  });

  it('keeps explicit choices and fills random slots with the doctrines left', () => {
    const a = assignDoctrines(7, 4, ['random', 'blitz', 'random', 'blitz']);
    expect(a[1]).toBe('blitz');
    expect(a[3]).toBe('blitz');
    expect(a[0]).not.toBe('blitz');
    expect(a[2]).not.toBe('blitz');
    expect(a[0]).not.toBe(a[2]);
  });

  it('createMatch gives every faction its doctrine and an AI the doctrine production flavour', () => {
    const w = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 13, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
    expect(w.factions.map((f) => f.doctrine)).toEqual(assignDoctrines(13, 4));
    for (const f of w.factions) expect(f.personality).toBe(data.rules.doctrines!.profiles[f.doctrine].personality);
    expect(w.factions.every((f) => f.contactAt.length === 4 && f.contactAt.every((t) => t === -1))).toBe(true);
  });
});

describe('doctrines: profile levers', () => {

  it('the doctrine invest weight drives the zones: a builder keeps more engineers for them, a blitz does not', () => {
    const w = duel(['builder', 'blitz']);
    expect(investWeight(w, w.factions[0])).toBe(data.rules.doctrines!.profiles.builder.invest);
    expect(zoneEngineerMul(w, w.factions[0])).toBeCloseTo(1 + 0.4 * (data.rules.doctrines!.profiles.builder.invest - 1), 9);
    expect(zoneEngineerMul(w, w.factions[1])).toBe(1);
  });

  it('production weights and caps are scaled by the doctrine (blitz: armour, attrition: guns)', () => {
    const w = duel(['blitz', 'attrition']);
    const base = data.rules.proposed_defaults.production_unit_weights;
    expect(doctrineWeights(w, w.factions[0], base).medium_tank).toBeGreaterThan(base.medium_tank);
    const caps = data.rules.proposed_defaults.production_unit_caps;
    expect(doctrineCaps(w, w.factions[1], caps).howitzer).toBeGreaterThan(caps.howitzer);
    expect(w.factions[0].caps.medium_tank).toBeGreaterThan(caps.medium_tank);
  });

});

describe('doctrines: directive choice', () => {
  it('outmatched: builder defends then contracts, attrition fortifies', () => {
    const w = duel(['builder', 'attrition']);
    at(w, 200);
    thin(w, 0, 8);
    w.spatial.rebuild(w.aliveUnits);
    const b = doctrineDirective(w, w.factions[0]);
    expect(['defend', 'contract']).toContain(b?.kind);
    thin(w, 0, 2);
    expect(doctrineDirective(w, w.factions[0])?.kind).toBe('contract');
    const a = duel(['attrition', 'builder']);
    at(a, 200);
    thin(a, 0, 6);
    expect(doctrineDirective(a, a.factions[0])?.kind).toBe('fortify');
  });

  it('even armies before the doctrine offensive: advance', () => {
    const w = duel(['blitz', 'maneuver']);
    at(w, 60);
    expect(doctrineDirective(w, w.factions[0])).toEqual({ kind: 'advance', axis: null });
    expect(doctrineDirective(w, w.factions[1])).toEqual({ kind: 'advance', axis: null });
  });

  it('blitz: at the force ratio with a full army, one deep offensive on the enemy capital; called off when spent', () => {
    const w = duel(['blitz', 'builder']);
    const p = data.rules.doctrines!.profiles.blitz.offensive;
    at(w, p.after_s + 10);
    thin(w, 1, 6);
    const f = w.factions[0];
    f.command.fullness = 0.95;
    const c = doctrineDirective(w, f);
    expect(c?.kind).toBe('offensive');
    expect(c?.axis).toEqual(w.hqPos(1));
    expect(doctrinePhase(f)).toMatchObject({ phase: 'offensive', target: 1 });
    // Still on a little later; spent (army below break_share) → re-arm.
    at(w, p.after_s + 40);
    expect(doctrineDirective(w, f)?.kind).toBe('offensive');
    thin(w, 0, 3);
    expect(doctrineDirective(w, f)?.kind).not.toBe('offensive');
    expect(doctrinePhase(f).phase).toBe('idle');
  });

  it('maneuver: no battle without an isolated enemy force it can beat', () => {
    const w = duel(['maneuver', 'blitz']);
    at(w, 400);
    w.factions[0].command.fullness = 0.9;
    // Even armies, enemy massed at home: no decisive battle.
    const c = doctrineDirective(w, w.factions[0]);
    expect(c?.kind).toBe('advance');
  });
});

describe('doctrines: discovery and rules', () => {
  it('an enemy doctrine is known after the first battle or after reveal_s', () => {
    const w = duel(['builder', 'blitz']);
    at(w, 10);
    expect(doctrineKnown(w, 0, 1)).toBe(false);
    markContact(w, 0, 1);
    expect(doctrineKnown(w, 0, 1)).toBe(true);
    expect(doctrineKnown(w, 1, 0)).toBe(true);
    const v = duel(['builder', 'blitz']);
    at(v, data.rules.doctrines!.reveal_s);
    expect(doctrineKnown(v, 0, 1)).toBe(true);
  });

  it('rules.json doctrines are validated (unknown unit, bad mode)', () => {
    const rd = (f: string): string => readFileSync(`docs/data/${f}`, 'utf8');
    const rules = JSON.parse(rd('rules.json'));
    expect(Object.keys(rules.doctrines.profiles).sort()).toEqual([...DOCTRINE_IDS].sort());
    const bad = structuredClone(rules);
    bad.doctrines.profiles.blitz.production.panzer = 2;
    expect(() => buildGameData(rd('units.csv'), rd('weapons.csv'), JSON.stringify(bad))).toThrow(/unknown unit/);
    const bad2 = structuredClone(rules);
    bad2.doctrines.profiles.maneuver.offensive.mode = 'yolo';
    expect(() => buildGameData(rd('units.csv'), rd('weapons.csv'), JSON.stringify(bad2))).toThrow(/offensive.mode/);
  });
});

describe('doctrines: seams wired (WP-Y)', () => {
  /** A 4-FFA with attrition in slot 0 and builder in slot 1 (spectated: every slot is an AI; seed 7 has town-to-town lines). */
  const ffa = (): World => createMatch(data, {
    mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true,
    doctrines: ['attrition', 'builder', 'blitz', 'maneuver'],
  }).world;



  it('upgrades: a doctrine AI buys in its doctrine order (rules profile = upgrades.ts row); doctrines off = personality row', () => {
    const w = ffa();
    for (const f of w.factions) {
      expect(upgradePriority(f.doctrine)).toEqual(data.rules.doctrines!.profiles[f.doctrine].upgrades);
      expect(nextWanted(f, data.rules.upgrades!, w)).toBe(upgradePriority(f.doctrine)[0]);
    }
    DOCTRINE_AB.on = false;
    try {
      const f = w.factions[0];
      expect(nextWanted(f, data.rules.upgrades!, w)).toBe(upgradePriority(undefined, f.personality)[0]);
    } finally {
      DOCTRINE_AB.on = true;
    }
  });

});
