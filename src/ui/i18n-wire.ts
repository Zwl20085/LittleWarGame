/** The wire on the right (ui/wirePanel.ts): who writes and from where; merged into the main dictionaries in i18n.ts. The telegrams themselves: ui/wire/texts.ts. */
export const WIRE_ZH: Record<string, string> = {
  'set.telegrams': '前线电报', 'telegrams.off': '关', 'telegrams.few': '少', 'telegrams.normal': '正常', 'telegrams.many': '多',
  'wire.goto': '点这一行定位到发报的部队', 'wire.army': '{city}军', 'wire.near': '{place}{dir}面',
  'wire.dir.0': '东', 'wire.dir.1': '东南', 'wire.dir.2': '南', 'wire.dir.3': '西南', 'wire.dir.4': '西', 'wire.dir.5': '西北', 'wire.dir.6': '北', 'wire.dir.7': '东北',
  'wire.u.infantry': '步兵班', 'wire.u.recon': '侦察班', 'wire.u.mg': '机枪组', 'wire.u.engineer': '工兵班', 'wire.u.motor_inf': '摩托化步兵班', 'wire.u.at_gun': '反坦克炮', 'wire.u.mortar': '迫击炮',
  'wire.u.light_tank': '轻型坦克', 'wire.u.medium_tank': '中型坦克', 'wire.u.heavy_tank': '重型坦克', 'wire.u.howitzer': '榴弹炮', 'wire.u.salvo_launcher': '火箭炮', 'wire.u.aa_gun': '高射炮', 'wire.u.supply_truck': '补给车', 'wire.u.commander': '指挥组', 'wire.u.rail_gun_light': '轻型列车炮', 'wire.u.rail_gun_heavy': '重型列车炮', 'wire.u.rail_gun_super': '超重型列车炮',
  // (the enemy is not known by his sections)
  'wire.e.infantry': '步兵', 'wire.e.recon': '侦察兵', 'wire.e.engineer': '工兵', 'wire.e.motor_inf': '摩托化步兵', 'wire.e.mg': '机枪', 'wire.e.commander': '指挥官',
};

export const WIRE_EN: Record<string, string> = {
  'set.telegrams': 'Telegrams from the front', 'telegrams.off': 'Off', 'telegrams.few': 'Few', 'telegrams.normal': 'Normal', 'telegrams.many': 'Many',
  'wire.goto': 'Click to go to the sender', 'wire.army': 'the {city} army', 'wire.near': 'a point {dir} of {place}',
  'wire.dir.0': 'east', 'wire.dir.1': 'south-east', 'wire.dir.2': 'south', 'wire.dir.3': 'south-west', 'wire.dir.4': 'west', 'wire.dir.5': 'north-west', 'wire.dir.6': 'north', 'wire.dir.7': 'north-east',
  'wire.u.infantry': 'rifle section', 'wire.u.recon': 'recon section', 'wire.u.mg': 'machine-gun team', 'wire.u.engineer': 'engineers', 'wire.u.motor_inf': 'motor rifles', 'wire.u.at_gun': 'anti-tank gun', 'wire.u.mortar': 'mortar',
  'wire.u.light_tank': 'light tank', 'wire.u.medium_tank': 'medium tank', 'wire.u.heavy_tank': 'heavy tank', 'wire.u.howitzer': 'howitzer', 'wire.u.salvo_launcher': 'rocket battery', 'wire.u.aa_gun': 'anti-aircraft gun', 'wire.u.supply_truck': 'supply truck', 'wire.u.commander': 'command group', 'wire.u.rail_gun_light': 'light railway gun', 'wire.u.rail_gun_heavy': 'heavy railway gun', 'wire.u.rail_gun_super': 'super-heavy railway gun',
  'wire.e.infantry': 'infantry', 'wire.e.recon': 'scouts', 'wire.e.motor_inf': 'motor infantry', 'wire.e.mg': 'machine gun', 'wire.e.commander': 'officers',
};
