import type { V2 } from '../sim/vec';
import type { World } from '../sim/world';
import { newReq, PRIO, type Mixer } from './mixer';

const CAT_LOSS = 31;
const COOLDOWN_S = 5;
const REFRESH_S = 0.5;
const MATCH_M = 8;

/**
 * "Unit lost" report for the player's own units: a death effect is matched to the player's
 * unit last seen there that is no longer alive (the fx event carries no owner). Rate-limited
 * so a massacre is one report, not a drum roll. Off for spectators and the title battle.
 */
export class LossWatch {
  private readonly last = new Map<number, V2>();
  private refresh = 0;
  private coolUntil = 0;
  private readonly req = newReq();
  reported = 0;

  constructor(private readonly mix: Mixer, private readonly playerId: number, private readonly enabled: boolean) {}

  update(dt: number, w: World, feed: boolean): void {
    if (!this.enabled) return;
    this.refresh -= dt;
    let deaths = false;
    if (feed) for (const e of w.fx) if (e.t === 'death') deaths = true;
    if (deaths) this.match(w);
    if (this.refresh <= 0) {
      this.refresh = REFRESH_S;
      this.last.clear();
      for (const u of w.aliveUnits) if (u.owner === this.playerId && u.hp > 0) this.last.set(u.id, { x: u.pos.x, z: u.pos.z });
    }
  }

  private match(w: World): void {
    const alive = new Set<number>();
    for (const u of w.aliveUnits) if (u.owner === this.playerId && u.hp > 0) alive.add(u.id);
    for (const e of w.fx) {
      if (e.t !== 'death') continue;
      for (const [id, p] of this.last) {
        if (alive.has(id) || Math.hypot(p.x - e.pos.x, p.z - e.pos.z) > MATCH_M) continue;
        this.last.delete(id);
        this.report();
        break;
      }
    }
  }

  private report(): void {
    const now = this.mix.ctx.currentTime;
    if (now < this.coolUntil) return;
    this.coolUntil = now + COOLDOWN_S;
    const q = this.req;
    q.id = 'unitLost';
    q.variant = -1;
    q.gain = 0.26;
    q.pan = 0;
    q.cutoff = 20000;
    q.rate = 1;
    q.delay = 0;
    q.bus = 'alert';
    q.prio = PRIO.own;
    q.cat = CAT_LOSS;
    q.catMax = 1;
    if (this.mix.play(q)) this.reported++;
  }
}
