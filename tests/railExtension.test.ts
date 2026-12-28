import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { cutLine, railRoute, railSecond, stationOwner } from '../src/sim/rail';
import { planTrack, TRACK, trackEndOk } from '../src/sim/railPlan';
import { createMatch, type Match } from '../src/sim/sim';
import { newCursor, type SnapshotCursor } from '../src/sim/snapshot';
import { Ground } from '../src/sim/terrain';
import { completeJob, jobFront, needTracks, startRailExtension, startRailRepair, thinkTransport, transportDuty, transportNeeds, transportSecond } from '../src/sim/transportjobs';
import { applyTransport, packTransport } from '../src/sim/transportsnap';
import { RAILHEAD } from '../src/sim/transportstate';
import { setDuty } from '../src/sim/engineerDuty';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

const data = loadGameData();
const make = (): Match => createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true });

/** A place in the open some 700 m from the capital's station a track reaches. */
function openPlace(w: World, from: V2, far = 700): V2 {
  for (let k = 0; k < 48; k++) {
    const a = (k / 48) * Math.PI * 2;
    const p = { x: from.x + Math.cos(a) * far, z: from.z + Math.sin(a) * far };
    if (trackEndOk(w, p) && !w.transport!.stations.some((s) => dist(s.pos, p) < 300) && planTrack(w, from, p, 1500).ok) return p;
  }
  throw new Error('no open place');
}

describe('engineers extend the railway', () => {
  let m: Match;
  let w: World;
  beforeAll(() => { m = make(); w = m.world; w.factions[0].m = 1e6; w.factions[0].p = 1e6; });

  const station = () => w.transport!.stations.find((s) => s.placeIdx === -1 - w.factions[0].cityIdx)!;

  it('the track winds over dry ground no railway of the map would refuse', () => {
    const at = openPlace(w, station().pos);
    const way = planTrack(w, station().pos, at, 1500);
    if (!way.ok) throw new Error(way.reason);
    expect(way.pts[0]).toEqual(station().pos);
    expect(dist(way.pts[way.pts.length - 1], at)).toBe(0);
    expect(way.len).toBeGreaterThanOrEqual(dist(station().pos, at) - 1e-6);
    for (const [a, b] of [[station().pos, at], [at, station().pos]]) {
      const q = planTrack(w, a, b, 1500);
      if (q.ok) for (const p of q.pts) if (dist(p, a) > TRACK.endM && dist(p, b) > TRACK.endM) expect(w.terrain.buildingH(p.x, p.z)).toBe(0);
    }
    for (let k = 1; k < way.pts.length; k++) for (const t of [0, 0.5]) {
      const x = way.pts[k - 1].x + (way.pts[k].x - way.pts[k - 1].x) * t;
      const z = way.pts[k - 1].z + (way.pts[k].z - way.pts[k - 1].z) * t;
      expect([Ground.Water, Ground.Ford]).not.toContain(w.terrain.groundAt(x, z));
    }
    // Too far, and a place in a river.
    expect(planTrack(w, station().pos, at, 300)).toEqual({ ok: false, reason: 'LENGTH' });
    const t = w.terrain;
    const wet = t.ground.findIndex((g) => g === Ground.Water);
    expect(trackEndOk(w, { x: (wet % t.nx) * t.cell, z: Math.floor(wet / t.nx) * t.cell })).toBe(false);
  });

  it('a railhead: several engineers lay it, it is paid for as it grows, trains run to it and the next track leaves from it', () => {
    const st = w.transport!;
    const at = openPlace(w, station().pos);
    const res = startRailExtension(w, 0, station().id, at);
    if (!res.ok) throw new Error(res.reason);
    const { job } = res;
    expect(w.factions[0].m).toBe(1e6);
    expect(startRailExtension(w, 0, station().id, at)).toEqual({ ok: false, reason: 'BUSY' });
    expect(transportNeeds(w).find((n) => n.targets[0].id === job.id)!.want).toBeGreaterThan(1);
    const [a, b] = [0, 1].map(() => w.spawnUnit(0, 'engineer', jobFront(job)));
    for (const u of [a, b]) { u.moraleState = 'normal'; setDuty(u, 'rail', job.id); }
    transportDuty(w, a);
    const one = job.progress;
    transportDuty(w, b);
    expect(job.progress).toBeCloseTo(2 * one, 9);
    expect(w.factions[0].m).toBeCloseTo(1e6 - job.payM! * job.progress, 3);
    // Without stock the work waits.
    w.factions[0].m = 0;
    transportDuty(w, a);
    expect(job.progress).toBeCloseTo(2 * one, 9);
    w.factions[0].m = 1e6;
    for (let k = 0; k < 20000 && st.jobs.includes(job); k++) { Object.assign(a.pos, jobFront(job)); transportDuty(w, a); }
    const head = st.stations[st.stations.length - 1];
    expect(head.placeIdx).toBe(RAILHEAD);
    expect(stationOwner(w, head)).toBe(0);
    w.tick = Math.ceil(w.tick / (2 * w.tickHz)) * 2 * w.tickHz;
    railSecond(w, null);
    expect(railRoute(w, 0, station().id, head.id)).not.toBeNull();
    // The mirror of the main thread has the station, its holder and the line.
    const mirror = make().world;
    const cur: SnapshotCursor = newCursor();
    applyTransport(mirror, packTransport(w, cur, 0)!);
    expect(mirror.transport!.stations[head.id]).toMatchObject({ placeIdx: RAILHEAD, held: 0 });
    expect(mirror.transport!.lines.at(-1)!.len).toBeCloseTo(st.lines.at(-1)!.len, 6);
    // On from there.
    const next = startRailExtension(w, 0, head.id, openPlace(w, head.pos, 400));
    expect(next.ok).toBe(true);
    st.jobs.length = 0;
  });

  it('a railhead goes with the ground; the line is torn up beside it and mended there', () => {
    const st = w.transport!;
    const head = st.stations.find((s) => s.placeIdx === RAILHEAD)!;
    const line = st.lines[head.lines[0]];
    railSecond(w, { ownerAt: () => 1 } as never);
    expect(stationOwner(w, head)).toBe(1);
    expect(line.cut).toBe(true);
    railSecond(w, { ownerAt: () => 0 } as never);
    const res = startRailRepair(w, 0, line.id);
    if (!res.ok) throw new Error(res.reason);
    expect(dist(jobFront(res.job), head.pos)).toBeLessThan(80);
    completeJob(w, res.job);
    expect(line.cut).toBe(false);
    cutLine(w, line, line.len / 2, 'log.railCutRaid');
    const mid = startRailRepair(w, 0, line.id);
    if (!mid.ok) throw new Error(mid.reason);
    expect(dist(jobFront(mid.job), head.pos)).toBeGreaterThan(200);
    completeJob(w, mid.job);
  });

  it('a torn line is mended while new track is being laid; the new track ends with the station it leaves from', () => {
    const st = w.transport!;
    const f = w.factions[0];
    const head = st.stations.find((s) => s.placeIdx === RAILHEAD)!;
    const res = startRailExtension(w, 0, head.id, openPlace(w, head.pos, 400));
    if (!res.ok) throw new Error(res.reason);
    cutLine(w, st.lines[head.lines[0]], 300, 'log.railCutRaid');
    w.tick += 200 * w.tickHz;
    thinkTransport(w, f);
    const mend = st.jobs.find((j) => j.owner === 0 && j.lineId >= 0);
    expect(mend).toBeDefined();
    const needs = transportNeeds(w).filter((n) => n.owner === 0 && n.kind === 'rail');
    expect(needs[0].targets[0].id).toBe(mend!.id);
    expect(needs[0].want).toBeGreaterThan(needs[1].want);
    completeJob(w, mend!);
    res.job.workedAt = w.time;
    transportSecond(w);
    expect(st.jobs).toContain(res.job);
    head.held = 1;
    transportSecond(w);
    expect(st.jobs).not.toContain(res.job);
    head.held = 0;
  });

  it('the side wants tracks to its own towns without a station, never one the enemy stands at', () => {
    const st = w.transport!;
    const bare = w.objectives.map((o, i) => ({ o, i })).filter(({ o, i }) => o.kind === 'town' && !st.stations.some((s) => s.placeIdx === i));
    for (const { o } of bare) o.owner = 0;
    const wants = needTracks(w, w.factions[0]);
    expect(wants.some((x) => bare.some((b) => b.i === x.objIdx))).toBe(true);
    for (const x of wants) expect(stationOwner(w, x.from)).toBe(0);
    for (const { o } of bare) o.owner = 1;
    expect(needTracks(w, w.factions[0]).some((x) => bare.some((b) => b.i === x.objIdx))).toBe(false);
  });
});
