import { describe, expect, it } from 'vitest';
import { Rng } from '../rng';
import { createInitialWorld } from './world';
import { DEFAULT_INBOUND_CONFIG, DEFAULT_INBOUND_WINDOWS, generateDayAppointments } from './appointments';

describe('plan dostaw na dobę', () => {
  const plan = (seed: number) => {
    const world = createInitialWorld(seed);
    return { world, list: generateDayAppointments(new Rng(seed), world, 0, 0) };
  };

  it('dostawcy zapisują się w okna przyjęć: domyślnie 7 i 8 po 3, 9–14 po 2, 14–18 po 1 TIR-ze na godzinę', () => {
    const { list } = plan(4);
    expect(list).toHaveLength(DEFAULT_INBOUND_CONFIG.perDay);
    const perHour = new Map<number, number>();
    for (const a of list) {
      const h = Math.floor(a.slotStart / 3600);
      perHour.set(h, (perHour.get(h) ?? 0) + 1);
      expect(a.status).toBe('planned');
    }
    for (const [h, n] of perHour) expect(n).toBeLessThanOrEqual(DEFAULT_INBOUND_WINDOWS[h]);
    expect(list.map((a) => a.slotStart)).toEqual([...list.map((a) => a.slotStart)].sort((x, y) => x - y));
  });

  it('mniej okien niż dostaw – reszta nie przyjedzie; okna gracza są przestrzegane', () => {
    const windows = Array.from({ length: 24 }, (_, h) => (h === 8 || h === 9 ? 3 : 0));
    const list = generateDayAppointments(new Rng(4), createInitialWorld(4), 0, 0, DEFAULT_INBOUND_CONFIG, windows);
    expect(list).toHaveLength(6);
    expect(new Set(list.map((a) => a.slotStart))).toEqual(new Set([8, 9].flatMap((h) => [0, 1200, 2400].map((m) => h * 3600 + m))));
  });

  it('w niedzielę dostawcy nie przyjeżdżają', () => {
    expect(generateDayAppointments(new Rng(4), createInitialWorld(4), 6 * 24 * 3600, 0)).toEqual([]);
  });

  it('dostawa to 1–6 SKU, 26–33 palety, chemia nie jedzie razem z resztą', () => {
    const { world, list } = plan(4);
    for (const a of list) {
      expect(a.expected.length).toBeGreaterThanOrEqual(1);
      expect(a.expected.length).toBeLessThanOrEqual(6);
      const total = a.expected.reduce((s, l) => s + l.pallets, 0);
      expect(total).toBeGreaterThanOrEqual(26);
      expect(total).toBeLessThanOrEqual(33);
      const hazard = new Set(a.expected.map((l) => world.skus[l.skuId].hazardous));
      expect(hazard.size).toBe(1);
    }
  });

  it('część TIR-ów się spóźnia, numery awizacji idą po kolei', () => {
    const { world, list } = plan(4);
    expect(list.some((a) => a.eta - a.slotStart > 3600)).toBe(true);
    expect(list.every((a) => a.eta - a.slotStart >= -4 * 3600)).toBe(true);
    expect(list[0].id).toBe('AW-0001');
    expect(world.nextAppointmentNo).toBe(list.length + 1);
  });

  it('część kierowców przyjeżdża 1–4 h przed oknem', () => {
    const many = [1, 2, 3, 4, 5, 6].flatMap((seed) => generateDayAppointments(new Rng(seed), createInitialWorld(4), 0, 0));
    const early = many.filter((a) => a.slotStart - a.eta >= 3600);
    expect(early.length / many.length).toBeGreaterThan(0.1);
    expect(early.length / many.length).toBeLessThan(0.45);
  });

  it('pomija okna, które już minęły, i jest powtarzalny', () => {
    const later = generateDayAppointments(new Rng(4), createInitialWorld(4), 0, 12 * 3600);
    expect(later.every((a) => a.slotStart >= 12 * 3600)).toBe(true);
    expect(plan(9).list).toEqual(plan(9).list);
  });
});

describe('otwarcie przyjęć', () => {
  it('nikt nie wjeżdża przed pierwszym oknem; wcześniejsi zjeżdżają po otwarciu po kolei', () => {
    for (const seed of [3, 4, 5, 11]) {
      const list = generateDayAppointments(new Rng(seed), createInitialWorld(seed), 0, 0);
      const openAt = DEFAULT_INBOUND_WINDOWS.findIndex((n) => n > 0) * 3600;
      expect(openAt).toBe(7 * 3600);
      for (const a of list) expect(a.eta).toBeGreaterThanOrEqual(openAt);
      const held = list.filter((a) => a.heldUntilOpen === openAt).map((a) => a.eta).sort((x, y) => x - y);
      held.forEach((eta, k) => expect(eta).toBe(openAt + k * 120));
    }
  });
});
