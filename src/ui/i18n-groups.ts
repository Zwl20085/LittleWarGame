/** 6.0 battle groups: orders to a group, forced directives; merged into the main dictionaries in i18n.ts. */
export const GROUPS_ZH: Record<string, string> = {
  'log.directiveBinding': '统帅部：总方针为强制命令',
  'log.directiveForcedNowhere': '统帅部：强制进攻需要指定方向，请在地图上点选；未指定前仍由统帅部权衡',
  'log.raidersFormed': '{group}组建：{n} 辆轻型坦克，专事袭扰敌后',
  'hq.raidAuto': '袭扰群：自动（{n}）', 'hq.raidSet': '袭扰群：{n}（现有 {has}）', 'hq.raidLess': '减少袭扰群', 'hq.raidMore': '增加袭扰群',
  'hq.raidTip': '自动时由统帅部按作战风格决定：主攻、防线和预备队用不上的快速部队，每条敌补给路派一个群。用 − 和 + 指定数量，点此恢复自动。',
  'log.groupOrderLost': '{group}已不复存在，你给它的任务随之终止',
  'fail.FIXED_GROUP': '守备群是固定火力和工事守军，只能就地防守',
  'group.fixed': '固定火力与工事守军：就地防守，不能调动',
  'group.taskTipGuns': '选择后在地图上点击要打击的地点：炮兵群到射程内的阵地就位支援，不会开进该地点',
  'prio.group.hq': '统帅部', 'prio.group.you': '你给战斗群的命令', 'prio.group.line': '你的防御线',
  'hq.forced': '强制 · 兵力比 {ratio} : 1',
  'hq.arrival': '{n} 支 · 约 {t} 后到', 'group.staff': '指挥官 {n}/{all}', 'group.staffDue': '指挥官 {n}/{all} · 下一位 {t} 后到任', 'group.staffPay': '指挥官 {n}/{all} · 等待兵员任命下一位',
  'hq.forcedWeak': '强制 · 兵力比 {ratio} : 1 ⚠ 兵力不足',
};

export const GROUPS_EN: Record<string, string> = {
  'log.directiveBinding': 'Supreme HQ: the directive is a binding order',
  'log.directiveForcedNowhere': 'Supreme HQ: a forced attack needs a direction, click one on the map; until then the HQ weighs it itself',
  'log.raidersFormed': '{group} formed: {n} light tanks, to raid behind his line',
  'hq.raidAuto': 'Raiders: auto ({n})', 'hq.raidSet': 'Raiders: {n} (now {has})', 'hq.raidLess': 'Fewer raiding groups', 'hq.raidMore': 'More raiding groups',
  'hq.raidTip': 'On automatic the HQ decides by your doctrine: fast troops that the main effort, the line and the reserve do not need, one group for each enemy supply road. Set a number with − and +; click here for automatic.',
  'log.groupOrderLost': '{group} no longer exists; the task you gave it has ended',
  'fail.FIXED_GROUP': 'A guard group is fixed weapons and garrisons: it can only hold where it stands',
  'group.fixed': 'Fixed weapons and garrisons: they hold where they stand and cannot be moved',
  'group.taskTipGuns': 'Then click the ground to bring under fire: the battery takes post within range of it; it does not go there',
  'prio.group.hq': 'Supreme HQ', 'prio.group.you': 'your order to the group', 'prio.group.line': 'your defence line',
  'hq.forced': 'Forced · ratio {ratio} : 1',
  'hq.arrival': '{n} units · about {t} away', 'group.staff': 'Commanders {n}/{all}', 'group.staffDue': 'Commanders {n}/{all} · next in {t}', 'group.staffPay': 'Commanders {n}/{all} · manpower short for the next',
  'hq.forcedWeak': 'Forced · ratio {ratio} : 1 ⚠ too weak',
};
