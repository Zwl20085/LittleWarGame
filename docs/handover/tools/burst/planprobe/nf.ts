const J: any[] = []; (globalThis as any).NF = (x: any) => { if (x.t >= 200) J.push(x); };
process.on('exit', () => {
  const looks = new Map<string, any[]>(); for (const x of J) { const k = `${x.side}|${x.t}`; (looks.get(k) ?? looks.set(k, []).get(k)!).push(x); }
  const bad = [...looks.values()].filter((l) => !l.some((x) => x.ok));
  const avg = (f: (l: any[]) => number): number => Math.round(bad.reduce((n, l) => n + f(l), 0) / Math.max(1, bad.length));
  console.log('looks', looks.size, 'none', bad.length); for (const k of ['total', 'most', 'stay', 'way', 'take', 'hot', 'avail', 'floors']) console.log(k, avg((l) => l[0][k]));
  for (const k of ['e0', 'ax', 'least0', 'leastN', 't0', 'tN', 'tau']) console.log('min ' + k, avg((l) => Math.min(...l.map((x) => x[k]))));
  let a = 0, b = 0, c = 0; for (const l of bad) { if (l.every((x) => x.leastN > x.avail)) a++; if (l.some((x) => x.leastN <= x.most && x.leastN > x.avail)) b++; if (l.some((x) => x.e0 * 1.6 <= x.most)) c++; } console.log('avail short', a, 'would do with more avail', b, 'old price fits most', c);
});
import('./march');
