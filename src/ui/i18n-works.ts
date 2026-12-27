/**
 * 3.0 strings for defensive works (V30 §8), zh + en. Looked up by
 * i18n.t after the main dictionaries.
 */
export const WORKS_ZH: Record<string, string> = {
  'status.upgrading': '升级工事', 'status.layingMines': '布设雷场', 'status.repairing': '抢修国防圈',
  'log.workUpgraded': '工兵完成工事升级：{kind}',
  'log.workBuilt': '工兵建成：{kind}', 'log.minefieldGone': '一处雷场已被扫除或耗尽',
  'fail.BAD_SITE': '此处不能建设（离其他工事太近、地形不合适，或在敌占区）', 'fail.MAX_LEVEL': '已是最高等级', 'fail.BUSY': '工程进行中',
  'work.field_cover': '散兵坑', 'work.mg_bunker': '机枪碉堡', 'work.sandbag': '沙袋工事', 'work.pontoon': '浮桥', 'work.wire': '铁丝网',
  'work.fortress': '要塞', 'work.at_emplacement': '反坦克阵地', 'work.strongpoint': '国防圈支撑点', 'work.minefield': '雷场', 'work.bunker': '堡垒', 'work.pillbox': '炮楼', 'work.trench': '加固堑壕',
  'work.mg_nest': '机枪巢', 'work.gun_casemate': '火炮暗堡', 'work.mg_cupola': '混凝土机枪堡', 'work.gun_fort': '混凝土炮台',
  'log.trenchLevel': '工兵将一段堑壕升至 {level} 级', 'log.beltTaken': '堑壕线上的一处火力点被敌军攻占并炸毁',
  'belt.title': '堑壕线', 'belt.level': '{level} 级', 'belt.name1': '野战堑壕', 'belt.name2': '加固堑壕（机枪巢）', 'belt.name3': '暗堡防线（机枪巢 + 火炮暗堡）', 'belt.name4': '要塞带（混凝土堡垒 + 铁丝网）',
  'belt.capital': '首都防线', 'belt.works': '机枪 {mg} · 火炮 {gun}', 'belt.silent': '（哑火 {n}）', 'belt.worksTip': '嵌入堑壕、可自动开火的火力点', 'belt.building': '施工 {n} 段',
  'belt.up': '升级', 'belt.upTip': '整条堑壕升至 {level} 级：约 {p} P / {m} M，工兵逐段施工，开工一段付一段', 'belt.max': '满级', 'belt.ordered': '已下令',
  'minimap.obsRing': '首都观察圈',
};

export const WORKS_EN: Record<string, string> = {
  'status.upgrading': 'Upgrading works', 'status.layingMines': 'Laying a minefield', 'status.repairing': 'Repairing the perimeter',
  'log.workUpgraded': 'Engineers completed a works upgrade: {kind}',
  'log.workBuilt': 'Engineers completed: {kind}', 'log.minefieldGone': 'A minefield was cleared or used up',
  'fail.BAD_SITE': 'Cannot build here (too close to another work, bad terrain, or enemy ground)', 'fail.MAX_LEVEL': 'Already at the top level', 'fail.BUSY': 'Work in progress',
  'work.field_cover': 'foxholes', 'work.mg_bunker': 'MG bunker', 'work.sandbag': 'sandbags', 'work.pontoon': 'pontoon bridge', 'work.wire': 'barbed wire',
  'work.fortress': 'fortress', 'work.at_emplacement': 'AT emplacement', 'work.strongpoint': 'perimeter strongpoint', 'work.minefield': 'minefield', 'work.bunker': 'bunker', 'work.pillbox': 'pillbox', 'work.trench': 'fortified trench',
  'work.mg_nest': 'MG nest', 'work.gun_casemate': 'gun casemate', 'work.mg_cupola': 'concrete MG cupola', 'work.gun_fort': 'concrete gun fort',
  'log.trenchLevel': 'Engineers raised a trench section to level {level}', 'log.beltTaken': 'A weapon position in a trench line was taken and blown up by the enemy',
  'belt.title': 'Trench lines', 'belt.level': 'Level {level}', 'belt.name1': 'Field trench', 'belt.name2': 'Revetted trench (MG nests)', 'belt.name3': 'Casemate line (MG nests + gun casemates)', 'belt.name4': 'Fortress belt (concrete works + wire)',
  'belt.capital': 'Capital line', 'belt.works': 'MG {mg} · guns {gun}', 'belt.silent': ' ({n} silent)', 'belt.worksTip': 'Weapons built into the line; they fire by themselves', 'belt.building': '{n} section(s) in work',
  'belt.up': 'Upgrade', 'belt.upTip': 'Raise the whole line to level {level}: about {p} P / {m} M; engineers work section by section, each paid as it starts', 'belt.max': 'Top level', 'belt.ordered': 'Ordered',
  'minimap.obsRing': 'Capital observation ring',
};
