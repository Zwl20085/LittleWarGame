/**
 * Takes telegrams written elsewhere into the game: checks them line by line and appends the good ones to their packs.
 *
 *   npx vite-node scripts/telegrams.ts <file.txt> [--write]        (without --write it only reports)
 *
 * The file: `## moment`, then one telegram a line (the moments and their slots: src/ui/wire/reporter.ts). A line that breaks a
 * rule is left out and listed with the reason, so are lines nearly the same as one already there.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { bare } from '../src/ui/wire/deck';
import { MOMENTS, type MomentKey } from '../src/ui/wire/reporter';
import { TELEGRAMS } from '../src/ui/wire/texts';

const PACKS = ['textEventsZh', 'textFightZh', 'textQuietZh'].map((n) => `src/ui/wire/${n}.ts`);
const LONGEST = 36;
/** Things there are none of in the game, and things a moment does not prove. */
const NOT_THERE = /战壕|堑壕|壕沟|铁丝网|地雷/;
const WEATHER = /下雨|雨水|雨夜|大雨|暴雨|淋雨|下雪|大雪|雪地|积雪|寒冬|冬天/;
/** Moments only a ship writes from, and those a ship may write from too. */
const SEA = /^(sea|sub|carrier|convoy|troopSea|tradeSea|shoreFire)/;
const SEA_TOO = /^(kill|loss\w*Ship)/;
/** Moments only men on foot write from, only tanks, and those guns do not (reporter.ts). */
const FOOT = /^(rout|rally|hitFoot|critFoot|ammoLow|ammoOut|resupplied|pactMade|pactEnd|sideOut|woodQuiet|fieldQuiet|houseQuiet|garrison|advance|foeFoot|foeTank|assault|mgFire|ride|desant|recon|commander|engRoad|engRail|engBridge)$/;
const TANK = /^(duel|tankFoot|tankGun|tankMove|tankIdle|hitTank|critTank)$/;
const NO_GUNS = /^(refit|heavyHelp|spotted|spottedTank)$/;
const PLACE = /\{p\}(城里|街上|镇上|镇里)/;

const slotFree = (line: string): string => bare(line).replace(/\{\w\}/g, '');
const pairs = (s: string): Set<string> => { const c = slotFree(s).replace(/[，。！？：；、“”…—\s]/g, ''); return new Set(Array.from({ length: Math.max(0, c.length - 1) }, (_, i) => c.slice(i, i + 2))); };
const alike = (a: Set<string>, b: Set<string>): number => { let n = 0; for (const x of a) if (b.has(x)) n++; return n / Math.max(1, a.size, b.size); };

/** Why this line cannot go into the pack of `key` (null: it can). */
function fault(key: MomentKey, line: string): string | null {
  const own: string = MOMENTS[key];
  const alien = [...line.matchAll(/\{(\w)\}/g)].map((m) => m[1]).filter((s) => !`pha${own.replace(/[BR]/g, '')}`.includes(s));
  if (alien.length > 0) return `占位符不能用：${alien.join(' ')}`;
  const tag = /^([FTGSLBR]):/.exec(line)?.[1];
  if (tag && !(SEA.test(key) ? 'S' : `${FOOT.test(key) ? 'FL' : TANK.test(key) ? 'TL' : NO_GUNS.test(key) ? 'FTL' : 'FTGL'}${SEA_TOO.test(key) ? 'S' : ''}${own.replace(/[^BR]/g, '')}`).includes(tag)) return `这个时机用不了标记 ${tag}:`;
  if (/[{}]/.test(line.replace(/\{\w\}/g, ''))) return '花括号写坏了';
  if (/[`\\$]/.test(line)) return '有反引号、反斜杠或美元符号';
  if (/^[A-Z][：:]/.test(bare(line)) || /^[A-Z]：/.test(line)) return '行首标记写错';
  if (!/[\u4e00-\u9fff]/.test(line)) return '没有中文';
  if (/\p{Extended_Pictographic}/u.test(line)) return '有表情符号';
  const n = bare(line).replace(/\{\w\}/g, '三个字').length;
  if (n > LONGEST) return `太长（${n} 字）`;
  if (NOT_THERE.test(line)) return '写了游戏里没有的东西';
  if (WEATHER.test(line)) return '写了天气或季节';
  if (PLACE.test(line)) return '{p} 后面接了“城里”“街上”';
  return null;
}

function read(text: string): { key: string; line: string }[] {
  const out: { key: string; line: string }[] = [];
  let key = '';
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    // (a list mark, a number, quotation marks round the whole line: taken off)
    const line = raw.trim().replace(/^(?:[-*•]\s+|\d+[.、)]\s*(?!\d))/, '').replace(/^["「](.*)["」]$/, '$1').replace(/^([FTGSLBR])：/, '$1:').replace(/^([FTGSLBR]):\s+/, '$1:');
    if (raw.trim().startsWith('#')) key = raw.replace(/[#*\s]/g, '').split(/[^\w]/)[0] || raw.trim();
    else if (line && key && !/^(```|---)/.test(line)) out.push({ key, line });
  }
  return out;
}

function main(): void {
  const [file] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const lines = read(readFileSync(file, 'utf8'));
  const known = Object.values(TELEGRAMS.zh).flat().map((l) => ({ l, p: pairs(l) }));
  const good: Record<string, string[]> = {};
  const bad: string[] = [];
  for (const { key, line } of lines) {
    const why = !(key in MOMENTS) ? '没有这个时机' : fault(key as MomentKey, line);
    const p = pairs(line);
    const twin = why ? undefined : known.find((k) => bare(k.l) === bare(line) || (p.size >= 4 && k.p.size >= 4 && alike(p, k.p) >= 0.6));
    if (why || twin) { bad.push(`${key}: ${line}\n    ${why ?? `和已有的太像：${twin!.l}`}`); continue; }
    known.push({ l: line, p });
    (good[key] ??= []).push(line);
  }
  const n = Object.values(good).reduce((s, l) => s + l.length, 0);
  console.log(`${lines.length} 条，收下 ${n} 条，剔除 ${bad.length} 条`);
  if (bad.length > 0) console.log(`\n剔除：\n${bad.join('\n')}`);
  console.log(`\n各时机收下：${Object.entries(good).map(([k, l]) => `${k} ${l.length}`).join('，')}`);
  if (!process.argv.includes('--write')) return;
  for (const path of PACKS) {
    let text = readFileSync(path, 'utf8');
    for (const [key, add] of Object.entries(good)) text = text.replace(new RegExp(`(\\n  ${key}: \`[^\`]*)\``), (_, pack: string) => `${pack}\n${add.join('\n')}\``);
    writeFileSync(path, text);
  }
}
main();
