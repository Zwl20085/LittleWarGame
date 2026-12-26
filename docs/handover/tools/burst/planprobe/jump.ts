const J: any[] = [];
(globalThis as any).JUMP = (x: any) => { if (x.t >= 200) J.push(x); };
process.on('exit', () => {
  const by: Record<string, [number, number]> = {};
  const d = (p: any, q: any): number => Math.hypot(p.x - q.x, p.z - q.z);
  for (const x of J) {
    const k = x.kept ? 'kept, pushed ' + (d(x.at, x.was) > 150 ? '(line moved)' : '') : x.home === x.row ? 'same row, not kept (off line ' + (x.off > 400 ? 'far)' : 'near)') : x.hot ? 'sent to hot row' : 'sent to other quiet row';
    const r = (by[k] ??= [0, 0]); r[0]++; r[1] += x.d;
  }
  console.log(by); for (const x of J.filter((_, i) => i % Math.ceil(J.length / 14) === 0)) console.log(JSON.stringify(x));
});
import('./march');
