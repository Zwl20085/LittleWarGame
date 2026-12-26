S=/tmp/claude-0/s/975616958453/scratchpad
cat > planprobe/dbgmarch.ts <<EOF
const i = (k: string): number => Number(process.argv[process.argv.indexOf('--' + k) + 1]);
(globalThis as any).DBG = (inp: any) => inp.owner === i('side') && inp.now >= i('a') && inp.now <= i('b') ? (x: string, st: string) => console.log(Math.round(inp.now), x, ((st.split('\n')[3] ?? '') + (st.split('\n')[2] ?? '')).replace(/file:.*?mjs/g, '')) : undefined;
import('./march');
EOF
node planprobe/run.mjs dbgmarch --in $S/base_$1.jsonl --out /dev/null --pace 1.6 --side $2 --a $3 --b $4 | grep -E "^[0-9]+ (give|TAKE)"
