/**
 * 3.0 strings for economic zones and defensive works (V30 §7, §8), zh + en. Looked up by
 * i18n.t after the main dictionaries.
 */
export const WORKS_ZH: Record<string, string> = {
  'status.buildingZone': '建设经济区', 'status.upgrading': '升级工事', 'status.layingMines': '布设雷场', 'status.repairing': '抢修国防圈',
  'log.zoneStarted': '统帅部：工兵开始建设一处经济区', 'log.zoneBuilt': '经济区建成（{level} 级）', 'log.zoneCaptured': '缴获一处敌方经济区',
  'log.zoneLost': '一处经济区落入敌手', 'log.zoneRuined': '一处经济区被摧毁', 'log.workUpgraded': '工兵完成工事升级：{kind}',
  'log.workBuilt': '工兵建成：{kind}', 'log.minefieldGone': '一处雷场已被扫除或耗尽',
  'fail.BAD_SITE': '此处不能建设（太靠近城镇 / 其他经济区 / 敌占区，或地形不合适）', 'fail.MAX_LEVEL': '已是最高等级', 'fail.BUSY': '工程进行中',
  'ezone.title': '经济区', 'ezone.level': '等级 {level}', 'ezone.building': '施工中 {pct}%（{level} 级）', 'ezone.ruined': '已成废墟',
  'ezone.output': '产出 +{p} P / +{m} M 每分钟', 'ezone.linked': '公路连通本方城镇（全额产出）', 'ezone.unlinked': '未连通公路（产出减半）',
  'ezone.hp': '完好度 {pct}%', 'ezone.upgrade': '升级到 {level} 级（{p} P / {m} M）', 'ezone.rebuild': '重建（{p} P / {m} M）', 'ezone.max': '已达最高等级',
  'ezone.enemy': '敌方经济区', 'ezone.build': '建设经济区', 'ezone.buildTip': '工兵在本方或中立地带建设经济区：点击地图选址（远离城镇，靠近公路）',
  'ezone.pick': '点击地图选择经济区位置（右键取消）', 'ezone.count': '经济区 {n} 处（合计 {lv} 级），产出 +{p} P / +{m} M',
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
  'status.buildingZone': 'Building an economic zone', 'status.upgrading': 'Upgrading works', 'status.layingMines': 'Laying a minefield', 'status.repairing': 'Repairing the perimeter',
  'log.zoneStarted': 'Supreme HQ: engineers begin an economic zone', 'log.zoneBuilt': 'Economic zone completed (level {level})', 'log.zoneCaptured': 'An enemy economic zone was captured',
  'log.zoneLost': 'An economic zone fell to the enemy', 'log.zoneRuined': 'An economic zone was destroyed', 'log.workUpgraded': 'Engineers completed a works upgrade: {kind}',
  'log.workBuilt': 'Engineers completed: {kind}', 'log.minefieldGone': 'A minefield was cleared or used up',
  'fail.BAD_SITE': 'Cannot build here (too close to a town / another zone / enemy ground, or bad terrain)', 'fail.MAX_LEVEL': 'Already at the top level', 'fail.BUSY': 'Work in progress',
  'ezone.title': 'Economic zone', 'ezone.level': 'Level {level}', 'ezone.building': 'Under construction {pct}% (level {level})', 'ezone.ruined': 'In ruins',
  'ezone.output': 'Output +{p} P / +{m} M per min', 'ezone.linked': 'Road link to an own town (full output)', 'ezone.unlinked': 'No road link (half output)',
  'ezone.hp': 'Condition {pct}%', 'ezone.upgrade': 'Raise to level {level} ({p} P / {m} M)', 'ezone.rebuild': 'Rebuild ({p} P / {m} M)', 'ezone.max': 'Top level reached',
  'ezone.enemy': 'Enemy economic zone', 'ezone.build': 'Build economic zone', 'ezone.buildTip': 'Engineers build an economic zone on own or neutral ground: click the map (away from towns, near a road)',
  'ezone.pick': 'Click the map to site the economic zone (right-click cancels)', 'ezone.count': '{n} economic zone(s) ({lv} levels), output +{p} P / +{m} M',
  'work.field_cover': 'foxholes', 'work.mg_bunker': 'MG bunker', 'work.sandbag': 'sandbags', 'work.pontoon': 'pontoon bridge', 'work.wire': 'barbed wire',
  'work.fortress': 'fortress', 'work.at_emplacement': 'AT emplacement', 'work.strongpoint': 'perimeter strongpoint', 'work.minefield': 'minefield', 'work.bunker': 'bunker', 'work.pillbox': 'pillbox', 'work.trench': 'fortified trench',
  'work.mg_nest': 'MG nest', 'work.gun_casemate': 'gun casemate', 'work.mg_cupola': 'concrete MG cupola', 'work.gun_fort': 'concrete gun fort',
  'log.trenchLevel': 'Engineers raised a trench section to level {level}', 'log.beltTaken': 'A weapon position in a trench line was taken and blown up by the enemy',
  'belt.title': 'Trench lines', 'belt.level': 'Level {level}', 'belt.name1': 'Field trench', 'belt.name2': 'Revetted trench (MG nests)', 'belt.name3': 'Casemate line (MG nests + gun casemates)', 'belt.name4': 'Fortress belt (concrete works + wire)',
  'belt.capital': 'Capital line', 'belt.works': 'MG {mg} · guns {gun}', 'belt.silent': ' ({n} silent)', 'belt.worksTip': 'Weapons built into the line; they fire by themselves', 'belt.building': '{n} section(s) in work',
  'belt.up': 'Upgrade', 'belt.upTip': 'Raise the whole line to level {level}: about {p} P / {m} M; engineers work section by section, each paid as it starts', 'belt.max': 'Top level', 'belt.ordered': 'Ordered',
  'minimap.obsRing': 'Capital observation ring',
};
