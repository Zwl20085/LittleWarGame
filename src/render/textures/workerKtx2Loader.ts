import * as THREE from 'three';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';

/**
 * KTX2Loader whose transcoder workers run from a real file (`basis/basis_worker.js`, see
 * basisWorkerSource.ts) instead of a Blob, so the worker carries its own Content Security Policy.
 * Only `init()` differs from three r169: the page fetches just the wasm binary and each worker
 * gets it in the same 'init' message KTX2Loader itself sends. The internals used here are pinned
 * by tests/basisWorker.test.ts; if a three upgrade changes them, the start-up probe in
 * textureCodec.ts fails and every texture loads as its image (never a hang).
 */

/** KTX2Loader fields this subclass relies on (three r169; typed as public in @types/three). */
interface Ktx2Internals {
  transcoderPending: Promise<void> | null;
  transcoderBinary: ArrayBuffer | null;
  workerConfig: unknown;
  workerPool: { setWorkerCreator(create: () => Worker): void };
}

export class WorkerFileKTX2Loader extends KTX2Loader {
  private readonly workerUrl: string;
  private readonly wasmUrl: string;

  constructor(workerUrl: string, wasmUrl: string) {
    super();
    this.workerUrl = workerUrl;
    this.wasmUrl = wasmUrl;
  }

  override init(): Promise<void> {
    const k = this as unknown as Ktx2Internals;
    if (!k.transcoderPending) {
      const wasm = new THREE.FileLoader(this.manager).setResponseType('arraybuffer');
      k.transcoderPending = wasm.loadAsync(this.wasmUrl).then((bin) => {
        k.transcoderBinary = bin as ArrayBuffer;
        k.workerPool.setWorkerCreator(() => {
          const worker = new Worker(this.workerUrl);
          const copy = (k.transcoderBinary as ArrayBuffer).slice(0);
          worker.postMessage({ type: 'init', config: k.workerConfig, transcoderBinary: copy }, [copy]);
          return worker;
        });
      });
    }
    return k.transcoderPending;
  }
}
