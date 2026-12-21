import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as THREE from 'three';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { basisWorkerSource, TRANSCODER_JS_FILE, TRANSCODER_WASM_FILE } from '../src/render/textures/basisWorkerSource';
import { probeKtx2Bytes } from '../src/render/textures/probeKtx2';
import { WorkerFileKTX2Loader } from '../src/render/textures/workerKtx2Loader';

/**
 * Pins what the 5.1 worker-file transcoder relies on in three's KTX2Loader (r169): the worker body
 * and format tables, the 'init' / 'transcode' message protocol, and the loader fields the
 * subclass sets. A three upgrade that changes any of them fails here (and, in the game, the
 * start-up probe falls back to images).
 */

const BASIS = 'node_modules/three/examples/jsm/libs/basis/';
type Msg = { type: string; [k: string]: unknown };

/** Run the generated worker file in a sandbox that looks like a dedicated worker. */
function startWorker(): { post(m: Msg, transfer?: unknown[]): void; next(): Promise<Msg> } {
  const listeners: ((e: { data: Msg }) => void)[] = [];
  const out: Msg[] = [];
  const self = {
    addEventListener: (t: string, fn: (e: { data: Msg }) => void) => { if (t === 'message') listeners.push(fn); },
    postMessage: (m: Msg) => { out.push(m); },
    location: { href: 'app://game/basis/basis_worker.js' },
  };
  const ctx = { self, importScripts: () => undefined, console, WebAssembly, TextDecoder, setTimeout, clearTimeout, performance, Promise };
  runInNewContext(basisWorkerSource(readFileSync(BASIS + TRANSCODER_JS_FILE, 'utf8')), ctx);
  return {
    post: (m) => listeners.forEach((fn) => fn({ data: m })),
    next: async () => {
      for (let i = 0; i < 200 && out.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
      const m = out.shift();
      if (!m) throw new Error('worker sent nothing');
      return m;
    },
  };
}

afterEach(() => vi.restoreAllMocks());

describe('Basis worker file (three internals the 5.1 transcoder relies on)', () => {
  it('KTX2Loader still has the worker body, the format tables and the fields the subclass sets', () => {
    const L = KTX2Loader as unknown as Record<string, unknown>;
    expect(typeof L.BasisWorker).toBe('function');
    for (const t of ['EngineFormat', 'TranscoderFormat', 'BasisFormat']) expect(typeof L[t]).toBe('object');
    const body = String(L.BasisWorker);
    for (const s of ["case 'init'", 'message.config', 'message.transcoderBinary', "case 'transcode'", "type: 'transcode'", "type: 'error'"]) expect(body).toContain(s);
    const k = new KTX2Loader() as unknown as Record<string, unknown>;
    expect(k.transcoderPending).toBeNull();
    expect('transcoderBinary' in k && 'workerConfig' in k).toBe(true);
    expect(typeof (k.workerPool as { setWorkerCreator?: unknown }).setWorkerCreator).toBe('function');
  });

  it('the subclass sends the init message KTX2Loader sends, and the worker file transcodes with it', async () => {
    const wasm = readFileSync(BASIS + TRANSCODER_WASM_FILE);
    vi.spyOn(THREE.FileLoader.prototype, 'loadAsync').mockResolvedValue(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
    const sent: Msg[] = [];
    const urls: string[] = [];
    vi.stubGlobal('Worker', class { constructor(u: string) { urls.push(u); } postMessage(m: Msg): void { sent.push(m); } });
    const loader = new WorkerFileKTX2Loader('basis/basis_worker.js', 'basis/basis_transcoder.wasm');
    const k = loader as unknown as { workerConfig: unknown; workerPool: { workerCreator: () => unknown } };
    k.workerConfig = { bptcSupported: true, astcSupported: false, dxtSupported: true, etc1Supported: false, etc2Supported: false, pvrtcSupported: false };
    await loader.init();
    k.workerPool.workerCreator();
    vi.unstubAllGlobals();
    expect(urls).toEqual(['basis/basis_worker.js']);
    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe('init');
    expect(sent[0].config).toBe(k.workerConfig);
    expect((sent[0].transcoderBinary as ArrayBuffer).byteLength).toBe(wasm.byteLength);

    const w = startWorker();
    w.post(sent[0]);
    w.post({ type: 'transcode', id: 1, buffer: probeKtx2Bytes(), taskConfig: {} });
    const r = await w.next();
    expect(r.type).toBe('transcode');
    const engine = (KTX2Loader as unknown as { EngineFormat: Record<string, number> }).EngineFormat;
    expect(r.format).toBe(engine.RGBA_BPTC_Format);
    expect(r.width).toBe(8);
    expect((r.faces as { mipmaps: unknown[] }[])[0].mipmaps).toHaveLength(4);
  }, 20000);

  it('the worker file loads and fetches nothing itself (the wasm comes in the init message)', () => {
    const src = basisWorkerSource(readFileSync(BASIS + TRANSCODER_JS_FILE, 'utf8'));
    const worker = src.slice(src.lastIndexOf('/* worker */'));
    expect(worker).not.toMatch(/importScripts\(|fetch\(|XMLHttpRequest|import\(/);
  });
});
