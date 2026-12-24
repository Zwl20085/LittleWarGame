/**
 * 6.0 battle groups: the texts that explained the OLD fronts, as they read with COMMAND6_AB.on. `t` (i18n.ts) takes a
 * key from here first while the switch is on; when the fronts are removed these replace the entries of the same key.
 */
export const GROUPS_ZH: Record<string, string> = {
  'dir.forceTip': '开启后，带方向的进攻总方针为强制命令：即使兵力比不足，统帅部也在该方向发起战役（保卫首都的兵力不动），命令有效期间不因敌军增援而放弃；兵力比作为警告显示',
  'dir.forceOn': '强制执行：开 — 统帅部在你指定的方向发起战役，兵力不足也执行',
  'dir.forceOff': '强制执行：关 — 统帅部兵力不足时不发起战役',
  'log.directiveForced': '统帅部：总方针为强制命令，指定方向兵力不足也发起战役',
  'hq.forced': '强制 · 兵力比 {ratio} : 1',
  'hq.forcedWeak': '强制 · 兵力比 {ratio} : 1 ⚠ 兵力不足',
  'dir.tip.offensive': '统帅部的兵力计划优先进攻：集中战斗群发起战役（正面突破或钳形合围）；可点选方向，计划优先选该方向的方案',
  'dir.tip.advance': '统帅部自行权衡：兵力占优处进攻，不足处防守（默认）',
  'dir.tip.defend': '各战斗群固守，只对明显弱敌反击；可点选受威胁地点，该处的防线最先配足兵力',
  'dir.tip.fortify': '固守并由工兵沿防线构筑工事；可拖出一条防线，成为永备筑垒地域',
  'dir.tip.contract': '放弃突出部，战斗群撤至己方城镇一线并驻守',
  'dir.how': '选总方针（Z X C V B）；统帅部的兵力计划据此给各战斗群派任务，左侧清单显示每个群的任务、状态与原因',
  'cmd.hint': '部队平时随所属战斗群执行任务 · 右键地面：移动，到达后归建 · 右键敌人：集火 · Alt+右键：原地转向',
  'zone.unheld': '无战斗群驻守',
  'cam.tip.follow': '跟随选中的部队或战斗群（F）',
  'cam.noFollow': '先选中部队，或在清单里选一个战斗群，再按 F 跟随',
  'draw.forceAuto': '兵力：就近的战斗群，至多为步兵群与装甲群总数的一半',
  'wdoc.desc.maneuver': '保持庞大的机动主力（装甲、摩托化、炮兵），寻找孤立的敌军集团，以 1.5:1 以上优势决战；不打劣势仗，击溃敌军主力前不急于争城。',
  'log.zonePlanned': '统帅部批准 {point} 筑垒地域（永备工事）',
  'help.body': '最高统帅部总方针：Z 全线进攻 · X 稳步推进 · C 全线防御 · V 筑垒固守 · B 战略收缩 → 进攻 / 防御 / 筑垒可在地图上点选方向或重点，筑垒可拖出防线（Shift 连续）\n战斗群：军队编成若干战斗群，统帅部的兵力计划给每个群一项任务；左侧清单按任务分栏，写明状态与原因 · 1–8 或点清单选一个群 → 选任务 → 在地图上点地点，该群归你指挥（★），「交还」后回到统帅部\n筑垒地域：划出的防线是永备工事，换方针不撤；统帅部卡“筑垒地域”列出进度，可取消\n部队（可选）：左键/拖框选择 · 右键移动/集火 · A 攻击移动 · H 固守 · R 撤退 · G 归建\n镜头：WASD/中键 平移 · Q/E 旋转 · [ / ] 或 PgDn/PgUp 俯角 · 滚轮 缩放 · Tab 总览（再按返回）· F 跟随部队/选中的战斗群 · O 环绕 · K 战斗镜头 · Esc 退出镜头模式 · Space 暂停 · U 隐藏界面 · Y 技术升级 · J 战报 · P 架浮桥 · N 炸桥 · Esc 取消/菜单',
};

export const GROUPS_EN: Record<string, string> = {
  'dir.forceTip': 'On: an offensive directive with a direction is binding: the HQ begins the operation there although its ratio is too low (the capital\'s guard stays) and does not give it up when the enemy reinforces, while the order stands; the ratio is shown as a warning',
  'dir.forceOn': 'Force on — the HQ begins the operation where you pointed, even with too little',
  'dir.forceOff': 'Force off — the HQ begins no operation it cannot pay for',
  'log.directiveForced': 'Supreme HQ: the directive is binding; the operation begins in the named direction even with too little',
  'hq.forced': 'Forced · ratio {ratio} : 1',
  'hq.forcedWeak': 'Forced · ratio {ratio} : 1 ⚠ too weak',
  'dir.tip.offensive': 'The HQ\'s force plan prefers the attack: it masses battle groups for an operation (a frontal breakthrough or a pincer); click a direction and the plan prefers the options there',
  'dir.tip.advance': 'The HQ weighs it itself: it attacks where it is stronger and holds where it is not (default)',
  'dir.tip.defend': 'The battle groups hold and counter-attack only a clearly weaker enemy; click a threatened place and the line there is manned in full first',
  'dir.tip.fortify': 'Hold, and have engineers fortify the line; drag a line to make it a permanent fortified zone',
  'dir.tip.contract': 'Exposed ground is given up; the battle groups fall back to the line of the own towns and garrison them',
  'dir.how': 'Pick the directive (Z X C V B); the HQ\'s force plan gives the battle groups their tasks accordingly, and the list on the left shows each group\'s task, state and reason',
  'cmd.hint': 'Units normally act with their battle group on its task · Right-click ground: move, then rejoin · Right-click enemy: focus fire · Alt+right-click: hold and face there',
  'zone.unheld': 'unheld',
  'cam.tip.follow': 'Follow the selected unit or battle group (F)',
  'cam.noFollow': 'Select a unit, or a battle group in the list, then press F to follow',
  'draw.forceAuto': 'Force: the nearest battle groups, at most half of the infantry and armour groups',
  'wdoc.desc.maneuver': 'A large mobile main body (armour, motorized, artillery) roams for a decisive battle against an isolated enemy force at 1.5:1 or better; declines bad odds, cares little for towns until the enemy army is broken.',
  'log.zonePlanned': 'Supreme HQ approves a fortified zone (permanent works) at {point}',
  'help.body': 'Supreme HQ directive: Z general offensive · X steady advance · C general defence · V fortify and hold · B strategic contraction → offensive / defence / fortify may take a click (direction, threatened place) or a dragged line for Fortify (Shift keeps placing)\nBattle groups: the army is organised in battle groups and the HQ\'s force plan gives each one task; the list on the left is ordered by task and shows state and reason · 1–8 or a click in the list selects a group → choose a task → click the place on the map: the group is yours (★) until you release it\nFortified zones: a drawn line is a permanent project that survives new directives; the Supreme HQ card lists their progress and can cancel one\nUnits (optional): LMB/drag select · RMB move/focus · A attack-move · H hold · R retreat · G rejoin\nCamera: WASD/MMB pan · Q/E rotate · [ / ] or PgDn/PgUp tilt · Wheel zoom · Tab overview (again to return) · F follow unit / selected battle group · O orbit · K battle cam · Esc leave camera mode · Space pause · U hide HUD · Y upgrades · J battle report · P pontoon · N demolish bridge · Esc cancel/menu',
};
