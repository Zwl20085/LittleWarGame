import type { Command } from '../sim/commands';
import { newReq, PRIO, type Mixer } from './mixer';

const CAT_ORDER = 32;
/** Shortest time between two radio calls (s): a string of orders is one call. */
const RADIO_EVERY_S = 2.5;

/** Orders given on the map: they have no button that clicks. */
const FIELD_ORDERS: ReadonlySet<Command['type']> = new Set<Command['type']>([
  'unitOrder', 'focus', 'groupTask', 'drawAttackArrow', 'drawDefenceLine', 'orderBarrage', 'flyStrike', 'flyRaid', 'flyRecon',
  'buildRoad', 'extendRail', 'buildPontoon', 'prepareDemolition', 'blowBridge', 'layMines',
]);

/** The player hears an order go out: a key click at once and a short radio call; a refused order is a dull knock. */
export class OrderSounds {
  private readonly req = newReq();
  private radioAt = -Infinity;

  constructor(private readonly mix: Mixer) {}

  play(cmd: Command, ok: boolean): void {
    if (!ok) {
      this.voice('stamp', 0.2, 0.75, 0);
      return;
    }
    if (!FIELD_ORDERS.has(cmd.type)) return;
    this.voice('click', 0.2, 0.85, 0);
    const now = this.mix.ctx.currentTime;
    if (now - this.radioAt < RADIO_EVERY_S) return;
    this.radioAt = now;
    this.voice('radio', 0.16, 1.05, 0.08);
  }

  private voice(id: 'click' | 'radio' | 'stamp', gain: number, rate: number, delay: number): void {
    const q = this.req;
    q.id = id;
    q.variant = -1;
    q.gain = gain;
    q.rate = rate;
    q.delay = delay;
    q.bus = 'ui';
    q.prio = PRIO.own;
    q.cat = CAT_ORDER;
    q.catMax = 3;
    this.mix.play(q);
  }
}
