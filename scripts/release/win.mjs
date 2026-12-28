#!/usr/bin/env node
// The Windows packages: npm run dist:win (after a build of dist/) -> release/LittleWar-<ver>-setup.exe and -portable.exe.
// Works on Windows (the Rust toolchain it has) and on Linux (x86_64-pc-windows-gnu, with mingw-w64). Needs cargo and NSIS.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const SHELL = join(ROOT, 'src-tauri');
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const windows = process.platform === 'win32';
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

if (!existsSync(join(ROOT, 'dist/index.html'))) throw new Error('no dist/: npm run build first');

const target = windows ? [] : ['--target', 'x86_64-pc-windows-gnu'];
run('cargo', ['build', '--release', '--locked', ...target], SHELL);
const built = join(SHELL, 'target', ...target.slice(1), 'release');

// Only the two files that ship, in a folder of their own.
const bin = join(SHELL, 'target', 'ship');
rmSync(bin, { recursive: true, force: true });
mkdirSync(bin, { recursive: true });
copyFileSync(join(built, 'LittleWar.exe'), join(bin, 'LittleWar.exe'));
// A gnu toolchain cannot link Microsoft's loader into the program, so it lies next to it.
const loader = join(built, 'WebView2Loader.dll');
const gnu = !windows || /host: .*-gnu/.test(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }));
if (gnu) copyFileSync(loader, join(bin, 'WebView2Loader.dll'));

const out = join(ROOT, 'release');
mkdirSync(out, { recursive: true });
const kb = Math.ceil(readdirSync(bin).reduce((n, f) => n + statSync(join(bin, f)).size, 0) / 1024);
const nsis = windows ? [join(process.env['ProgramFiles(x86)'] ?? '', 'NSIS', 'makensis.exe')].find(existsSync) ?? 'makensis' : 'makensis';
for (const kind of ['setup', 'portable']) {
  const file = join(out, `LittleWar-${version}-${kind}.exe`);
  const defs = { VERSION: version, BIN: bin, OUT: file, KB: kb, ICON: join(SHELL, 'icons', 'icon.ico'), ...(gnu ? { LOADER: join(bin, 'WebView2Loader.dll') } : {}), ...(kind === 'portable' ? { PORTABLE: 1 } : {}) };
  run(nsis, ['-V2', '-WX', ...Object.entries(defs).map(([k, v]) => `-D${k}=${v}`), 'installer.nsi'], SHELL);
  console.log(`${file}  ${(statSync(file).size / 2 ** 20).toFixed(1)} MiB`);
}
