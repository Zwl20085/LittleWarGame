/** The signed manifest of a release: what the shell of this tree and the Electron shells before it ask of it. */
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error a plain script without types
import { packUpdate, shellKey } from '../scripts/release/pack.mjs';

const dir = mkdtempSync(join(tmpdir(), 'lw-pack-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const privateKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' });

describe('release manifest', () => {
  it('needs both packages', () => {
    expect(() => packUpdate({ out: dir, version: '7.0.0', privateKey })).toThrow(/dist:win/);
  });

  it('is signed, names the packages, and sends the Electron shells to the installer', () => {
    writeFileSync(join(dir, 'LittleWar-7.0.0-setup.exe'), 'abc');
    writeFileSync(join(dir, 'LittleWar-7.0.0-portable.exe'), 'abcd');
    const r = packUpdate({ out: dir, version: '7.0.0', privateKey });
    const bytes = readFileSync(join(dir, 'game-7.0.0.json'));
    const sig = Buffer.from(readFileSync(join(dir, 'game-7.0.0.json.sig'), 'utf8').trim(), 'base64');
    const key = createPublicKey({ key: Buffer.from(r.publicKey, 'base64'), format: 'der', type: 'spki' });
    expect(verify(null, bytes, key, sig)).toBe(true);
    const m = JSON.parse(bytes.toString('utf8'));
    const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    expect(m.installers.setup).toEqual({ name: 'LittleWar-7.0.0-setup.exe', sha256: abc, size: 3 });
    expect(m.installers.portable).toMatchObject({ name: 'LittleWar-7.0.0-portable.exe', size: 4 });
    // What a 3.0 to 6.3 shell insists on before it looks at `installers` (its validateManifest).
    expect(m).toMatchObject({ schema: 1, version: '7.0.0', minShell: '7.0.0', file: 'game-7.0.0.zip', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // Whatever the size of the setup: 3.0 to 5.0 refuse more than 64 MiB here.
    expect(m.size).toBe(1);
  });

  it('is signed with the key that the shell knows (its form, at least)', () => {
    expect(createPublicKey({ key: Buffer.from(shellKey(), 'base64'), format: 'der', type: 'spki' }).asymmetricKeyType).toBe('ed25519');
  });
});
