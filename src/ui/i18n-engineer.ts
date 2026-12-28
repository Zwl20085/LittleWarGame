/** 6.0 stage C engineers: demolition, pontoons, the job list (ui/engineering.ts); merged into the main dictionaries in i18n.ts. */
export const ENGINEER_ZH: Record<string, string> = {
  'eng.pontoon': '架浮桥 [P]', 'eng.pontoonTip': '在河流的窄段架一座浮桥：车辆与步兵都能过，通行量和速度低于永久桥，造价低、架设快，但经不起炮击（P）',
  'eng.demolish': '炸桥 [N]', 'eng.demolishTip': '点选一座桥：工兵安放炸药，就绪后可随时起爆；桥身塌入河中，修复前须先清除残骸（N）',
  'eng.pickPontoon': '【架浮桥】点选河流窄段（宽度 ≤ {m} 米） · 造价 军需 {cost} · Shift 连续 · 右键 / Esc 取消',
  'eng.pickBridge': '【炸桥】点选一座桥安放炸药（军需 {cost}）· Shift+点击 = 就绪即起爆 · 右键 / Esc 取消',
  'eng.noBridgeHere': '这里没有桥', 'eng.pontoonOk': '浮桥位置可用（河宽 {w} 米）', 'eng.pontoonBad': '此处不能架浮桥：{why}',
  'eng.charges': '桥梁爆破', 'eng.noCharges': '没有安放炸药的桥', 'eng.chargeRow': '桥（{x}，{z}）', 'eng.chargeLaying': '安放中 {p}%', 'eng.chargeReady': '就绪', 'eng.chargeArmed': '就绪即爆',
  'eng.blow': '起爆', 'eng.blowTip': '起爆：桥身塌入河中，通行立即中断', 'eng.blowWhenReady': '就绪即爆', 'eng.chargeCancel': '撤除',
  'eng.jobs': '工兵任务', 'eng.noJobs': '当前没有工兵任务', 'eng.jobRow': '{kind} · {p}% · 工兵 {n}', 'eng.jobGo': '查看',
  'eng.job.repair': '修复桥梁', 'eng.job.pontoon': '架设浮桥', 'eng.job.demolition': '安放炸药', 'eng.job.rail': '铁路', 'eng.job.road': '公路',
  'eng.idle': '空闲工兵会自动承担最要紧的任务：修桥 > 浮桥 > 爆破 > 铁路 > 公路',
  'status.layingCharges': '安放炸药',
  'log.demolitionOrdered': '工兵开始在桥上安放炸药', 'log.bridgeBlown': '桥已炸毁：桥身塌入河中', 'log.chargesLost': '桥上的炸药被敌军拆除', 'log.pontoonLost': '浮桥被摧毁',
  'fail.NO_ENGINEER': '没有可用的工兵', 'fail.BRIDGE_NOT_HELD': '这座桥不在我方手中（需一岸为我方地域，或桥边有我军）', 'fail.CHARGES_SET': '这座桥已安放炸药', 'fail.NO_CHARGES': '这座桥没有我方的炸药',
  'fail.ENEMY_NEAR': '敌军太近', 'fail.NO_RIVER': '这里不是可架桥的河段', 'fail.RIVER_WIDE': '河面太宽：浮桥只能架在窄段', 'fail.CROSSING_NEAR': '附近已有渡口',
};

export const ENGINEER_EN: Record<string, string> = {
  'eng.pontoon': 'Pontoon [P]', 'eng.pontoonTip': 'Build a pontoon bridge at a narrow stretch of river: vehicles and foot may cross, with less capacity and speed than a permanent bridge; cheap and quick, but artillery destroys it (P)',
  'eng.demolish': 'Demolish bridge [N]', 'eng.demolishTip': 'Click a bridge: engineers lay charges; when they are ready you can blow it at any time. The span falls into the river and the wreck must be cleared before it is rebuilt (N)',
  'eng.pickPontoon': 'Pontoon: click a narrow stretch of river (up to {m} m wide) · costs {cost} parts · Shift keeps the tool · RMB / Esc cancels',
  'eng.pickBridge': 'Demolition: click a bridge to lay charges ({cost} parts) · Shift+click = blow as soon as ready · RMB / Esc cancels',
  'eng.noBridgeHere': 'No bridge there', 'eng.pontoonOk': 'Pontoon site is good (river {w} m wide)', 'eng.pontoonBad': 'No pontoon here: {why}',
  'eng.charges': 'Bridge demolition', 'eng.noCharges': 'No bridge has charges', 'eng.chargeRow': 'Bridge ({x}, {z})', 'eng.chargeLaying': 'laying {p}%', 'eng.chargeReady': 'ready', 'eng.chargeArmed': 'blows when ready',
  'eng.blow': 'Blow', 'eng.blowTip': 'Blow it: the span falls into the river and the crossing is cut at once', 'eng.blowWhenReady': 'Blow when ready', 'eng.chargeCancel': 'Remove',
  'eng.jobs': 'Engineer jobs', 'eng.noJobs': 'No engineer jobs at the moment', 'eng.jobRow': '{kind} · {p}% · engineers {n}', 'eng.jobGo': 'Show',
  'eng.job.repair': 'Bridge repair', 'eng.job.pontoon': 'Pontoon bridge', 'eng.job.demolition': 'Laying charges', 'eng.job.rail': 'Railway', 'eng.job.road': 'Road',
  'eng.idle': 'Idle engineers take the most urgent job on their own: bridge repair > pontoon > demolition > railway > road',
  'status.layingCharges': 'Laying demolition charges',
  'log.demolitionOrdered': 'Engineers are laying charges on a bridge', 'log.bridgeBlown': 'Bridge blown: the span fell into the river', 'log.chargesLost': 'The enemy removed the charges from a bridge', 'log.pontoonLost': 'A pontoon bridge was destroyed',
  'fail.NO_ENGINEER': 'No engineers for it', 'fail.BRIDGE_NOT_HELD': 'That bridge is not ours (one bank must be our ground, or our troops at it)', 'fail.CHARGES_SET': 'That bridge already has charges', 'fail.NO_CHARGES': 'We have no charges on that bridge',
  'fail.ENEMY_NEAR': 'The enemy is too close', 'fail.NO_RIVER': 'No river stretch to bridge there', 'fail.RIVER_WIDE': 'The river is too wide there: pontoons go on narrow stretches', 'fail.CROSSING_NEAR': 'There is already a crossing close by',
};
