import { describe, expect, it } from 'vitest';
import type { Pallet, Sku, WorldState } from '../model/types';
import { cartonsPerPallet, palletHeightFor, palletWeightFor } from '../worldgen/skus';
import { createInitialWorld } from '../worldgen/world';
import { choosePutawayLocation } from './putaway';

function newPallet(world: WorldState, sku: Sku): Pallet {
  const cartons = cartonsPerPallet(sku);
  const p: Pallet = {
    id: `NEW-${sku.id}`,
    skuId: sku.id,
    lines: [{ skuId: sku.id, cartons, batch: 'L1', bestBefore: '2028-01-01' }],
    heightCm: palletHeightFor(sku, cartons),
    weightKg: palletWeightFor(sku, cartons),
    status: 'checked',
    locationId: 'PZ-03-011-0-1',
    carriedBy: null,
  };
  world.pallets[p.id] = p;
  return p;
}

const pickOf = (world: WorldState, skuId: string) => Object.values(world.locations).find((l) => l.pickSku?.skuId === skuId)!;

describe('putaway według reguł', () => {
  const world = createInitialWorld(7);
  const skus = Object.values(world.skus);

  it('chemia i aerozole trafiają do strefy C', () => {
    const sku = skus.find((s) => s.hazardous)!;
    expect(choosePutawayLocation(world, newPallet(world, sku))?.zone).toBe('C');
  });

  it('klasa A trafia do rezerwy w strefie A, blisko swojej lokacji kompletacyjnej', () => {
    const sku = skus.find((s) => s.abcClass === 'A' && !s.hazardous)!;
    const loc = choosePutawayLocation(world, newPallet(world, sku))!;
    const pick = pickOf(world, sku.id);
    expect(loc.type).toBe('reserve');
    expect(loc.zone).toBe(pick.zone);
    expect(Math.abs(loc.aisle - pick.aisle)).toBeLessThanOrEqual(2);
  });

  it('paleta za wysoka na poziom 5 nie trafia na poziom 5', () => {
    const sku = skus.find((s) => !s.hazardous && s.palletHeightCm > 150)!;
    const loc = choosePutawayLocation(world, newPallet(world, sku))!;
    expect(loc.maxHeightCm).toBeGreaterThanOrEqual(sku.palletHeightCm);
  });

  it('gdy nie ma wolnego miejsca, zwraca null', () => {
    const full = createInitialWorld(7);
    for (const l of Object.values(full.locations)) if (l.type === 'reserve' && l.zone === 'C') l.blocked = true;
    const sku = Object.values(full.skus).find((s) => s.hazardous)!;
    expect(choosePutawayLocation(full, newPallet(full, sku))).toBeNull();
  });
});
