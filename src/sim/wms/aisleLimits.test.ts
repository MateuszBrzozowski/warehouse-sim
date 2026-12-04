// Limity alej gracza (4.12): limit KP (przypisani), limit RT (uzupełnianie i pełne palety),
// wszystkich wózków naraz w alei: KP + RT.

import { describe, expect, it } from 'vitest';
import type { WorldState } from '../model/types';
import { createInitialWorld } from '../worldgen/world';
import { AISLE_PICKER_LIMIT, AISLE_RT_LIMIT, kpLimit, rtLimit, setAisleLimits, setPickZone, vehicleLimit } from './pickZones';

function setup(): WorldState {
  const world = createInitialWorld(7);
  world.manual = { picking: true };
  return world;
}

/** Wózki KP z człowiekiem (posadzony ktokolwiek – do testu wystarczy identyfikator). */
function staffedKps(world: WorldState, n: number): string[] {
  const kps = Object.values(world.equipment).filter((e) => e.type === 'orderPicker').slice(0, n);
  for (const e of kps) e.operatorId ??= `W-${e.id}`;
  for (const e of kps) world.workers[e.operatorId!] ??= { id: e.operatorId!, state: 'working', equipmentId: e.id } as unknown as WorldState['workers'][string];
  return kps.map((e) => e.id);
}

describe('limity alej', () => {
  it('domyślnie KP 3, RT 1, w alei naraz 4 wózki', () => {
    const world = setup();
    expect(kpLimit(world, 'A-07')).toBe(AISLE_PICKER_LIMIT);
    expect(rtLimit(world, 'A-07')).toBe(AISLE_RT_LIMIT);
    expect(vehicleLimit(world, 'A-07')).toBe(AISLE_PICKER_LIMIT + AISLE_RT_LIMIT);
  });

  it('hurtem ustawia limity, a powrót do domyślnych czyści wpis', () => {
    const world = setup();
    expect(setAisleLimits(world, ['A-06', 'A-07'], { kp: 1, rt: 2 })).toEqual({ ok: true, skipped: [] });
    expect(kpLimit(world, 'A-06')).toBe(1);
    expect(rtLimit(world, 'A-07')).toBe(2);
    expect(vehicleLimit(world, 'A-07')).toBe(3);
    setAisleLimits(world, ['A-06'], { kp: AISLE_PICKER_LIMIT, rt: AISLE_RT_LIMIT });
    expect(world.aisleLimits?.['A-06']).toBeUndefined();
  });

  it('limit KP blokuje przypisanie ponad limit', () => {
    const world = setup();
    const [a, b] = staffedKps(world, 2);
    setAisleLimits(world, ['A-07'], { kp: 1 });
    expect(setPickZone(world, a, 'A-07').ok).toBe(true);
    expect(setPickZone(world, b, 'A-07').ok).toBe(false);
  });

  it('limitu KP nie da się zejść poniżej liczby przypisanych – aleja pominięta', () => {
    const world = setup();
    const [a, b] = staffedKps(world, 2);
    setPickZone(world, a, 'A-07');
    setPickZone(world, b, 'A-07');
    expect(setAisleLimits(world, ['A-06', 'A-07'], { kp: 1 })).toEqual({ ok: true, skipped: ['A-07'] });
    expect(kpLimit(world, 'A-06')).toBe(1);
    expect(kpLimit(world, 'A-07')).toBe(AISLE_PICKER_LIMIT);
  });

  it('odrzuca limity spoza zakresu', () => {
    const world = setup();
    expect(setAisleLimits(world, ['A-07'], { kp: 9 }).ok).toBe(false);
    expect(setAisleLimits(world, ['A-07'], { rt: -1 }).ok).toBe(false);
  });
});
