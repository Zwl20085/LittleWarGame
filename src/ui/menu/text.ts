/**
 * 5.1 start-screen strings (zh default + en). Kept beside the menu modules so the shared
 * i18n.ts stays untouched; `mt` falls back to the main dictionary for every other key.
 */
import { lang, t } from '../i18n';

type Dict = Readonly<Record<string, string>>;

export const MENU_ZH: Dict = {
  'mn.kicker': '作战沙盘 · 第 {n} 号图幅',
  'mn.name': '小小战争',
  'mn.nameAlt': 'LITTLE WAR',
  'mn.tagline': '二战即时战斗沙盘',
  'mn.start': '开始作战',
  'mn.startDesc': '四方混战 · 随机生成地图 · 普通难度 · 战争迷雾',
  'mn.setup': '自定义作战',
  'mn.setupDesc': '地图、参战方、难度、敌情、作风与种子',
  'mn.spectate': '观战',
  'mn.spectateDesc': '全 AI 对战，自由镜头',
  'mn.labs': '实验室',
  'mn.labsDesc': '特效与单位调试场景',
  'mn.settings': '设置',
  'mn.settingsDesc': '画质、声音、界面缩放、镜头与更新',
  'mn.language': 'English',
  'mn.languageDesc': '切换界面语言 · Switch to English',
  'mn.quit': '退出游戏',
  'mn.quitDesc': '关闭程序',
  'mn.back': '返回',
  'mn.keys': '↑↓ 选择 · Enter 确认 · Esc 返回',
  'mn.live': '实况沙盘',
  'mn.still': '沙盘静帧',
  'mn.deploying': '沙盘布设中 {p}%',
  'mn.liveMap': '生成战线 #{seed}',
  'mn.setupTitle': '作战命令',
  'mn.setupKicker': '自定义作战 · 参数',
  'mn.preview': '地图预览',
  'mn.previewBusy': '测绘中……',
  'mn.previewNone': '预览不可用',
  'mn.forces': '参战兵力',
  'mn.forceMix': '我方作战倾向',
  'mn.spectateFog': '观战模式下所有部队均可见（战争迷雾不生效）。',
  'mn.labsTitle': '实验室',
  'mn.labsKicker': '开发者场景 · 会重新载入页面',
  'mn.lab.fx': '特效实验室',
  'mn.lab.fxDesc': '爆炸、烟雾与火光逐项回放（?lab=fx）',
  'mn.lab.units': '单位实验室',
  'mn.lab.unitsDesc': '士兵与车辆模型、动作与细节层级（?lab=units）',
  'mn.lab.quick': '快速测试战场',
  'mn.lab.quickDesc': '跳过标题，直接进入生成地图公开沙盘（?quick&map=gen）',
  'mn.lab.stats': '性能面板战场',
  'mn.lab.statsDesc': '快速测试战场并打开帧时间面板（?quick&map=gen&stats）',
  'mn.lab.cli': '平衡、挑战与经验实验室为命令行工具：见 docs/BALANCE_LAB.md 与 scripts/。',
  'mn.settingsTitle': '设置',
};

export const MENU_EN: Dict = {
  'mn.kicker': 'OPERATIONS TABLE · SHEET {n}',
  'mn.name': 'LITTLE WAR',
  'mn.nameAlt': '小小战争',
  'mn.tagline': 'A WWII real-time battle diorama',
  'mn.start': 'Start',
  'mn.startDesc': '4-way free-for-all · generated map · normal · fog of war',
  'mn.setup': 'Skirmish setup',
  'mn.setupDesc': 'Map, sides, difficulty, intel, doctrine and seed',
  'mn.spectate': 'Spectate',
  'mn.spectateDesc': 'All-AI battle, free camera',
  'mn.labs': 'Labs',
  'mn.labsDesc': 'Effects and unit debug scenes',
  'mn.settings': 'Settings',
  'mn.settingsDesc': 'Graphics, sound, UI scale, camera and updates',
  'mn.language': '中文',
  'mn.languageDesc': 'Switch language · 切换为中文',
  'mn.quit': 'Quit',
  'mn.quitDesc': 'Close the game',
  'mn.back': 'Back',
  'mn.keys': '↑↓ Select · Enter Confirm · Esc Back',
  'mn.live': 'LIVE TABLE',
  'mn.still': 'TABLE STILL',
  'mn.deploying': 'SETTING THE TABLE {p}%',
  'mn.liveMap': 'Generated front #{seed}',
  'mn.setupTitle': 'Operation order',
  'mn.setupKicker': 'Skirmish setup · parameters',
  'mn.preview': 'Map preview',
  'mn.previewBusy': 'Surveying…',
  'mn.previewNone': 'Preview unavailable',
  'mn.forces': 'Forces',
  'mn.forceMix': 'Force mix',
  'mn.spectateFog': 'Spectating: all units visible (fog of war does not apply).',
  'mn.labsTitle': 'Labs',
  'mn.labsKicker': 'Developer scenes · reloads the page',
  'mn.lab.fx': 'Effects lab',
  'mn.lab.fxDesc': 'Blasts, smoke and fire replayed one by one (?lab=fx)',
  'mn.lab.units': 'Units lab',
  'mn.lab.unitsDesc': 'Soldier and vehicle models, motion and detail levels (?lab=units)',
  'mn.lab.quick': 'Quick test battle',
  'mn.lab.quickDesc': 'Skip the title into an open generated table (?quick&map=gen)',
  'mn.lab.stats': 'Stats battle',
  'mn.lab.statsDesc': 'Quick test battle with the frame-time overlay on (?quick&map=gen&stats)',
  'mn.lab.cli': 'Balance, challenge and experience labs are command-line tools: see docs/BALANCE_LAB.md and scripts/.',
  'mn.settingsTitle': 'Settings',
};

/** Menu string in the current language, falling back to the main dictionary. */
export function mt(key: string, params: Readonly<Record<string, string | number>> = {}): string {
  const dict = lang() === 'zh' ? MENU_ZH : MENU_EN;
  const raw = dict[key];
  if (raw === undefined) return t(key, { ...params });
  return raw.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? `{${k}}`));
}
