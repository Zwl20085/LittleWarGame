import { pack, unpack } from './wire';

interface Exports {
  readonly memory: WebAssembly.Memory;
  init(): void; alloc(n: number): number; call(p: number, n: number): number; out_at(): number; fault(): number;
  readonly __stack_pointer: WebAssembly.Global;
  step(): number; tick(): number; skip(at: number): void; blind(): void; digest(): number;
}

/** What `step` has done. */
export const STEP = { done: 0, waits: 1, over: 2 } as const;

/** The Rust core: one instance holds one war, or one copy of the staff. `call` names a function of core/rust/src/lib.rs (`run`). */
export class Core {
  private constructor(private readonly x: Exports) {}

  /** The sines and their like come from the host: a war is the same on both sides bit for bit. */
  static async load(code: WebAssembly.Module): Promise<Core> {
    let x: Exports | null = null;
    const text = (p: number, n: number): string => new TextDecoder().decode(new Uint8Array(x!.memory.buffer, p >>> 0, n));
    const { sin, cos, tan, asin, acos, atan, atan2, exp, log, pow } = Math;
    const made = await WebAssembly.instantiate(code, {
      m: {
        sin, cos, tan, asin, acos, atan, atan2, exp, log, pow, now: () => performance.now(),
        say: (p: number, n: number): void => console.log(text(p, n)),
      },
    });
    x = made.exports as unknown as Exports;
    x.init();
    return new Core(x);
  }

  /** An error leaves the core in the middle of a call: its stack is taken back, so that the next one can come. */
  private held<T>(run: () => T): T {
    const sp = this.x.__stack_pointer.value as number;
    try { return run(); } catch (err: unknown) {
      this.x.__stack_pointer.value = sp;
      const n = this.x.fault() >>> 0;
      if (n > 0 && err instanceof Error) err.message = new TextDecoder().decode(new Uint8Array(this.x.memory.buffer, this.x.out_at() >>> 0, n));
      throw err;
    }
  }

  /** The answer as it crosses the border (wire.ts), in a buffer of its own. */
  raw(name: string, ...args: unknown[]): Uint8Array {
    const b = pack([name, ...args]);
    const p = this.x.alloc(b.length) >>> 0;
    new Uint8Array(this.x.memory.buffer, p, b.length).set(b);
    const n = this.held(() => this.x.call(p, b.length)) >>> 0;
    return new Uint8Array(this.x.memory.buffer, this.x.out_at() >>> 0, n).slice();
  }
  call<T = void>(name: string, ...args: unknown[]): T { return unpack(this.raw(name, ...args)) as T; }

  step(): number { return this.held(() => this.x.step()); }
  get tick(): number { return this.x.tick(); }
  skip(at: number): void { this.x.skip(at); }
  blind(): void { this.x.blind(); }
  digest(): number { return this.x.digest(); }
  get bytes(): number { return this.x.memory.buffer.byteLength; }
}
