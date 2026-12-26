const i = (k: string): number => Number(process.argv[process.argv.indexOf('--' + k) + 1]);
(globalThis as any).DBG = (inp: any) => inp.owner === i('side') && inp.now >= i('a') && inp.now <= i('b') ? (x: string, st: string) => console.log(Math.round(inp.now), x, ((st.split('\n')[3] ?? '') + (st.split('\n')[2] ?? '')).replace(/file:.*?mjs/g, '')) : undefined;
import('./march');
