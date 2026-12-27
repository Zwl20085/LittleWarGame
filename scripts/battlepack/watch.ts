import { groupsOf } from '../../src/sim/groups/battleGroups';
import type { BattleGroup } from '../../src/sim/groups/contracts';
import { RAID, type Raid } from '../../src/sim/groups/raidInput';
import type { World } from '../../src/sim/world';
import { dist, type V2 } from '../../src/sim/vec';

/**
 * WHAT THE COMMAND DOES IN A WHOLE WAR, watched once a second and only read: the raiding groups (how many, how far each raid came), the
 * anti-tank guns that are named for a tank and do not get to fire, the groups that stand still on an errand, the alarms of the capital.
 */
export interface SideWatch {
  raids: { begun: number; arrived: number; hits: number; byWhat: Record<string, number> };
  raiders: { formed: number; dissolved: number; most: number; /** Seconds with 0, 1, 2 ... groups; seconds the number wanted was above one; group-seconds at home fit and without a target, and refitting. */ seconds: number[]; wanted: number; idle: number; refit: number };
  guns: { named: number; fired: number; /** Named for over `NAMED_S` without having the tank under fire. */ stale: number };
  /** Groups on an errand that did not move for `STILL_S`: when, which, its task and state, where. */
  still: { t: number; group: string; task: string; state: string; reason: string; at: V2; homeM: number; men: number }[];
  alertS: number;
  besiegedS: number;
}
const NAMED_S = 60;
const STILL_S = 240;
const STILL_M = 25;
/** The tasks and states in which a group should get somewhere. */
const errand = (g: BattleGroup): boolean => !!g.task && (g.state === 'moving' || (g.state === 'gathering' && g.task.kind !== 'hold' && g.task.kind !== 'reserve' && g.task.kind !== 'garrison'));

export function watchCommand(w: World): { second(): void; result(): SideWatch[] } {
  const out: SideWatch[] = w.factions.map(() => ({ raids: { begun: 0, arrived: 0, hits: 0, byWhat: {} }, raiders: { formed: 0, dissolved: 0, most: 0, seconds: [], wanted: 0, idle: 0, refit: 0 }, guns: { named: 0, fired: 0, stale: 0 }, still: [], alertS: 0, besiegedS: 0 }));
  const raids = w.factions.map(() => new Map<number, { arrived: boolean; hits: number }>());
  const groups = w.factions.map(() => new Set<number>());
  const named = new Map<string, { since: number; told: boolean }>();
  const stood = new Map<number, { at: V2; since: number; task: number; told: boolean }>();
  return {
    second(): void {
      for (const f of w.factions) {
        if (!f.alive) continue;
        const o = out[f.id];
        const list = groupsOf(w, f.id);
        if (f.command.homeThreat.alert) o.alertS++;
        if (f.besieged) o.besiegedS++;
        const m = f.forcePlan?.raids;
        const rs = list.filter((g) => g.kind === 'raiders');
        for (const g of rs) if (!groups[f.id].has(g.id)) { groups[f.id].add(g.id); o.raiders.formed++; }
        for (const id of groups[f.id]) if (!rs.some((g) => g.id === id)) { groups[f.id].delete(id); o.raiders.dissolved++; }
        o.raiders.most = Math.max(o.raiders.most, rs.length);
        o.raiders.seconds[rs.length] = (o.raiders.seconds[rs.length] ?? 0) + 1;
        if ((m?.want ?? 1) > 1) o.raiders.wanted++;
        for (const g of rs) {
          const x = m?.by[g.id];
          if (x?.refit) o.raiders.refit++; else if (x?.idle) o.raiders.idle++;
          const now: Raid | undefined = x?.now;
          if (!now) continue;
          let r = raids[f.id].get(now.id);
          if (!r) { raids[f.id].set(now.id, (r = { arrived: false, hits: 0 })); o.raids.begun++; o.raids.byWhat[now.what] = (o.raids.byWhat[now.what] ?? 0) + 1; }
          const c = { x: (now.area.a.x + now.area.b.x) / 2, z: (now.area.a.z + now.area.b.z) / 2 };
          if (!r.arrived && dist(g.centre, c) <= RAID.guardR) { r.arrived = true; o.raids.arrived++; }
          const n = Object.keys(now.hit ?? {}).length;
          if (n > r.hits) { o.raids.hits += n - r.hits; r.hits = n; }
        }
        const live = new Set<string>();
        for (const g of list) for (const t of g.tanks ?? []) for (const id of t.by) {
          if (w.units.get(id)?.def.id !== 'at_gun') continue;
          const k = `${id}:${t.id}`;
          live.add(k);
          const n = named.get(k);
          if (!n) { named.set(k, { since: w.time, told: false }); o.guns.named++; }
          else if (t.bears) { if (n.since < Infinity) { n.since = Infinity; o.guns.fired++; } } else if (!n.told && w.time - n.since > NAMED_S) { n.told = true; o.guns.stale++; }
        }
        for (const k of named.keys()) if (w.units.get(Number(k.split(':')[0]))?.owner === f.id && !live.has(k)) named.delete(k);
        for (const g of list) {
          const s = stood.get(g.id);
          if (!errand(g) || !s || s.task !== g.task!.id || dist(s.at, g.centre) > STILL_M) { stood.set(g.id, { at: { ...g.centre }, since: w.time, task: g.task?.id ?? -1, told: false }); continue; }
          if (s.told || w.time - s.since < STILL_S) continue;
          s.told = true;
          o.still.push({ t: Math.round(w.time), group: g.name, task: g.task!.kind, state: g.state, reason: g.reason, at: { x: Math.round(g.centre.x), z: Math.round(g.centre.z) }, homeM: Math.round(dist(g.centre, w.hqPos(f.id))), men: g.members.length });
        }
      }
    },
    result: () => out,
  };
}
