/** 6.0 live battle report (ui/battleReport.ts); merged into the main dictionaries in i18n.ts. */
export const REPORT_ZH: Record<string, string> = {
  'rep.btn': '战报', 'rep.btnTip': '战报：实时伤亡统计（J）', 'rep.title': '战报', 'rep.at': '截至 {t}', 'rep.final': '终局',
  'rep.fogNote': '战争迷雾：只列出我方损失与我方确认的战果。',
  'rep.side': '阵营', 'rep.produced': '出兵', 'rep.lost': '损失', 'rep.kills': '歼敌', 'rep.ratio': '战损比', 'rep.ratioTip': '歼敌 ÷ 损失（单位数）',
  'rep.value': '损失价值', 'rep.valueTip': '损失单位的兵员 + 军需造价', 'rep.places': '据点 得/失', 'rep.works': '工事守备 失/毁', 'rep.worksTip': '炮楼、暗堡内的固定守备组：损失 / 摧毁（不计入单位损失）',
  'rep.byArm': '各兵种损失', 'rep.byCause': '损失原因', 'rep.killsByArm': '各兵种战果（歼敌数）', 'rep.arm': '兵种', 'rep.cause': '原因',
  'rep.ownLost': '我方损失', 'rep.ownKills': '我方歼敌', 'rep.total': '合计', 'rep.none': '暂无伤亡',
  'rep.timeline': '伤亡时间线', 'rep.perBucket': '每 {s} 秒', 'rep.cumulative': '累计', 'rep.lineLost': '损失', 'rep.lineKills': '歼敌',
  'rep.captures': '据点易手', 'rep.noCaptures': '尚无据点易手', 'rep.neutral': '无主', 'rep.more': '（仅列最近 {n} 条）',
  'rep.cause.rifle': '步枪火力', 'rep.cause.mg': '机枪', 'rep.cause.assault': '近战突击（手榴弹）', 'rep.cause.mortar': '迫击炮', 'rep.cause.howitzer': '榴弹炮', 'rep.cause.salvo': '火箭炮',
  'rep.cause.tankGun': '坦克炮', 'rep.cause.atGun': '反坦克炮', 'rep.cause.rocket': '火箭筒', 'rep.cause.fortGun': '暗堡火炮', 'rep.cause.mine': '地雷', 'rep.cause.collapse': '工事 / 桥梁垮塌', 'rep.cause.surrendered': '投降被俘', 'rep.cause.evacuated': '败退撤离', 'rep.prisoners': '俘虏 获/失', 'rep.prisonersTip': '溃散后被敌步兵追上，或在被封闭的包围圈中投降的部队：我方俘获 / 我方被俘', 'rep.supply': '补给 送达/损失', 'rep.supplyTip': '卡车与前进补给点交到部队手中的弹药 / 随卡车被毁或补给点被夺而损失的弹药', 'rep.cause.other': '其他',
  'rep.classes': '各兵种战斗贡献', 'rep.dmg': '造成伤害', 'rep.dmgTip': '实际扣除的敌方生命（不含溢出与误伤）', 'rep.dmgShare': '占比', 'rep.dmgShareTip': '占所列各方全部伤害的比例',
  'rep.perS': '每单位秒伤', 'rep.perSTip': '伤害 ÷ 该兵种在场单位的总秒数；机枪与迫击炮的伤害含工事内的固定守备组', 'rep.destroyed': '摧毁价值', 'rep.destroyedTip': '摧毁的敌方单位造价（兵员 + 军需）', 'rep.payback': '价值比', 'rep.paybackTip': '摧毁价值 ÷ 该兵种投入的造价',
  'rep.crossKills': '伤亡矩阵（各方合计）', 'rep.crossDmg': '伤害矩阵（各方合计）', 'rep.crossTip': '行：攻击方兵种；列：被摧毁 / 受伤的兵种', 'rep.byVictim': '攻击方 ＼ 目标', 'rep.mines': '地雷/垮塌', 'rep.ownFire': '误伤', 'rep.fixed': '工事守备',
  'rep.kind.point': '要点', 'rep.kind.village': '村庄', 'rep.kind.town': '城镇', 'rep.kind.city': '城市',
};

export const REPORT_EN: Record<string, string> = {
  'rep.btn': 'Report', 'rep.btnTip': 'Battle report: live casualty figures (J)', 'rep.title': 'Battle report', 'rep.at': 'as of {t}', 'rep.final': 'final',
  'rep.fogNote': 'Fog of war: only your own losses and your confirmed kills are listed.',
  'rep.side': 'Side', 'rep.produced': 'Produced', 'rep.lost': 'Lost', 'rep.kills': 'Destroyed', 'rep.ratio': 'Kill / loss', 'rep.ratioTip': 'Enemy units destroyed ÷ units lost',
  'rep.value': 'Value lost', 'rep.valueTip': 'P + M cost of the units lost', 'rep.places': 'Places +/−', 'rep.works': 'Emplacements −/+', 'rep.worksTip': 'Fixed pillbox and bunker crews: lost / destroyed (outside the unit losses)',
  'rep.byArm': 'Losses by arm', 'rep.byCause': 'Losses by cause', 'rep.killsByArm': 'Kills by arm (enemy units destroyed)', 'rep.arm': 'Arm', 'rep.cause': 'Cause',
  'rep.ownLost': 'Own losses', 'rep.ownKills': 'Enemy destroyed', 'rep.total': 'Total', 'rep.none': 'No casualties yet',
  'rep.timeline': 'Casualty timeline', 'rep.perBucket': 'Per {s} s', 'rep.cumulative': 'Cumulative', 'rep.lineLost': 'lost', 'rep.lineKills': 'destroyed',
  'rep.captures': 'Places changing hands', 'rep.noCaptures': 'No place has changed hands yet', 'rep.neutral': 'unheld', 'rep.more': '(latest {n} shown)',
  'rep.cause.rifle': 'Rifle fire', 'rep.cause.mg': 'Machine guns', 'rep.cause.assault': 'Close assault (grenades)', 'rep.cause.mortar': 'Mortars', 'rep.cause.howitzer': 'Howitzers', 'rep.cause.salvo': 'Rockets',
  'rep.cause.tankGun': 'Tank guns', 'rep.cause.atGun': 'AT guns', 'rep.cause.rocket': 'Rocket launchers', 'rep.cause.fortGun': 'Casemate guns', 'rep.cause.mine': 'Mines', 'rep.cause.collapse': 'Collapse (works / bridge)', 'rep.cause.surrendered': 'Surrendered', 'rep.cause.evacuated': 'Left the map (eliminated)', 'rep.prisoners': 'Prisoners taken / lost', 'rep.prisonersTip': 'Broken squads that enemy foot caught up with, or that surrendered inside a sealed pocket: taken by this side / lost by it', 'rep.supply': 'Supply delivered / lost', 'rep.supplyTip': 'Ammunition handed to units by trucks and forward dumps / lost with trucks destroyed loaded and dumps overrun', 'rep.cause.other': 'Other',
  'rep.classes': 'What each arm did', 'rep.dmg': 'Damage dealt', 'rep.dmgTip': 'Health taken off enemy units (no overkill, no own fire)', 'rep.dmgShare': 'Share', 'rep.dmgShareTip': 'Share of all damage dealt by the sides shown',
  'rep.perS': 'Per unit-second', 'rep.perSTip': 'Damage ÷ seconds all units of the arm spent on the field; MG and mortar damage includes the fixed crews of emplacements', 'rep.destroyed': 'Cost destroyed', 'rep.destroyedTip': 'P + M cost of the enemy units destroyed', 'rep.payback': 'Cost ratio', 'rep.paybackTip': 'Cost destroyed ÷ cost spent on the arm',
  'rep.crossKills': 'Casualty matrix (all sides)', 'rep.crossDmg': 'Damage matrix (all sides)', 'rep.crossTip': 'Rows: the attacking arm; columns: the arm destroyed / damaged', 'rep.byVictim': 'Attacker \\ target', 'rep.mines': 'Mine/collapse', 'rep.ownFire': 'Own fire', 'rep.fixed': 'Fixed crew',
  'rep.kind.point': 'point', 'rep.kind.village': 'village', 'rep.kind.town': 'town', 'rep.kind.city': 'city',
};
