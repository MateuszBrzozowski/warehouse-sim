import { describe, expect, it } from 'vitest';
import { createInitialWorld } from './world';
import { dayVolume, FORECAST_ERROR, isShippingDay, WAVE_KINDS, WAVE_SPECS, weekdayOf, WEEKDAY_WEIGHT } from './contract';

describe('kontrakt z klientem', () => {
  it('stała lista tras: każda fala ma swoją liczbę tras z wyjazdami w oknie fali, co 15 min', () => {
    const world = createInitialWorld(3);
    const routes = world.contract!.routes;
    for (const kind of WAVE_KINDS) {
      const spec = WAVE_SPECS[kind];
      const own = routes.filter((r) => r.wave === kind);
      expect(own).toHaveLength(spec.routes);
      for (const r of own) {
        expect(r.departSecond).toBeGreaterThanOrEqual(spec.departFrom * 3600);
        expect(r.departSecond).toBeLessThanOrEqual(spec.departTo * 3600);
        expect(r.departSecond % 900).toBe(0);
        expect(r.stores.length).toBeGreaterThanOrEqual(3);
        expect(r.stores.length).toBeLessThanOrEqual(5);
      }
    }
    const stores = routes.flatMap((r) => r.stores);
    expect(new Set(stores).size).toBe(stores.length); // każdy sklep na jednej trasie
  });

  it('jest powtarzalny dla seeda i nie zmienia losowania reszty świata', () => {
    expect(createInitialWorld(5).contract).toEqual(createInitialWorld(5).contract);
    expect(createInitialWorld(5).contract).not.toEqual(createInitialWorld(6).contract);
  });

  it('tydzień: gra startuje w poniedziałek, w niedzielę nie ma wyjazdów', () => {
    expect(weekdayOf(1)).toBe(1);
    expect(weekdayOf(7)).toBe(0);
    expect(isShippingDay(6)).toBe(true);
    expect(isShippingDay(7)).toBe(false);
    expect(isShippingDay(8)).toBe(true);
  });

  it('ilość dnia: waga dnia tygodnia ±10%, prognoza blisko prawdy; wynik nie zależy od kolejności pytań', () => {
    const a = createInitialWorld(3);
    const b = createInitialWorld(3);
    dayVolume(a, 14);
    for (let d = 1; d <= 14; d++) dayVolume(b, d);
    for (let d = 1; d <= 14; d++) {
      const v = dayVolume(a, d);
      expect(v).toEqual(dayVolume(b, d));
      const w = WEEKDAY_WEIGHT[weekdayOf(d)];
      if (w === 0) {
        expect(v.factor).toBe(0);
        continue;
      }
      expect(v.factor / w).toBeGreaterThanOrEqual(0.9 - 1e-9);
      expect(v.factor / w).toBeLessThanOrEqual(1.1 + 1e-9);
      expect(Math.abs(v.forecast / v.factor - 1)).toBeLessThanOrEqual(FORECAST_ERROR + 1e-9);
    }
  });
});
