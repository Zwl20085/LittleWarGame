// Bundles the battle pack into ONE file for another computer: node scripts/battlepack/pack.mjs [OUT.mjs] [--build NAME]
// With --zip DIR: the folder LittleWar-battles-<build> with the bundle, a run.bat to double-click and a note, and the zip of it, in DIR.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const b = argv.indexOf('--build');
let name = b >= 0 ? argv.splice(b, 2)[1] : '';
if (!name) name = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim();
const z = argv.indexOf('--zip');
const zipTo = z >= 0 ? resolve(argv.splice(z, 2)[1] ?? '.') : null;
const folder = `LittleWar-battles-${name}`;
if (zipTo) { rmSync(join(zipTo, folder), { recursive: true, force: true }); mkdirSync(join(zipTo, folder), { recursive: true }); }
const outfile = zipTo ? join(zipTo, folder, 'littlewar-battles.mjs') : resolve(argv[0] ?? 'littlewar-battles.mjs');
const text = (f) => JSON.stringify(readFileSync(resolve(ROOT, 'docs/data', f), 'utf8'));
await build({
  entryPoints: [resolve(ROOT, 'scripts/battlepack/main.ts')], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20', minifySyntax: true, minifyWhitespace: true, logLevel: 'error',
  define: { UNITS_CSV: text('units.csv'), WEAPONS_CSV: text('weapons.csv'), RULES_JSON: text('rules.json'), BUILD: JSON.stringify(name) },
});
console.log(`${outfile} ${Math.round(statSync(outfile).size / 1024)} KB, build ${name}`);
if (zipTo) {
  // (cmd.exe wants CRLF; run.bat itself is ASCII, what is told in Chinese comes from Node)
  writeFileSync(join(zipTo, folder, 'run.bat'), readFileSync(resolve(ROOT, 'scripts/battlepack/run.bat'), 'utf8').replace(/\r?\n/g, '\r\n'));
  writeFileSync(join(zipTo, folder, 'README.txt'), ['\uFEFFLittle War 长局包', '', '1. 先把 zip 解压出来（不要在压缩包里直接双击）。', '2. 双击 run.bat，等它跑完。中途可以关掉窗口，再次双击会接着跑没打完的。', '3. 跑完把 run.bat 旁边的 littlewar-result-….json.gz 发回来。', '', '不联网，只在这个文件夹里写这一个文件。需要 Node.js 20 或更新的版本。', ''].join('\r\n'));
  rmSync(join(zipTo, `${folder}.zip`), { force: true });
  execFileSync('zip', ['-rq', `${folder}.zip`, folder], { cwd: zipTo });
  console.log(join(zipTo, `${folder}.zip`));
}
