import { Session, type Profiler } from 'node:inspector';

/** Where the time goes: a V8 CPU profile of `work`, added up per function (own time) and per function called from the tick (with everything it calls). */
export interface ProfileRow { readonly name: string; readonly share: number }
export interface ProfileReport { readonly seconds: number; readonly inTick: readonly ProfileRow[]; readonly own: readonly ProfileRow[] }

/** The callers whose direct callees are the rows of `inTick`. */
const FRAMES: ReadonlySet<string> = new Set(['step', 'economySecond']);
const SAMPLE_US = 1000;

export async function withProfile<T>(work: () => Promise<T>): Promise<{ readonly out: T; readonly profile: ProfileReport }> {
  const s = new Session();
  s.connect();
  s.post('Profiler.enable');
  s.post('Profiler.setSamplingInterval', { interval: SAMPLE_US });
  s.post('Profiler.start');
  const out = await work();
  let profile: Profiler.Profile | null = null;
  s.post('Profiler.stop', (e, r) => { if (!e) profile = r.profile; });
  s.disconnect();
  if (!profile) throw new Error('no CPU profile came back');
  return { out, profile: digest(profile) };
}

type Node = Pick<Profiler.ProfileNode, 'id' | 'children' | 'hitCount'> & { readonly callFrame: { readonly functionName: string } };

export function digest(p: { readonly nodes: readonly Node[]; readonly startTime: number; readonly endTime: number }): ProfileReport {
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const total = p.nodes.reduce((n, x) => n + (x.hitCount ?? 0), 0) || 1;
  const sum = (n: Node): number => (n.hitCount ?? 0) + (n.children ?? []).reduce((a, c) => a + sum(byId.get(c)!), 0);
  const inTick = new Map<string, number>();
  const own = new Map<string, number>();
  const add = (m: Map<string, number>, k: string, v: number): void => { m.set(k, (m.get(k) ?? 0) + v); };
  for (const n of p.nodes) {
    const name = n.callFrame.functionName || '(anonymous)';
    add(own, name, n.hitCount ?? 0);
    if (!FRAMES.has(name)) continue;
    add(inTick, `${name} itself`, n.hitCount ?? 0);
    for (const c of n.children ?? []) { const k = byId.get(c)!; if (!FRAMES.has(k.callFrame.functionName)) add(inTick, k.callFrame.functionName || '(anonymous)', sum(k)); }
  }
  const rows = (m: Map<string, number>): ProfileRow[] => [...m].map(([name, v]) => ({ name, share: v / total })).filter((r) => r.share >= 0.002).sort((a, b) => b.share - a.share);
  return { seconds: (p.endTime - p.startTime) / 1e6, inTick: rows(inTick), own: rows(own).slice(0, 45) };
}
