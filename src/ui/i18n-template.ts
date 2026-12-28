/** Strings of the tactical template (sim/template.ts); merged into the command dictionaries (i18n-command.ts). A configuration has a number and its parameters, no name. */
type Dict = Record<string, string>;

export const TEMPLATE_ZH: Dict = {
  'setup.templates': '战术配置', 'setup.templatesTip': '每一方按同一套战术参数指挥，配置只是参数不同。随机：由种子抽一组，各方尽量不同，数值略有浮动。',
  'setup.templateMine': '我方', 'setup.aiSlot': '{roman} 方',
  'setup.templateMineTip': '自动统帅、自动研究和自动投资按这组参数行事；选定一组时，开局的出兵配比也用它。',
  'tpl.random': '随机', 'tpl.set': '配置 {n}',
  'tpl.attack': '进攻所需优势 {n}', 'tpl.stay': '打进去后低于 {n} 才停手', 'tpl.reserve': '预备队 {n}%', 'tpl.press': '兵力达对手 {n} 倍就全线压上', 'tpl.pincer': '合围倾向 {n}%', 'tpl.raid': '袭扰 {n}%', 'tpl.invest': '投资 {n}%', 'tpl.retreat': '受损撤下 {n}%',
  'tpl.defend': '弱于敌军 {n}% 时防守', 'tpl.fortify': '弱于敌军 {n}% 时筑垒固守', 'tpl.sep': '；', 'tpl.mix': '出兵：{list}', 'tpl.comma': '、',
};

export const TEMPLATE_EN: Dict = {
  'setup.templates': 'Tactical setup', 'setup.templatesTip': 'Every side commands by the same set of tactical parameters; a setup only changes the numbers. Random: drawn from the seed, all different where possible, the numbers slightly off.',
  'setup.templateMine': 'You', 'setup.aiSlot': 'Side {roman}',
  'setup.templateMineTip': 'Auto HQ, auto research and auto investment go by these parameters; if you pick one, your production starts from its mix too.',
  'tpl.random': 'Random', 'tpl.set': 'Setup {n}',
  'tpl.attack': 'superiority wanted to attack {n}', 'tpl.stay': 'once in, breaks off below {n}', 'tpl.reserve': 'reserve {n}%', 'tpl.press': 'whole line forward from {n}x his army', 'tpl.pincer': 'envelopment {n}%', 'tpl.raid': 'raids {n}%', 'tpl.invest': 'investment {n}%', 'tpl.retreat': 'damaged units withdraw at {n}%',
  'tpl.defend': 'defends below {n}% of the enemy', 'tpl.fortify': 'digs in below {n}% of the enemy', 'tpl.sep': '; ', 'tpl.mix': 'production: {list}', 'tpl.comma': ', ',
};
