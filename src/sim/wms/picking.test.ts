import { describe, expect, it } from 'vitest';
import type { Id, PickStop } from '../model/types';
import { createInitialWorld } from '../worldgen/world';
import { Rng } from '../rng';
import { WAVE_KINDS } from '../worldgen/contract';
import { generateWaveOrders } from '../worldgen/orders';
import { cartonLoad, chooseFieldSpot, fieldSpots, MAX_LOAD_HEIGHT_CM, MAX_LOAD_WEIGHT_KG, planPickPallets } from './picking';

describe('plan kompletacji', () => {
  const world = createInitialWorld(5);
  const rng = new Rng(5);
  const orders = WAVE_KINDS.flatMap((k) => generateWaveOrders(rng, world, k, 2).orders); // wtorek

  const sumBySku = (lines: { skuId: Id; cartons: number }[]) => {
    const m = new Map<Id, number>();
    for (const l of lines) m.set(l.skuId, (m.get(l.skuId) ?? 0) + l.cartons);
    return m;
  };

  it('każdy karton zamówienia jest w dokładnie jednej palecie, przystanki to lokacje kompletacyjne tych SKU', () => {
    for (const order of orders.slice(0, 20)) {
      const pallets = planPickPallets(world, order.lines);
      expect(sumBySku(pallets.flat())).toEqual(sumBySku(order.lines));
      for (const stop of pallets.flat()) {
        expect(world.locations[stop.locationId].pickSku?.skuId).toBe(stop.skuId);
        expect(stop.cartons).toBeGreaterThan(0);
      }
    }
  });

  it('paleta wysyłkowa nie przekracza wysokości ani wagi, chemia jedzie na osobnych paletach', () => {
    for (const order of orders.slice(0, 20)) {
      for (const stops of planPickPallets(world, order.lines)) {
        const load = cartonLoad(world, stops);
        expect(load.heightCm).toBeLessThanOrEqual(MAX_LOAD_HEIGHT_CM + 1e-9);
        expect(load.weightKg).toBeLessThanOrEqual(MAX_LOAD_WEIGHT_KG + 1e-9);
        expect(new Set(stops.map((s) => world.skus[s.skuId].hazardous)).size).toBe(1);
      }
    }
  });

  it('przystanki idą wężykiem: strefa po strefie, aleja po alei, w alei na zmianę w prawo i w lewo', () => {
    const order = orders.reduce((a, b) => (a.lines.length >= b.lines.length ? a : b));
    for (const stops of planPickPallets(world, order.lines)) {
      const locs = stops.map((s: PickStop) => world.locations[s.locationId]);
      for (let i = 1; i < locs.length; i++) {
        const [a, b] = [locs[i - 1], locs[i]];
        if (a.zone !== b.zone) continue;
        expect(b.aisle).toBeGreaterThanOrEqual(a.aisle);
        if (a.aisle === b.aisle) {
          const forward = a.aisle % 2 === 1;
          expect(forward ? b.x >= a.x - 1e-9 : b.x <= a.x + 1e-9).toBe(true);
        }
      }
    }
  });

  it('miejsce na polu: pierwsze wolne od alei głównej, z pominięciem zajętych i zarezerwowanych', () => {
    const spots = fieldSpots(world, 'WZ-04');
    expect(spots).toHaveLength(36);
    expect(chooseFieldSpot(world, 'WZ-04')).toBe(spots[0]);
    spots[0].reservedByTaskId = 'T-1';
    spots[1].palletIds = ['X'];
    expect(chooseFieldSpot(world, 'WZ-04')).toBe(spots[2]);
    spots[0].reservedByTaskId = null;
    spots[1].palletIds = [];
  });
});
