import { groupOf, groupsOf, nameParts } from '../sim/groups/battleGroups';
import { COMMAND6_AB, type BattleGroup } from '../sim/groups/contracts';
import type { V2 } from '../sim/vec';
import type { World } from '../sim/world';
import { lang, t, unitShortName, weaponName } from './i18n';

/** A battle group's name in the player's language (the sim keeps a token: battleGroups.nameParts). */
export function groupLabel(g: BattleGroup): string {
  const p = nameParts(g);
  return t(`group.name.${p.kind}`, { n: p.n });
}

/** The battle group a unit is in, or leads. */
const bodyOf = (world: World, u: { id: number; owner: number }): BattleGroup | undefined => groupOf(world, u.id) ?? groupsOf(world, u.owner).find((x) => x.commanderId === u.id);

/**
 * 6.0 battle groups: under whose order a unit stands through its group (the snapshot carries the group, not the unit's order):
 * the player's arrow, line or own task, or the HQ's; the task; its level. Null: no group, or the group has no task.
 */
export function bodyOrder(world: World, u: { id: number; owner: number }): { who: string; task: string; level: number } | null {
  const g = COMMAND6_AB.on ? bodyOf(world, u) : undefined;
  if (!g?.task) return null;
  const b = world.factions[g.owner].groups?.bound?.[g.id];
  const who = !g.task.byPlayer ? t('prio.group.hq') : b ? `${t(b.kind === 'arrow' ? 'prio.band.arrow' : 'prio.group.line')} #${b.id}` : t('prio.group.you');
  return { who, task: t(`group.task.${g.task.kind}`), level: g.task.level };
}

/**
 * What a unit belongs to, for the panels: with the 6.0 battle groups its group (or "-": a truck, a commander who leads
 * none), else its front.
 */
export function bodyLabel(world: World, u: { id: number; owner: number; frontId?: number }): string {
  if (!COMMAND6_AB.on) return frontLabel(world, u.owner, u.frontId ?? -1);
  const g = bodyOf(world, u);
  return g ? groupLabel(g) : '—';
}

/** Where a point is, for the lists of works: with the battle groups the nearest group, else the nearest front. */
export function nearestBodyLabel(world: World, owner: number, at: V2): string | null {
  if (COMMAND6_AB.on) {
    let best: BattleGroup | null = null;
    for (const g of groupsOf(world, owner)) if (g.members.length > 0 && (!best || Math.hypot(g.centre.x - at.x, g.centre.z - at.z) < Math.hypot(best.centre.x - at.x, best.centre.z - at.z))) best = g;
    return best ? groupLabel(best) : null;
  }
  const fs = world.factions[owner]?.fronts ?? [];
  const near = [...fs].sort((a, b) => Math.hypot(a.front.x - at.x, a.front.z - at.z) - Math.hypot(b.front.x - at.x, b.front.z - at.z) || a.id - b.id)[0];
  return near ? frontLabel(world, owner, near.id) : null;
}

export function factionLabel(world: World, f: number): string {
  const fac = world.factions[f];
  if (!fac) return '?';
  const city = world.map.cities[fac.cityIdx].name[lang()];
  return t('faction', { roman: fac.roman, city }) + (fac.isPlayer ? t('you') : '');
}

export function objectiveLabel(world: World, id: string): string {
  // 2.2 production places: a capital is `cap:<faction>`.
  if (id.startsWith('cap:')) {
    const fac = world.factions[Number(id.slice(4))];
    return fac ? world.map.cities[fac.cityIdx].name[lang()] : id;
  }
  const o = world.objectives.find((x) => x.id === id);
  return o ? o.name[lang()] : id;
}

/** Translate a log/reason param bag into display strings. */
export function localizeParams(world: World, params: Record<string, string | number>): Record<string, string | number> {
  const out: Record<string, string | number> = { ...params };
  if (typeof params.unit === 'string') out.unit = unitShortName(params.unit);
  if (typeof params.weapon === 'string') out.weapon = weaponName(params.weapon);
  if (typeof params.bld === 'string') out.bld = t(`econ.${params.bld}`);
  if (typeof params.upg === 'string') out.upg = t(`upg.${params.upg}`);
  if (typeof params.group === 'string') { const [kind, n] = params.group.split(':'); out.group = t(`group.name.${kind}`, { n }); }
  if (typeof params.point === 'string') out.point = objectiveLabel(world, params.point);
  if (typeof params.into === 'string') out.into = objectiveLabel(world, params.into);
  if (typeof params.city === 'number') out.city = factionLabel(world, params.city);
  out.place = out.city ?? out.point ?? out.place ?? '—'; // (either of the two: the HQ's answer to a directive)
  if (typeof params.f === 'number') out.f = factionLabel(world, params.f);
  if (typeof params.reason === 'string') out.reason = t(`reason.${params.reason}`);
  if (typeof params.feature === 'number') {
    const feat = (world.map.features ?? [])[params.feature];
    out.feature = feat ? feat.name[lang()] : t('feat.here');
  }
  if (typeof params.kind === 'string') { const work = t(`work.${params.kind}`); out.kind = work === `work.${params.kind}` ? t(`feat.${params.kind}`) : work; } // (a work, or a feature of the ground)
  return out;
}

const ORDINAL = ['', ' II', ' III', ' IV', ' V', ' VI', ' VII', ' VIII'];

/**
 * Display name of a front: the settlement it is named after, else "Front N". Two fronts named
 * after the same place (2.1: the player opens fronts anywhere) get II, III… by creation order.
 */
export function frontLabel(world: World, faction: number, frontId: number): string {
  const fronts = world.factions[faction]?.fronts ?? [];
  const s = fronts.find((x) => x.id === frontId);
  if (!s) return t('front.none');
  if (!s.name) return t('front.numbered', { n: s.id + 1 });
  const dup = fronts.filter((x) => x.name === s.name && x.id < s.id).length;
  return t('front.named', { place: objectiveLabel(world, s.name) }) + (ORDINAL[dup] ?? ` ${dup + 1}`);
}

/** Resolve the world `(x, z)` location associated with a log entry's parameter bag, if any. */
export function logPosition(world: World, faction: number, params: Record<string, string | number>): V2 | null {
  if (typeof params.x === 'number' && typeof params.z === 'number') return { x: params.x, z: params.z };
  const pt = typeof params.point === 'string' && params.point ? params.point : typeof params.into === 'string' && params.into ? params.into : '';
  if (pt) {
    if (pt.startsWith('cap:')) {
      const f = Number(pt.slice(4));
      return world.factions[f] ? world.hqPos(f) : null;
    }
    const o = world.objectives.find((x) => x.id === pt);
    if (o) return o.pos;
  }
  if (typeof params.feature === 'number') {
    const feat = (world.map.features ?? [])[params.feature];
    if (feat) return feat.pos;
  }
  if (typeof params.city === 'number' && world.factions[params.city]) return world.hqPos(params.city);
  // (a `front` in a message is the old fronts'; no message of the battle groups carries one)
  const fronts = COMMAND6_AB.on ? [] : world.factions[faction]?.fronts ?? [];
  if (typeof params.front === 'number') {
    const s = fronts.find((x) => x.id === params.front);
    if (s) return s.front;
  }
  if (typeof params.front === 'string' && params.front) {
    const s = fronts.find((x) => x.name === params.front || frontLabel(world, faction, x.id) === params.front);
    if (s) return s.front;
  }
  return world.factions[faction] ? world.hqPos(faction) : null;
}
