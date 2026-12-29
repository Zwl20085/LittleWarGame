import { dayPhase } from '../render/timeOfDay';
import type { LogEntry } from '../sim/types';
import { dist, type V2 } from '../sim/vec';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { fmtTime, h } from './dom';
import { lang, t, unitName, type Lang } from './i18n';
import { bodyLabel, localizeParams, logPosition, objectiveLabel } from './labels';
import { settings } from './settings';
import { Decks } from './wire/deck';
import { groupOfArm, Reporter, type Moment } from './wire/reporter';
import { TELEGRAMS } from './wire/texts';

/**
 * The wire, on the right above the minimap: one stream of everything the player is told. The HQ's event log (`world.log`)
 * goes in as it comes; between its lines the troops wire home (wire/reporter.ts finds the moment, wire/texts.ts has the
 * words). The newest line is at the bottom, a click on its head goes to the place (the rest of it lets the mouse through to the map). Its clock stands while the game is paused.
 */
const FEED = {
  /** Real seconds between two telegrams: with much news waiting, with some, on a quiet front. */
  gapS: { hot: 3, some: 5, quiet: 8 },
  /** Times those, by the player's setting. */
  rate: { off: Infinity, few: 2.2, normal: 1, many: 0.55 },
  scanS: 1,
  telegramS: 30, logS: 60,
  most: 9,
  /** The log keeps this many lines out of `most` for itself. */
  mostLog: 4,
} as const;
/** An air raid is called out over the map too: there is little time to get away. */
const ALARM: ReadonlySet<string> = new Set(['log.raidInbound']);
const STORE = 'lwg.wire';
const GRAVE = /^(loss|crit|rout|lost|cut|ring|ammoOut|losing|homeThreat|lastStand|mourn|missileHit|railHit|navalHit|rocketHit|bombed|raidWarn|ownDown|pactEnd)/;
const GLAD = /^(kill|taken|relinked|resupplied|rally|gaining|enemyCapital|ownPlane|ownBomber|foeDown|heavyHelp|landHold|refit|pactMade|sideOut)/;

interface Line { readonly el: HTMLElement; readonly log: string | null; /** 0: may go before a warning or an alert. */ readonly rank: number; count: number; until: number; out: boolean }

export class WirePanel {
  readonly el = h('div', { class: 'wire', role: 'log', 'aria-live': 'off' });
  private readonly reporter: Reporter;
  private readonly decks: Record<Lang, Decks>;
  private readonly lines: Line[] = [];
  private lastLog: LogEntry | null = null;
  private clock = 0;
  private at = 0;
  private scanAt = 0;
  private nextAt = 6;

  constructor(private readonly ctx: GameContext) {
    const w = ctx.match.world;
    const used = load();
    this.decks = { zh: new Decks(TELEGRAMS.zh, Math.random, used.zh), en: new Decks(TELEGRAMS.en, Math.random, used.en) };
    this.reporter = new Reporter(w, () => (ctx.spectator ? w.factions.filter((f) => f.alive).map((f) => f.id) : [ctx.playerId]), Math.random,
      () => dayPhase(w.time, settings().dayCycle), (key) => this.decks[lang()].unread(key));
  }

  refresh(now = performance.now() / 1000): void {
    const dt = Math.min(0.5, Math.max(0, now - this.at));
    this.at = now;
    this.readLog();
    if (this.ctx.paused || this.ctx.match.world.result) return;
    this.clock += dt;
    const rate = FEED.rate[settings().telegrams];
    if (rate !== Infinity) {
      this.reporter.watchTheSky();
      if (this.clock >= this.scanAt) {
        this.scanAt = this.clock + FEED.scanS;
        this.reporter.scan();
      }
      if (this.clock >= this.nextAt) {
        const n = this.reporter.waiting;
        this.nextAt = this.clock + rate * (n >= 6 ? FEED.gapS.hot : n > 0 ? FEED.gapS.some : FEED.gapS.quiet) * (0.7 + 0.6 * Math.random());
        this.telegram();
      }
    }
    for (const l of [...this.lines]) if (this.clock >= l.until) this.fade(l);
  }

  /** A change of language: what stands there is in the old one. */
  relabel(): void {
    for (const l of this.lines) l.el.remove();
    this.lines.length = 0;
    this.lastLog = null; // (the log's are read again)
  }

  private telegram(): void {
    const w = this.ctx.match.world;
    // (a pack may have no line that fits, e.g. all of them name an enemy nobody has seen: then another sender)
    for (let k = 0; k < 4; k++) {
      const m = this.reporter.next();
      if (!m) return;
      const text = this.decks[lang()].deal(m.key, slotsFor(w, m));
      if (!text) continue;
      const side = this.ctx.spectator ? `${w.factions[m.from.owner].roman} · ` : '';
      const group = bodyLabel(w, m.from);
      const from = m.from;
      this.add(h('div', {
        class: `tg ${GRAVE.test(m.key) ? 'grave' : GLAD.test(m.key) ? 'glad' : ''}`,
      }, h('div', {
        class: 'tg-from go', title: t('wire.goto'),
        onclick: () => { const p = from.hp > 0 ? from.pos : m.at; this.ctx.renderer.rig.lookAt(p.x, p.z); },
      }, h('span', {}, `✉ ${side}${group === '—' ? '' : `${group} · `}${typeLabel(from.def.id)}`), h('span', { class: 'num' }, fmtTime(w.time))), text), null, FEED.telegramS);
      save(this.decks);
      return;
    }
  }

  /** The new lines of the HQ's event log; a line that is still there is counted up, not written again. */
  private readLog(): void {
    const w = this.ctx.match.world;
    const last = w.log[w.log.length - 1] ?? null;
    if (last === this.lastLog) return;
    const from = this.lastLog ? w.log.lastIndexOf(this.lastLog) + 1 : 0;
    this.lastLog = last;
    const news = w.log.slice(from).filter((l) => w.tick - l.tick < FEED.logS * w.tickHz && (this.ctx.spectator ? l.severity !== 'info' || l.key === 'log.pointTaken' : l.faction === this.ctx.playerId));
    if (from > 0) for (const l of news) if (ALARM.has(l.key)) this.ctx.toast(t(l.key, localizeParams(w, l.params)), 'alert');
    for (const l of news.slice(-FEED.mostLog)) {
      const text = t(l.key, localizeParams(w, l.params));
      const same = this.lines.find((x) => x.log === text && !x.out);
      if (same) {
        same.count++;
        same.until = this.clock + FEED.logS;
        same.el.querySelector('.n')!.textContent = ` ×${same.count}`;
        continue;
      }
      const pos = logPosition(w, l.faction, l.params);
      this.add(h('div', { class: `ev ${l.severity}` },
        h('span', { class: `ts ${pos ? 'go' : ''}`, onclick: pos ? () => this.ctx.renderer.rig.lookAt(pos.x, pos.z) : undefined }, fmtTime(l.tick / w.tickHz)), ' ', text, h('span', { class: 'n num' })), text, FEED.logS, l.severity === 'info' ? 0 : 1);
    }
  }

  private add(el: HTMLElement, log: string | null, keepS: number, rank = 0): void {
    this.lines.push({ el, log, rank, count: 1, until: this.clock + keepS, out: false });
    this.el.append(el);
    const logs = this.lines.filter((l) => l.log !== null && !l.out);
    if (logs.length > FEED.mostLog) this.fade(logs.find((l) => l.rank === 0) ?? logs[0]);
    // (a full column: the oldest telegram goes before a line of the log)
    while (this.lines.length > FEED.most) {
      const i = Math.max(0, this.lines.findIndex((l) => l.log === null || l.out));
      this.lines.splice(i, 1)[0].el.remove();
    }
  }

  private fade(l: Line): void {
    if (l.out) return;
    l.out = true;
    l.el.classList.add('out');
    setTimeout(() => {
      l.el.remove();
      const i = this.lines.indexOf(l);
      if (i >= 0) this.lines.splice(i, 1);
    }, 600);
  }
}

/** What a unit is called in a telegram. */
export const typeLabel = (id: string): string => { const s = t(`wire.u.${id}`); return s === `wire.u.${id}` ? unitName(id) : s; };

const enemyLabel = (id: string): string => { const s = t(`wire.e.${id}`); return s === `wire.e.${id}` ? typeLabel(id) : s; };

/** A place in words: the settlement it is in, or the nearest one and on which side of it. */
export function placeLabel(w: World, p: V2): string | undefined {
  let best: { id: string; pos: V2; radius: number } | null = null;
  for (const o of w.objectives) if (!best || dist(o.pos, p) < dist(best.pos, p)) best = o;
  for (const f of w.factions) { const pos = w.hqPos(f.id); if (!best || dist(pos, p) < dist(best.pos, p)) best = { id: `cap:${f.id}`, pos, radius: 350 }; }
  if (!best) return undefined;
  const place = objectiveLabel(w, best.id);
  if (dist(best.pos, p) <= best.radius + 60) return place;
  // (+x is east and +z south, as on the minimap)
  const oct = ((Math.round(Math.atan2(p.z - best.pos.z, p.x - best.pos.x) / (Math.PI / 4)) % 8) + 8) % 8;
  return t('wire.near', { place, dir: t(`wire.dir.${oct}`) });
}

const pct = (v: number): number => Math.max(1, Math.round(Math.min(1, v) * 100));

export function slotsFor(w: World, m: Moment): Record<string, string | number | undefined> {
  const arm = groupOfArm(m.from);
  return {
    // (lines kept for one arm, or for one kind of aircraft: wire/deck.ts)
    ...Object.fromEntries([...arm].map((c) => [c, 1])), B: m.plane === 'attack' ? 1 : undefined, R: m.plane === 'recon' ? 1 : undefined,
    p: m.place ? objectiveLabel(w, m.place) : placeLabel(w, m.at),
    h: pct(m.hp), a: Math.round(Math.min(1, m.ammo) * 100),
    x: m.lost && typeLabel(m.lost), e: m.enemy && enemyLabel(m.enemy),
    f: m.foe === undefined ? undefined : t('wire.army', { city: w.map.cities[w.factions[m.foe].cityIdx].name[lang()].replace(/[市城镇]$/, '') }),
    d: m.metres, n: m.foes, m: m.friends,
  };
}

function load(): Partial<Record<Lang, Record<string, number[]>>> {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Partial<Record<Lang, Record<string, unknown>>> | null;
    const clean = (o: unknown): Record<string, number[]> => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {})
      .filter((e): e is [string, number[]] => Array.isArray(e[1]) && e[1].every((n) => Number.isInteger(n))));
    return { zh: clean(v?.zh), en: clean(v?.en) };
  } catch {
    return {};
  }
}

function save(decks: Record<Lang, Decks>): void {
  try {
    localStorage.setItem(STORE, JSON.stringify({ zh: decks.zh.used, en: decks.en.used }));
  } catch {
    // storage unavailable: the packs are remembered for this match only
  }
}
