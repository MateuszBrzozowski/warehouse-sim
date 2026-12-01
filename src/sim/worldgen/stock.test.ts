import { describe, expect, it } from 'vitest';
import type { Location, Pallet } from '../model/types';
import { Rng } from '../rng';
import { DEFAULT_WAREHOUSE } from './config';
import { cartonsPerPallet, DEFAULT_SKU_CONFIG, generateSkus } from './skus';
import { isValidSscc, makeSscc } from './sscc';
import { DEFAULT_STOCK_CONFIG, generateInitialStock, pickFacesFor } from './stock';
import { generateWarehouse } from './warehouse';
import { createInitialWorld } from './world';

describe('SSCC', () => {
  it('ma 18 cyfr i poprawną cyfrę kontrolną', () => {
    const sscc = makeSscc(1);
    expect(sscc).toMatch(/^\d{18}$/);
    expect(isValidSscc(sscc)).toBe(true);
    expect(isValidSscc(sscc.slice(0, 17) + ((Number(sscc[17]) + 1) % 10))).toBe(false);
  });

  it('zgadza się z przykładem GS1', () => {
    // 37612345000001009 + cyfra kontrolna 1 (przykład SSCC z materiałów GS1)
    expect(isValidSscc('376123450000010091')).toBe(true);
  });
});

describe('katalog SKU', () => {
  const skus = Object.values(generateSkus(new Rng(42)));

  it('ma ok. 3 000 SKU z unikalnymi nazwami i indeksami', () => {
    expect(skus.length).toBeGreaterThanOrEqual(2900);
    expect(skus.length).toBeLessThanOrEqual(3000);
    expect(new Set(skus.map((s) => s.name)).size).toBe(skus.length);
    expect(new Set(skus.map((s) => s.id)).size).toBe(skus.length);
  });

  it('każda pełna paleta mieści się w rezerwie wysokością i wagą', () => {
    for (const s of skus) {
      expect(s.palletHeightCm, s.name).toBeLessThanOrEqual(DEFAULT_SKU_CONFIG.maxPalletHeightCm);
      expect(25 + cartonsPerPallet(s) * s.cartonWeightKg, s.name).toBeLessThanOrEqual(1000);
    }
  });

  it('klasa A to mniejszość SKU, ale większość obrotu', () => {
    const a = skus.filter((s) => s.abcClass === 'A');
    const total = skus.reduce((sum, s) => sum + s.avgDailyCartons / cartonsPerPallet(s), 0);
    const aTotal = a.reduce((sum, s) => sum + s.avgDailyCartons / cartonsPerPallet(s), 0);
    expect(a.length / skus.length).toBeLessThan(0.45);
    expect(aTotal / total).toBeGreaterThan(0.75);
  });

  it('chemia i aerozole są oznaczone jako niebezpieczne', () => {
    for (const s of skus) {
      expect(s.hazardous).toBe(s.category === 'chemistry' || s.category === 'aerosols');
    }
  });
});

describe('stan początkowy', () => {
  const rng = new Rng(7);
  const skus = generateSkus(rng);
  const { locations } = generateWarehouse(DEFAULT_WAREHOUSE);
  const result = generateInitialStock(rng, skus, locations);
  const pallets = Object.values(result.pallets);
  const locs = Object.values(locations);

  it('każde SKU ma 1–3 sąsiednie miejsca kompletacyjne w jednym gnieździe; najszybsze więcej niż jedno', () => {
    expect(result.unslotted).toEqual([]);
    const bySku = new Map<string, typeof locs>();
    for (const l of locs) if (l.pickSku) bySku.set(l.pickSku.skuId, [...(bySku.get(l.pickSku.skuId) ?? []), l]);
    expect(bySku.size).toBe(Object.keys(skus).length);
    for (const [skuId, faces] of bySku) {
      expect(faces.length, skuId).toBe(pickFacesFor(skus[skuId]));
      expect(new Set(faces.map((f) => `${f.zone}-${f.aisle}-${f.column}`)).size, skuId).toBe(1);
      expect(faces.every((f) => f.level === 0)).toBe(true);
    }
    expect([...bySku.values()].some((f) => f.length === 3)).toBe(true);
    expect([...bySku.values()].filter((f) => f.length === 1).length).toBeGreaterThan(bySku.size * 0.9);
  });

  it('chemia leży tylko w strefie C, a w strefie C nie ma nic innego', () => {
    for (const p of pallets) {
      const loc = locations[p.locationId!];
      expect(loc.zone === 'C', p.id).toBe(skus[p.skuId!].hazardous);
    }
  });

  it('każda paleta mieści się w swojej lokacji i lokacja ma najwyżej jedną paletę', () => {
    for (const l of locs) expect(l.palletIds.length).toBeLessThanOrEqual(1);
    for (const p of pallets) {
      const loc = locations[p.locationId!];
      expect(loc.palletIds).toEqual([p.id]);
      expect(p.heightCm).toBeLessThanOrEqual(loc.maxHeightCm);
      expect(p.weightKg).toBeLessThanOrEqual(loc.maxWeightKg);
      expect(isValidSscc(p.id)).toBe(true);
    }
  });

  it('paleta na lokacji kompletacyjnej to towar przypisany do tej lokacji', () => {
    for (const l of locs.filter((x) => x.pickSku)) {
      const p = result.pallets[l.palletIds[0]];
      expect(p.skuId).toBe(l.pickSku!.skuId);
      expect(p.lines[0].cartons).toBeGreaterThanOrEqual(l.pickSku!.min);
      expect(p.lines[0].cartons).toBeLessThanOrEqual(l.pickSku!.max);
    }
  });

  it('rezerwa jest zapełniona w ok. 80%', () => {
    const reserve = locs.filter((l) => l.type === 'reserve');
    const used = reserve.filter((l) => l.palletIds.length > 0).length;
    const occupancy = used / reserve.length;
    expect(occupancy).toBeGreaterThan(0.7);
    expect(occupancy).toBeLessThanOrEqual(DEFAULT_STOCK_CONFIG.reserveOccupancy + 0.01);
  });

  it('żadna aleja nie jest zapchana – zostaje miejsce na przyjęcia', () => {
    const perAisle = new Map<string, { used: number; total: number }>();
    for (const l of locs.filter((x) => x.type === 'reserve')) {
      const key = `${l.zone}-${l.aisle}`;
      const a = perAisle.get(key) ?? { used: 0, total: 0 };
      a.total++;
      if (l.palletIds.length) a.used++;
      perAisle.set(key, a);
    }
    for (const [key, a] of perAisle) {
      expect(a.used / a.total, key).toBeLessThanOrEqual(DEFAULT_STOCK_CONFIG.maxAisleOccupancy);
    }
  });

  it('rezerwa SKU leży głównie w tej samej alei co jego kompletacja', () => {
    const pickOf = new Map<string, Location>();
    for (const l of locs) if (l.pickSku) pickOf.set(l.pickSku.skuId, l);
    const reservePallets = pallets.filter((p) => locations[p.locationId!].type === 'reserve');
    const sameAisle = reservePallets.filter((p: Pallet) => {
      const loc = locations[p.locationId!];
      const pick = pickOf.get(p.skuId!)!;
      return loc.zone === pick.zone && loc.aisle === pick.aisle;
    });
    expect(sameAisle.length / reservePallets.length).toBeGreaterThan(0.5);
  });

  it('daty ważności są w przyszłości', () => {
    for (const p of pallets) expect(p.lines[0].bestBefore > '2027-03-01').toBe(true);
  });
});

describe('createInitialWorld', () => {
  it('ten sam seed daje identyczny magazyn', () => {
    const a = createInitialWorld(123);
    const b = createInitialWorld(123);
    expect(a.rngState).toBe(b.rngState);
    expect(a.skus).toEqual(b.skus);
    expect(Object.keys(a.pallets)).toEqual(Object.keys(b.pallets));
    expect(a.locations['B-07-023-2-1']).toEqual(b.locations['B-07-023-2-1']);
  });

  it('inny seed daje inny asortyment', () => {
    const a = createInitialWorld(1);
    const b = createInitialWorld(2);
    expect(a.skus['100001'].name === b.skus['100001'].name && a.skus['100500'].name === b.skus['100500'].name).toBe(false);
  });
});
