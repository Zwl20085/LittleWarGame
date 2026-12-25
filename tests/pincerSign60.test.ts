import { describe, expect, it } from 'vitest';
import { OpArrows, routesOf } from '../src/render/opArrows';
import type { OpOption } from '../src/sim/groups/forcePlan';
import type { Faction } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { pincerSign } from '../src/ui/labels';
import { t } from '../src/ui/i18n';

const option = { id: 100000, kind: 'envelop', entry: { x: 0, z: 0 }, axis: [{ x: 600, z: 0 }, { x: 900, z: 900 }], entry2: { x: 0, z: 1800 }, axis2: [{ x: 600, z: 1800 }, { x: 900, z: 900 }], enemy: 1, worth: 1 } as unknown as OpOption;
const side = (op: object | null): Faction => ({ id: 0, alive: true, color: '#3a6ea5', groups: { list: [] }, forcePlan: { given: {}, op } }) as unknown as Faction;

describe('the player is told of the HQ\'s pincer on the map', () => {
  it('its plate: massing, closing at the junction, closed over the pocket; none without a pincer', () => {
    expect(pincerSign(side(null))).toBeNull();
    expect(pincerSign(side({ option: { ...option, kind: 'single' }, phase: 'assault' }))).toBeNull();
    expect(pincerSign(side({ option, phase: 'assault' }))).toEqual({ label: t('op.pincer.ready'), at: { x: 900, z: 900 } });
    expect(pincerSign(side({ option, phase: 'assault', ringAt: 5 }))!.label).toBe(t('op.pincer.closing'));
    const s = pincerSign(side({ option, phase: 'sealed', ringAt: 5 }))!;
    expect(s.label).toBe(t('op.pincer.sealed'));
    expect(s.at).toEqual({ x: 300, z: 900 });
    for (const k of ['ready', 'closing', 'sealed']) expect(t(`op.pincer.${k}`)).not.toContain('op.pincer');
  });

  it('its ink: the two arms become one ring when the pocket is closed; a held arm is met by the other', () => {
    const shape = (op: object): string => {
      const a = new OpArrows(() => 0);
      a.sync({ factions: [side(op)], terrain: { def: { towns: [] } } } as unknown as World, 0, false, true);
      const p = a.mesh.geometry.getAttribute('position');
      const n = a.mesh.geometry.drawRange.count;
      let h = 0;
      for (let i = 0; i < p.count; i++) { h = (h * 31 + Math.round(p.getX(i)) * 7 + Math.round(p.getZ(i))) | 0; }
      expect(n).toBeGreaterThan(0);
      return `${n}:${h}`;
    };
    const arms = shape({ option, phase: 'assault' });
    expect(shape({ option, phase: 'sealed' })).not.toBe(arms);
    expect(shape({ option, phase: 'assault', meet: { arm: 0, at: { x: 500, z: 1500 } } })).not.toBe(arms);
  });

  it('a group of an arm points at its arm\'s break-in, not through the enemy to the junction; past the break-in the broad arrow tells the way', () => {
    const g = (id: number, x: number, z: number) => ({ id, members: [id], centre: { x, z }, task: { kind: 'attack', byPlayer: false, area: { a: { x: 900, z: 900 }, b: { x: 900, z: 900 }, depthM: 100 } } });
    const f = { ...side({ option, phase: 'assault' }), groups: { list: [g(1, -400, 900), g(2, -400, 900), g(3, 700, 700)] } } as unknown as Faction;
    (f as unknown as { forcePlan: { given: Record<number, string> } }).forcePlan.given = { 1: 'attack:100000:0', 2: 'attack:100000:1', 3: 'attack:100000:0' };
    const thin = routesOf(f).filter((r) => r.part === 'first').map((r) => r.opRoute.at(-1));
    expect(thin).toEqual([{ x: 0, z: 0 }, { x: 0, z: 1800 }]);
  });
});
