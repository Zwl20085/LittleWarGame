import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { coreWasm } from './core/build.mjs';
import { basisWorkerSource, TRANSCODER_JS_FILE, TRANSCODER_WASM_FILE, TRANSCODER_WORKER_FILE } from './src/render/textures/basisWorkerSource';

/** The built version (package.json), shown on the title screen and compared by the update check. */
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * 5.1 compressed textures: the Basis transcoder worker (`basis/basis_worker.js`, assembled from
 * three's KTX2Loader worker and its basis_transcoder.js) and three's transcoder wasm, served by the
 * dev server and written into the build. Taken from node_modules/three, so never vendored or
 * downloaded and always the version the KTX2Loader in the bundle expects.
 */
const BASIS_DIR = new URL('./node_modules/three/examples/jsm/libs/basis/', import.meta.url);

function basisFiles(): Record<string, { type: string; body: () => string | Buffer }> {
  return {
    [TRANSCODER_WORKER_FILE]: { type: 'text/javascript', body: () => basisWorkerSource(readFileSync(new URL(TRANSCODER_JS_FILE, BASIS_DIR), 'utf8')) },
    [TRANSCODER_WASM_FILE]: { type: 'application/wasm', body: () => readFileSync(new URL(TRANSCODER_WASM_FILE, BASIS_DIR)) },
  };
}

function basisTranscoder(): Plugin {
  const files = basisFiles();
  return {
    name: 'lwg-basis-transcoder',
    configureServer(server) {
      server.middlewares.use('/basis', (req, res, next) => {
        const f = files[(req.url ?? '').split('?')[0].replace(/^\//, '')];
        if (!f) return next();
        res.setHeader('Content-Type', f.type);
        res.end(f.body());
      });
    },
    generateBundle() {
      for (const [name, f] of Object.entries(files)) this.emitFile({ type: 'asset', fileName: `basis/${name}`, source: f.body() });
    },
  };
}

/** The Rust core of the simulation (core/), where src/simhost.ts looks for it. */
function rustCore(): Plugin {
  return {
    name: 'lwg-core',
    configureServer(server) {
      server.middlewares.use('/core/sim.wasm', (_, res) => {
        res.setHeader('Content-Type', 'application/wasm');
        res.end(coreWasm());
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'core/sim.wasm', source: coreWasm() });
    },
  };
}

export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [basisTranscoder(), rustCore()],
  server: { port: 5173, open: false, fs: { allow: ['.'] } },
} as never);
