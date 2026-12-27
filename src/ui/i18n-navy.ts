/** The sea (sim/naval/*); merged into the main dictionaries in i18n.ts. */
export const NAVY_ZH: Record<string, string> = {
  'status.shipHold': '停泊待命', 'status.shipSailing': '航行中', 'status.shipPort': '在港', 'status.shipRefit': '在港修理补弹', 'status.shipHome': '返港',
  'status.shipLoading': '在港装货', 'status.shipHauling': '运往港口', 'status.shipUnloading': '靠港卸货', 'status.shipEscort': '护航', 'status.shipAttack': '追击敌舰',
  'status.shipBlockade': '封锁敌港', 'status.shipBombard': '炮击岸上目标', 'status.truckBoarding': '驶向码头装船',
  'log.shipLaunched': '{unit}下水', 'log.batteryOut': '岸炮被打哑',
  'ship.cargo': '货物', 'ship.trucks': '随船卡车', 'ship.to': '目的地', 'ship.player': '你的命令', 'ship.auto': '舰队司令部',
  'ship.stop': '停船', 'ship.home': '回港', 'ship.free': '交还舰队',
  'ship.hintWar': '右键海面：驶往 · 右键敌舰：追击 · 右键岸上：炮击该处', 'ship.hintSupply': '右键海面：驶往 · 右键己方港口：进港（有货就卸）',
  'port.title': '港口', 'port.battery': '岸炮', 'port.batteryOut': '已打哑，修理中', 'port.yard': '船台', 'port.saving': '攒钱中', 'port.idle': '空闲', 'port.build': '在此造船（一座港口一次一艘）',
  'port.lane': '海上补给线', 'port.lane.auto': '自动', 'port.lane.on': '保持', 'port.lane.off': '停航', 'port.laneTip': '自动：由统帅部决定；保持：一直往这里运；停航：不派补给船',
  'port.link.0': '畅通', 'port.link.1': '受威胁', 'port.link.2': '中断', 'port.link.none': '无', 'port.from': '{state}（自{place}）', 'port.cancel': '取消，退还未用的部分',
  'fleet.auto': '舰队：自动（{n} 艘）', 'fleet.manual': '舰队：手动（{n} 艘）', 'fleet.next': '下一艘船', 'fleet.tip': '自动时由舰队司令部造舰、护航、封锁和炮击；手动时军舰只听你的，补给船照常运输。点港口城镇可以造船',
  'rep.sea': '海上', 'rep.shipped': '海运补给', 'rep.seaTrucks': '海运卡车', 'rep.shipsLost': '损失舰船', 'rep.shipsSunk': '击沉', 'rep.sunkSp': '沉没的补给',
};
export const NAVY_EN: Record<string, string> = {
  'status.shipHold': 'lying to', 'status.shipSailing': 'under way', 'status.shipPort': 'in port', 'status.shipRefit': 'in port: repairs and shells', 'status.shipHome': 'returning to port',
  'status.shipLoading': 'loading in port', 'status.shipHauling': 'bound for port', 'status.shipUnloading': 'unloading at the quay', 'status.shipEscort': 'escorting', 'status.shipAttack': 'hunting an enemy ship',
  'status.shipBlockade': 'blockading an enemy port', 'status.shipBombard': 'shelling the shore', 'status.truckBoarding': 'driving to the quay to board',
  'log.shipLaunched': '{unit} launched', 'log.batteryOut': 'Coastal battery silenced',
  'ship.cargo': 'Cargo', 'ship.trucks': 'Trucks aboard', 'ship.to': 'Bound for', 'ship.player': 'Your order', 'ship.auto': 'Fleet command',
  'ship.stop': 'Stop', 'ship.home': 'To port', 'ship.free': 'Back to the fleet',
  'ship.hintWar': 'Right-click sea: go there · enemy ship: hunt it · on land: shell the place', 'ship.hintSupply': 'Right-click sea: go there · own port: put in (and unload)',
  'port.title': 'Port', 'port.battery': 'Coastal battery', 'port.batteryOut': 'silenced, under repair', 'port.yard': 'Slip', 'port.saving': 'saving up', 'port.idle': 'empty', 'port.build': 'Build here (one ship at a time in a port)',
  'port.lane': 'Sea lane', 'port.lane.auto': 'Auto', 'port.lane.on': 'Keep', 'port.lane.off': 'Stop', 'port.laneTip': 'Auto: the HQ decides; Keep: always ship here; Stop: no supply ships',
  'port.link.0': 'open', 'port.link.1': 'threatened', 'port.link.2': 'shut', 'port.link.none': 'none', 'port.from': '{state} (from {place})', 'port.cancel': 'Cancel; what is not used is paid back',
  'fleet.auto': 'Fleet: auto ({n})', 'fleet.manual': 'Fleet: manual ({n})', 'fleet.next': 'Next ship', 'fleet.tip': 'On auto the fleet command builds, escorts, blockades and shells by itself; on manual the warships obey only you, supply ships keep running. Click a port town to build ships',
  'rep.sea': 'At sea', 'rep.shipped': 'Supplies shipped', 'rep.seaTrucks': 'Trucks shipped', 'rep.shipsLost': 'Ships lost', 'rep.shipsSunk': 'Ships sunk', 'rep.sunkSp': 'Supplies sunk',
};
