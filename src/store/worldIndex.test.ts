import { describe, expect, it, vi } from 'vitest';
import { createInitialWorld } from '../sim/worldgen/world';
import { formatBayId } from '../sim/worldgen/address';
import { getWorldIndex } from './worldIndex';

// Indeks nie potrzebuje workera – sklep z grą tylko by go uruchomił.
vi.mock('./simStore', () => ({ useSimStore: () => null }));

/** Towar z kilkoma miejscami kompletacyjnymi w jednym gnieździe. */
function multiFace(world: ReturnType<typeof createInitialWorld>) {
  const bySku = new Map<string, string[]>();
  for (const l of Object.values(world.locations)) if (l.pickSku) bySku.set(l.pickSku.skuId, [...(bySku.get(l.pickSku.skuId) ?? []), l.id]);
  const ids = [...bySku.values()].find((list) => list.length >= 2)!;
  return ids.map((id) => world.locations[id]);
}

describe('puste miejsca kompletacyjne na planie', () => {
  it('jedno miejsce puste, towar obok – ostrzeżenie; wszystkie miejsca puste – alarm', () => {
    const world = createInitialWorld(7);
    const faces = multiFace(world);
    const bay = formatBayId(faces[0]);
    const empty = (id: string) => (world.pallets[id].lines = []);

    empty(faces[0].palletIds[0]);
    let index = getWorldIndex({ ...world });
    expect(index.lowPickBays).toContain(bay);
    expect(index.emptyPickBays).not.toContain(bay);

    for (const f of faces) for (const id of f.palletIds) empty(id);
    index = getWorldIndex({ ...world });
    expect(index.emptyPickBays).toContain(bay);
    expect(index.lowPickBays).not.toContain(bay);
  });
});
