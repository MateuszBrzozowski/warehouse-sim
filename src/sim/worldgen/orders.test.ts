import { describe, expect, it } from 'vitest';
import { Rng } from '../rng';
import { planPickPallets } from '../wms/picking';
import { dayVolume, WAVE_KINDS, WAVE_SPECS, waveOrdersAt } from './contract';
import { generateWaveOrders, ROUTE_MAX_PALLETS, waveCartons } from './orders';
import { cartonsPerPallet } from './skus';
import { createInitialWorld } from './world';

const DAY = 24 * 3600;

describe('zamówienia fali z kontraktu', () => {
  const plan = (seed: number, day = 2) => {
    const world = createInitialWorld(seed);
    const rng = new Rng(seed);
    const waves = WAVE_KINDS.map((k) => ({ kind: k, ...generateWaveOrders(rng, world, k, day) }));
    return { world, waves, routes: waves.flatMap((w) => w.routes), orders: waves.flatMap((w) => w.orders) };
  };

  it('fala ma trasy swojej fali z kontraktu, wyjazdy w oknie fali, puszczenie w chwili spływu zamówień', () => {
    const { world, waves } = plan(4);
    for (const w of waves) {
      const spec = WAVE_SPECS[w.kind];
      const contract = world.contract!.routes.filter((r) => r.wave === w.kind);
      expect(w.routes).toHaveLength(contract.length);
      expect(w.wave.kind).toBe(w.kind);
      expect(w.wave.departDay).toBe(2);
      expect(w.wave.releaseAt).toBe(waveOrdersAt(w.kind, 2));
      expect(w.wave.status).toBe('planned');
      for (const r of w.routes) {
        expect(r.cutoff).toBeGreaterThanOrEqual(DAY + spec.departFrom * 3600);
        expect(r.cutoff).toBeLessThanOrEqual(DAY + spec.departTo * 3600);
        expect(r.waveId).toBe(w.wave.id);
        const cr = contract.find((c) => c.key === r.contractKey)!;
        expect(r.cutoff).toBe(DAY + cr.departSecond);
        expect(cr.stores).toEqual(expect.arrayContaining(r.stopOrder));
      }
    }
  });

  it('spływ zamówień: poranna dzień wcześniej o 14, dzienna dzień wcześniej o 22, wieczorna tego dnia o 12', () => {
    expect(waveOrdersAt('morning', 2)).toBe(14 * 3600);
    expect(waveOrdersAt('day', 2)).toBe(22 * 3600);
    expect(waveOrdersAt('evening', 2)).toBe(DAY + 12 * 3600);
  });

  it('każda trasa mieści się w jednej naczepie, zamówienia tylko z SKU z lokacją kompletacyjną', () => {
    for (const seed of [3, 5]) {
      const { world, routes, orders } = plan(seed, 8); // poniedziałek – najwięcej towaru
      const slotted = new Set(Object.values(world.locations).flatMap((l) => (l.pickSku ? [l.pickSku.skuId] : [])));
      for (const r of routes) {
        expect(r.orderIds.length).toBeGreaterThanOrEqual(1);
        const pallets = r.orderIds.reduce((n, id) => n + planPickPallets(world, orders.find((o) => o.id === id)!.lines).length, 0);
        if (r.orderIds.length > 1) expect(pallets, r.id).toBeLessThanOrEqual(ROUTE_MAX_PALLETS);
      }
      for (const o of orders) {
        expect(o.lines.length).toBeGreaterThan(0);
        expect(new Set(o.lines.map((l) => l.skuId)).size).toBe(o.lines.length);
        for (const l of o.lines) {
          expect(slotted.has(l.skuId)).toBe(true);
          expect(l.cartons).toBeGreaterThanOrEqual(1);
          expect(l.cartons).toBeLessThanOrEqual(cartonsPerPallet(world.skus[l.skuId]));
        }
      }
    }
  });

  it('ilość fali: baza kontraktu × mnożnik dnia × udział fali (±25%)', () => {
    const { world, waves } = plan(7, 3);
    for (const w of waves) {
      const cartons = w.orders.reduce((s, o) => s + o.lines.reduce((t, l) => t + l.cartons, 0), 0);
      const expected = waveCartons(world, w.kind, 3);
      expect(cartons / expected).toBeGreaterThan(0.75);
      expect(cartons / expected).toBeLessThan(1.25);
    }
    expect(dayVolume(world, 3).factor).toBeGreaterThan(0.85);
  });

  it('ten sam seed daje ten sam plan, numery po kolei', () => {
    const a = plan(9);
    const b = plan(9);
    expect(a.orders).toEqual(b.orders);
    expect(a.routes[0].id).toBe('TR-0001');
    expect(a.world.nextRouteNo).toBe(a.routes.length + 1);
  });

  it('towar schodzi jak w katalogu: szybki nie za często, ogon nie znika; szybki także pełnymi paletami', () => {
    const { world, orders } = plan(5);
    const got = new Map<string, number>();
    let total = 0;
    let fullLines = 0;
    for (const o of orders)
      for (const l of o.lines) {
        got.set(l.skuId, (got.get(l.skuId) ?? 0) + l.cartons);
        total += l.cartons;
        if (l.cartons >= cartonsPerPallet(world.skus[l.skuId])) fullLines++;
      }
    const skus = Object.values(world.skus);
    const catalog = skus.reduce((s, k) => s + k.avgDailyCartons, 0);
    const ranked = [...skus].sort((a, b) => b.avgDailyCartons / cartonsPerPallet(b) - a.avgDailyCartons / cartonsPerPallet(a));
    const ratio = (group: typeof skus) =>
      group.reduce((s, k) => s + (got.get(k.id) ?? 0), 0) / group.reduce((s, k) => s + (k.avgDailyCartons / catalog) * total, 0);
    // Dawniej budżet sklepu dzielony tylko między wylosowane SKU: czołówka ×2–5, ogon ×0,15.
    expect(ratio(ranked.slice(0, 50))).toBeLessThan(1.4);
    expect(ratio(ranked.slice(1000))).toBeGreaterThan(0.7);
    expect(fullLines).toBeGreaterThan(0);
  });
});
