import type { KnownFoe } from './knownFoes';
import type { V2 } from './vec';

/**
 * 6.0 stage B, third round: THE THREAT RECORDS (docs/V6_DESIGN.md section 3.1, "the defender's answer to an
 * axis"). Every number of defence.ts in one table (COMBAT_MOVEMENT axiom 8), the plain data the ladder keeps on
 * the HQ (`HighCommand.defence`; travels in the snapshot) and the small read-only questions other planners ask. No
 * imports beyond types, so that any planner can ask without an import cycle.
 */
export const DEFENCE = {
  // ---- 1. detect (from the KNOWN enemy only: world.knows)
  /** A sector's lane is read this far ahead of its cut line and this far behind it (m). */
  lookM: 900,
  lookBackM: 600,
  /** A concentration: known enemy in a lane worth at least this many rifle squads … */
  massMinSquads: 5,
  /** … and this x the median of the line's lanes (a line that is evenly faced has no concentration), or … */
  massRatio: 2,
  /** … this x what we have round that sector (strength.unitValue both sides), or … */
  overRatio: 2,
  /** … closing at this speed (m/s) with at least closeShare of the mass. */
  closeMps: 0.8,
  closeShare: 0.6,
  /** A lane stays part of a threat while it holds this share of the least that makes it one (massMinSquads x closeShare): one squad that walks over a lane's edge is no change. */
  keepShare: 0.5,
  /** A new concentration within this of a known threat's middle is that threat (m). */
  matchM: 450,
  /** Levels: 2 (serious) in contact or at this ratio (known enemy in its lanes : ours round them); 3 (beyond holding) in contact at tradeRatio against all we can bring. The level is what the known body is at this look; one it has reached stands while its ratio is above levelKeep x what made it. */
  levelKeep: 0.75,
  seriousRatio: 1.5,
  tradeRatio: 3,
  /** In contact: the enemy's lead within this of our stand line (m); it is broken off when the lead is contactLeaveM farther. */
  contactM: 260,
  contactLeaveM: 120,

  // ---- 2a. thicken

  // ---- 2b. the operational reserve (one per front that holds sectors)

  // ---- 2c. shoulders
  /** A pocket: sectors of a threat that fell back within pocketMemoryS, or with the enemy's lead this far behind their cut line (m). */
  pocketLeadM: 120,

  // ---- 2d. counter-attack into the base of the pocket
  counterStallM: 40,

  // ---- 2e. trade space
  /** A bridge within this of a threatened sector of a threat of at least demolitionLevel is prepared for demolition (demolition.ts keeps its own guards and decides the firing). */
  demolitionM: 380,
  demolitionLevel: 2,

  // ---- 2f. the HQ's own axes (sectorAxis.ts)

  // ---- supply (supplyLines.ts): a penetration this near the feed route of the stretch it broke into is serious at once (m)
  feedNearM: 320,

  // ---- the pincer: two threats seen as one
  /** Two confirmed threats on one line, each a penetration at least pincerArmDepthM deep, whose middles are pincerMinApartM … pincerMaxApartM apart, are a pincer. */
  pincerArmDepthM: 120,
  /** … or, by CONVERGING DIRECTION: each at least convergeDepthShare of that deep, their heads (tracked every headStepM of advance) going toward each other by at least convergeCos. */
  convergeDepthShare: 0.5,
  convergeCos: 0.35,
  headStepM: 40,
  pincerMinApartM: 400,
  pincerMaxApartM: 2000,
  /** … and up to this far apart when their heads CONVERGE (a grand envelopment: envelop.ts; two deep penetrations that far apart which do not turn toward each other are two attacks, not one ring). */
  pincerWideApartM: 6000,
} as const;

export interface ThreatRecord {
  readonly id: number;
  /** Sector ids of its lanes, the one with the most enemy, and the nearest place (for the report). */
  sectors: number[];
  centre: number;
  place: string | null;
  /** Middle of the known enemy mass, its value (strength.unitValue) and how many units. */
  pos: V2;
  strength: number;
  units: number;
  /** Ours round those sectors. */
  own: number;
  /** Heading of the mass toward our line (rad) and its speed toward it (m/s; < 0: going away). */
  dir: number;
  closing: number;
  /** The way its head is going (rad; undefined until it has advanced headStepM) and where it was measured from. */
  headDir?: number;
  headFrom?: V2;
  seenAt: number;
  /** 1 massing, 2 serious / in contact, 3 beyond holding. */
  level: 0 | 1 | 2 | 3;
  contact: boolean;
  /** The penetration: the sectors that gave way, the two that hold its sides (sector id or -1), how deep the enemy's lead is behind the shoulders' line (m). */
  pocket: number[];
  shoulders: [number, number];
  depthM: number;
  /** Known enemy value in the pocket. */
  inPocket: number;
  /** The enemy's lead (m along the centre sector's facing; smaller = deeper). */
  lead: number;
  /** Where that lead is, and how far from the feed route of the stretch it threatens (m; supplyLines.ts). */
  leadPos: V2 | null;
  feedM: number;
}

export interface DefenceBoard {
  seq: number;
  /** Where the side knows the enemy's units to be, by unit id (knownFoes.ts), and when that was brought up to date. */
  known?: Record<number, KnownFoe>;
  knownAt?: number;
  threats: ThreatRecord[];
  /** Sector id -> what was read in its lane last time. */
  lanes: Record<number, { enemy: number; n: number; cp: number; lead: number; at: number; closing: number }>;
  /** Two threats recognised as one pincer: their ids, the sectors of the salient between them, the gap between their leads (m) and how fast it closes (m/s). */
  pincer: { a: number; b: number; salient: number[]; between?: number[]; since: number; gapM: number; closing: number; at: number } | null;
  /** Bridges on the salient's way out: not to be blown while the salient stands. */
  noBlow: V2[];
  /** Lab / report counters. */
  pincersSeen: number;
  firstThreatAt: number;
}

export const createDefenceBoard = (): DefenceBoard => ({ seq: 1, threats: [], lanes: {}, pincer: null, noBlow: [], pincersSeen: 0, firstThreatAt: 0 });

interface HasDefence { readonly command: { defence?: DefenceBoard; sectors?: { list: readonly { id: number; standMid: V2 }[] } } }

/** The threats `f` knows of (the auto-HQ, the HUD and the lab read these). */
export const threatsOf = (f: HasDefence): readonly ThreatRecord[] => f.command.defence?.threats ?? [];


/** demolition.ts: does a threat ask for the bridge at `pos` to be prepared? Read-only. */
export function threatAsksDemolition(f: HasDefence, pos: V2): boolean {
  const list = f.command.sectors?.list;
  if (!list) return false;
  // (not the bridge the salient of a pincer goes out over)
  if (f.command.defence?.noBlow.some((p) => Math.hypot(p.x - pos.x, p.z - pos.z) <= 60)) return false;
  for (const t of threatsOf(f)) {
    if (t.level < DEFENCE.demolitionLevel) continue;
    for (const id of t.sectors) {
      const s = list.find((x) => x.id === id);
      if (s && Math.hypot(s.standMid.x - pos.x, s.standMid.z - pos.z) <= DEFENCE.demolitionM) return true;
    }
  }
  return false;
}
