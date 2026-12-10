// Frozen-frame mode for captures: every render-side clock that runs while the game is paused, pinned in
// ONE place. Page side (serialised into the page, no closures): `await page.evaluate(freezeClocks, 0)`
// after the art gate and AFTER the camera is placed, then render >= 2 frames, then capture.
// A new real-time clock gets its pin added here, with its owner.
//
//  clock                       pin                                              owner
//  vegetation wind (uTime)     terrainView.vegetation.setWindTime(t)            vegetation (also forces a cell/caster rebuild from the exact view)
//  river sheet + reeds         terrainView.water.setWaterTime(t)                water (ripples, flow, foam, shoreline; reed sway)
//  building fire glow          buildingArt.setFireTime(t)                       buildings (flicker; burn-level fades hold while pinned)
//  soldier idle loops          units.setAnimTime(t)                             units (every looped clip at phase t, blends done; kept squads redrawn)
//
// Returns the list of pins applied (a missing method is reported, not an error: older builds).
export function freezeClocks(t) {
  const r = window.__game.renderer;
  const pins = [
    ['vegetation.setWindTime', r.terrainView?.vegetation, 'setWindTime'],
    ['water.setWaterTime', r.terrainView?.water, 'setWaterTime'],
    ['buildingArt.setFireTime', r.buildingArt, 'setFireTime'],
    ['units.setAnimTime', r.units, 'setAnimTime'],
  ];
  const applied = [];
  for (const [name, obj, fn] of pins) {
    if (obj && typeof obj[fn] === 'function') { obj[fn](t); applied.push(name); } else applied.push(`${name} (absent)`);
  }
  return applied;
}
