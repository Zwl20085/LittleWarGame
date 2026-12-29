// A player who orders at random, some of it impossible: every command must do the same in both cores.
import type { Command } from '../src/sim/commands';
import { LEVELS } from '../src/sim/orderPriority';
import type { World } from '../src/sim/world';
import type { V2 } from '../src/sim/vec';

export function player(seed: number): (w: World) => Command {
  let s = seed;
  const r = (): number => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; const t = Math.imul(s ^ (s >>> 12), 0x297a2d39); return ((t ^ (t >>> 15)) >>> 0) / 2 ** 32; };
  const one = <T>(l: readonly T[]): T => l[Math.floor(r() * l.length)];
  const yes = (p = 0.5): boolean => r() < p;
  return (w) => {
    const f = w.factions[0];
    const own = w.aliveUnits.filter((u) => u.owner === 0), foe = w.aliveUnits.filter((u) => u.owner !== 0);
    const at = (): V2 => { const p = one(yes(0.7) ? w.objectives : w.aliveUnits).pos; return { x: p.x + (r() - 0.5) * 120, z: p.z + (r() - 0.5) * 120 }; };
    const near = (p: V2, m: number): V2 => ({ x: p.x + (r() - 0.5) * m, z: p.z + (r() - 0.5) * m });
    const some = (kind?: string): number[] => { const l = kind ? own.filter((u) => u.def.id.includes(kind)) : own; return l.length ? Array.from({ length: 1 + Math.floor(r() * 6) }, () => one(l).id) : []; };
    const unitId = one(w.data.unitOrder), groups = f.groups?.list ?? [], level = one(LEVELS), placeId = one(w.places).id, on = yes();
    const p = at();
    const any = one<() => Command>([
      () => ({ type: 'setWeight', unitId, weight: Math.floor(r() * 5) }), () => ({ type: 'setCap', unitId, cap: Math.floor(r() * 30) }), () => ({ type: 'togglePause', unitId }),
      () => ({ type: 'queueUnit', unitId, ...(yes() ? { placeId } : {}) }), () => ({ type: 'buildEcon', placeId, kind: one(['factory', 'airfield'] as const) as never }), () => ({ type: 'resetProduction', ...(yes() ? { unitId } : {}) }),
      () => ({ type: 'cancelOrder', orderId: f.orders[0]?.id ?? 1 }), () => ({ type: 'cancelQueued', queueId: Math.floor(r() * 5) }), () => ({ type: 'setAlloc', alloc: [0.5, 0.3, 0.2] }),
      () => ({ type: one(['setAuto', 'setAutoInvest', 'setAutoResearch', 'setAutoEngineering', 'setAutoCommand', 'setAutoAir', 'setAutoArtillery', 'setAutoFleet'] as const), on: yes(0.8) }),
      () => ({ type: 'setGroupCount', kind: 'raid', n: yes() ? null : 2 }), () => ({ type: 'setGroupCount', kind: one(['salvo', 'missile', 'salvo'] as const), n: yes() ? null : 1 }), () => ({ type: 'raiseWing', kind: one(['recon', 'fighter', 'attack', 'bomber'] as const), ...(yes(0.3) ? { placeId } : {}) }),
      ...Array.from({ length: 2 }, () => (): Command => ({ type: 'wingOrder', wingIds: w.wings.length ? [one(w.wings).id] : [1], order: one(['go', 'go', 'target', 'target', 'plane', 'home', 'ground', 'resume', 'disband', 'base'] as const), ...(yes(0.9) ? { pos: p } : {}), ...(yes() ? { placeId: one(w.econ).placeId } : {}), ...(w.planes.length ? { planeId: one(w.planes).id } : {}), ...(yes(0.8) && foe.length ? { targetId: one(yes(0.7) ? foe : own.length ? own : foe).id } : {}) })),
      () => ({ type: 'setLock', index: 1, locked: on }), () => ({ type: 'resetAlloc' }),
      () => ({ type: 'setDirective', kind: one(['offensive', 'advance', 'defend', 'contract'] as const), ...(yes() ? { axis: p } : {}), ...(yes(0.3) ? { force: on } : {}) }),
      ...Array.from({ length: 6 }, () => (): Command => ({ type: 'unitOrder', unitIds: some(), order: one(['move', 'moveHold', 'attackMove', 'retreat', 'hold', 'face', 'resume'] as const), ...(yes(0.9) ? { pos: p } : {}), ...(yes(0.3) ? { queue: true } : {}) })),
      () => ({ type: 'focus', unitIds: some(), targetId: foe.length ? one(foe).id : 1 }), () => ({ type: 'holdRockets', unitIds: some('rocket'), on }), () => ({ type: 'holdTow', unitIds: some('gun'), on }),
      () => ({ type: 'research', upgradeId: one(Object.keys(w.data.rules.upgrades.items)) }), () => ({ type: 'cancelResearch' }), () => ({ type: 'buildRoad', a: p, b: near(p, 200) }), () => ({ type: 'repairRail', lineId: Math.floor(r() * 6) }),
      () => ({ type: 'extendRail', stationIdx: 0, to: Math.floor(r() * w.objectives.length) }), () => ({ type: 'extendRail', stationIdx: w.transport?.stations.find((s) => s.placeIdx === -1)?.id ?? 0, to: -1, at: near(p, 300) }),
      () => ({ type: 'drawDefenceLine', points: [p, near(p, 200), near(p, 300)], ...(yes(0.3) ? { flip: true } : {}) }), () => ({ type: 'cancelDefenceLine', lineId: 1 }),
      () => ({ type: 'drawAttackArrow', points: [near(p, 400), p], ...(yes() ? { unitIds: some() } : {}), level }), () => ({ type: 'cancelAttackArrow', taskId: 1 }),
      ...Array.from({ length: 3 }, () => (): Command => ({ type: 'groupTask', groupId: groups.length ? one(groups).id : 1, task: one(['hold', 'attack', 'reserve', 'withdraw', 'none'] as const), pos: p, level })),
      () => ({ type: 'setPriority', target: one(['arrow', 'line', 'barrage', 'job', 'unit'] as const), id: 1, level, kind: 'repair', unitIds: some() }), () => ({ type: 'orderBarrage', a: p, b: near(p, 100), halfW: 30, ...(yes() ? { rounds: 4 } : {}), ...(yes(0.3) ? { arm: yes() ? 'salvo' as const : 'rail' as const } : {}) }),
      () => ({ type: 'cancelBarrage', missionId: 1 }), () => ({ type: 'prepareDemolition', site: 0, unitIds: some('engineer'), blow: on }), () => ({ type: 'blowBridge', site: 0 }), () => ({ type: 'cancelDemolition', site: 0 }), () => ({ type: 'buildPontoon', pos: p }), () => ({ type: 'cancelPontoon', fortId: 1 }),
      () => ({ type: 'buildShip', unitId, placeId }), () => ({ type: 'cancelShip', orderId: 1 }), () => ({ type: 'seaLane', placeId, wish: one(['on', 'off', null] as const) }), () => ({ type: 'pact', act: one(['ask', 'accept', 'refuse', 'end'] as const), to: 1 + Math.floor(r() * 3) }),
    ])();
    return any;
  };
}
