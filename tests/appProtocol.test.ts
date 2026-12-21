import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { handleAppRequest, TRANSCODER_WORKER_CSP } = require('../electron/appProtocol.cjs') as {
  handleAppRequest: (req: { url: string }, o: { root: string; fetchFile: (u: string) => Promise<Response>; csp: string }) => Promise<Response>;
  TRANSCODER_WORKER_CSP: string;
};

const ROOT = join(process.cwd(), 'dist-fake');
const CSP = "default-src 'self'";
const ok = (): Promise<Response> => Promise.resolve(new Response('body', { status: 200 }));
const call = (url: string, fetchFile: (u: string) => Promise<Response> = ok) => handleAppRequest({ url }, { root: ROOT, fetchFile, csp: CSP });

describe('app:// handler', () => {
  it('adds the CSP to every response, not just html', async () => {
    for (const url of ['app://game/index.html', 'app://game/assets/main.js', 'app://game/a.png']) {
      const r = await call(url);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-security-policy')).toBe(CSP);
    }
    const missing = await call('app://game/x.js', () => Promise.reject(new Error('nope')));
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-security-policy')).toBe(CSP);
    const bad = await call('app://game/a:b');
    expect(bad.headers.get('content-security-policy')).toBe(CSP);
  });

  it('refuses colons (ADS), trailing dot/space segments and backslashes with 400', async () => {
    for (const p of ['index.html:stream', 'a%3Ab', 'dir./x.js', 'x.js.', 'x.js%20', 'a%20/b.js', 'a%5Cb.js']) {
      expect((await call(`app://game/${p}`)).status, p).toBe(400);
    }
  });

  it('404s any host other than game', async () => {
    expect((await call('app://evil/index.html')).status).toBe(404);
    expect((await call('app://game.evil/index.html')).status).toBe(404);
  });

  it('never leaves the bundle root', async () => {
    let fetched = false;
    const r = await call('app://game/%2e%2e%2f%2e%2e/x', () => { fetched = true; return ok(); });
    expect([400, 403]).toContain(r.status);
    expect(fetched).toBe(false);
  });

  it('gives only the exact transcoder worker path its own policy; the page and every other file keep the strict one', async () => {
    const worker = await call('app://game/basis/basis_worker.js');
    expect(worker.headers.get('content-security-policy')).toBe(TRANSCODER_WORKER_CSP);
    expect(TRANSCODER_WORKER_CSP).toMatch(/^default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'$/);
    for (const p of [
      'index.html', 'assets/main.js', 'basis/basis_transcoder.wasm', 'basis/basis_transcoder.js', 'basis/basis_worker.js.map',
      'basis/basis_worker.jsx', 'basis//basis_worker.js', 'basis/basis_worker.js/', 'BASIS/basis_worker.js', 'basis/BASIS_WORKER.JS',
      'x/basis/basis_worker.js', 'basis/sub/basis_worker.js', 'basis_worker.js',
    ]) {
      const r = await call(`app://game/${p}`);
      expect(r.headers.get('content-security-policy'), p).toBe(CSP);
    }
  });

  it('never relaxes an error response or a refused path', async () => {
    const missing = await call('app://game/basis/basis_worker.js', () => Promise.reject(new Error('nope')));
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-security-policy')).toBe(CSP);
    const notOk = await call('app://game/basis/basis_worker.js', () => Promise.resolve(new Response('x', { status: 500 })));
    expect(notOk.headers.get('content-security-policy')).toBe(CSP);
    for (const p of ['basis/basis_worker.js:stream', 'basis/basis_worker.js.', 'basis%5Cbasis_worker.js', '%2e%2e/basis/basis_worker.js', 'assets/../basis/basis_worker.js', 'basis/./basis_worker.js', 'basis/basis%5Fworker.js', 'basis/%62asis_worker.js']) {
      const r = await call(`app://game/${p}`);
      expect(r.headers.get('content-security-policy'), p).toBe(CSP);
    }
    expect((await call('app://evil/basis/basis_worker.js')).headers.get('content-security-policy')).toBe(CSP);
  });
});
