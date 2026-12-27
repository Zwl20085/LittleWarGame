/** 6.1 aircraft (sim/air.ts, ui/airPanel.ts); merged into the main dictionaries in i18n.ts. */
export const AIR_ZH: Record<string, string> = {
  'air.auto': '飞机：参谋调度', 'air.manual': '飞机：你来调度',
  'air.autoTip': '参谋部自行购买飞机并决定飞往哪里。关掉后只按你的命令起飞；你的命令任何时候都有效。',
  'air.recon': '侦察机', 'air.attack': '攻击机',
  'air.buy': '购{kind} {p}·{m}', 'air.buyTip': '一次买下：兵员 {p}，军需 {m}；以后每次整备再花军需 {r}。', 'air.buyMore': '再买一架攻击机：兵员 {p} · 军需 {m}', 'air.locked': '{kind} {t} 起',
  'air.state.refit': '{kind} {s}秒', 'air.state.unpaid': '{kind} 缺军需', 'air.state.ready': '{kind} 待命', 'air.state.out': '{kind} 出击', 'air.state.over': '{kind} 盘旋', 'air.state.home': '{kind} 返航',
  'air.reconTip': '在地图上点一处，侦察机就去那里盘旋，让火炮看得见目标；每次整备好都再飞过去，再按一次交还参谋部。',
  'air.reconSet': '侦察机 定点', 'air.attackSet': '攻击机 已预定', 'air.attackTip': '在地图上点一处，攻击机去那里投弹；都不空时，下一架准备好的先去，再按一次取消。每次出击要花军需 {m}；目标旁 {safe} 米内有我方部队时不投弹。',
  'air.pick.recon': '点击地图：侦察机去哪里盘旋（Esc 取消）', 'air.pick.attack': '点击地图：攻击机轰炸哪里（Esc 取消）',
  'log.bombsHeld': '攻击机没有投弹：目标旁有我方或盟友部队', 'log.planeLost': '我方{plane}被击落', 'log.planeDowned': '击落敌方{plane}',
  'fail.NO_PLANE': '没有这种飞机',
  'rep.cause.air': '飞机轰炸', 'rep.cause.aaGun': '高射炮平射',
};

export const AIR_EN: Record<string, string> = {
  'air.auto': 'Aircraft: staff', 'air.manual': 'Aircraft: yours',
  'air.autoTip': 'The staff buys aircraft and decides where they fly. Off: they take off on your orders only. Your orders always count.',
  'air.recon': 'recon plane', 'air.attack': 'attack plane',
  'air.buy': 'Buy {kind} {p}·{m}', 'air.buyTip': 'Bought once: {p} manpower, {m} munitions; every refit costs {r} munitions more.', 'air.buyMore': 'Another attack aircraft: {p} manpower · {m} munitions', 'air.locked': '{kind}: from {t}',
  'air.state.refit': '{kind}: {s} s', 'air.state.unpaid': '{kind}: no munitions', 'air.state.ready': '{kind}: ready', 'air.state.out': '{kind}: out', 'air.state.over': '{kind}: circling', 'air.state.home': '{kind}: returning',
  'air.reconTip': 'Pick a place: the recon aircraft circles there, so the guns can see their targets. It goes back there after every refit; press again to hand it back to the staff.',
  'air.reconSet': 'recon plane: set', 'air.attackSet': 'attack plane: next', 'air.attackTip': 'Pick a place: an attack aircraft bombs it, the next one ready if all are busy (press again to call it off). A sortie costs {m} munitions; it holds its bombs with our own troops within {safe} m.',
  'air.pick.recon': 'Click the map: where the recon aircraft circles (Esc cancels)', 'air.pick.attack': 'Click the map: what the attack aircraft bombs (Esc cancels)',
  'log.bombsHeld': 'The attack aircraft held its bombs: friendly troops at the target', 'log.planeLost': 'We lost a {plane}', 'log.planeDowned': 'Enemy {plane} shot down',
  'fail.NO_PLANE': 'You have no such aircraft',
  'rep.cause.air': 'Air attack', 'rep.cause.aaGun': 'AA guns (ground fire)',
};
