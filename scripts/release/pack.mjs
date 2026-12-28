#!/usr/bin/env node
// The signed manifest of a release (docs/UPDATER.md), from the packages of `npm run dist:win`:
//   release/game-<ver>.json      names the installers, their sizes and hashes
//   release/game-<ver>.json.sig  base64 Ed25519 signature of its bytes
//
//   npm run pack:update -- [--out release] [--version x.y.z] [--key <pem>]
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultKeyPath } from './keygen.mjs';

const REPO = resolve(import.meta.dirname, '..', '..');

function installer(dir, name) {
  const file = join(dir, name);
  if (!existsSync(file)) throw new Error(`no ${file}: npm run dist:win first`);
  const data = readFileSync(file);
  return { name, sha256: createHash('sha256').update(data).digest('hex'), size: data.length };
}

/** Writes the manifest for the packages in `out` and signs it. Returns it with the public key that fits. */
export function packUpdate({ out, version, privateKey }) {
  if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) throw new Error(`bad version ${version}`);
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the signing key is not Ed25519');
  const setup = installer(out, `LittleWar-${version}-setup.exe`);
  const portable = installer(out, `LittleWar-${version}-portable.exe`);
  // The Electron shells (3.0 to 6.3) read this file too. `minShell` is above every one of them, so they fetch the
  // installer; `file`, `sha256` and `size` once were a bundle for them, which they no longer ask for but insist on
  // (3.0 to 5.0 refuse a manifest whose bundle is over 64 MiB).
  const manifest = { schema: 1, version, minShell: version, file: `game-${version}.zip`, sha256: setup.sha256, size: 1, installers: { setup, portable } };
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const paths = { manifest: join(out, `game-${version}.json`), sig: join(out, `game-${version}.json.sig`) };
  writeFileSync(paths.manifest, bytes);
  writeFileSync(paths.sig, `${sign(null, bytes, key).toString('base64')}\n`);
  return { manifest, paths, publicKey: createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64') };
}

/** The key the shell of this tree checks with. */
export function shellKey() {
  return /const UPDATE_PUBLIC_KEY: &str = "([^"]+)"/.exec(readFileSync(join(REPO, 'src-tauri/src/update.rs'), 'utf8'))?.[1] ?? null;
}

function main() {
  const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  const keyPath = resolve(arg('--key') ?? defaultKeyPath());
  if (!existsSync(keyPath)) {
    console.error(`No signing key at ${keyPath}. Run npm run release:keygen once (docs/UPDATER.md).`);
    process.exit(2);
  }
  const version = arg('--version') ?? JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;
  const res = packUpdate({ out: resolve(arg('--out') ?? join(REPO, 'release')), version, privateKey: readFileSync(keyPath) });
  for (const p of Object.values(res.paths)) console.log(p);
  if (shellKey() !== res.publicKey) {
    console.error(`\nThe shell of this tree (src-tauri/src/update.rs) checks with another key and will refuse this manifest. It would need:\n  const UPDATE_PUBLIC_KEY: &str = "${res.publicKey}";`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
