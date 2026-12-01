// Indeksy pomocnicze do świata wysłanego przez workera: gdzie leży dany SKU,
// jak zapełnione są gniazda, statystyki. Liczone raz na obiekt świata
// (WeakMap), bo świat jest niezmienny, dopóki worker nie przyśle nowego.

import type { Id, Location, Pallet, Sku } from '../sim/model/types';
import type { SimWorldData } from '../sim/protocol';
import { formatBayId } from '../sim/worldgen/address';
import { useSimStore } from './simStore';

export interface WorldStats {
  skus: number;
  pallets: number;
  reserveUsed: number;
  reserveTotal: number;
  pickUsed: number;
  pickTotal: number;
}

export interface WorldIndex {
  palletsBySku: Map<Id, Pallet[]>;
  pickBySku: Map<Id, Location>;
  bayIdsBySku: Map<Id, Id[]>;
  /** Ułamek zajętych miejsc w gnieździe, 0–1. */
  bayFill: Record<Id, number>;
  /** Gniazda z towarem, którego nie ma na żadnym jego miejscu kompletacyjnym (kompletatorzy nic nie zbiorą). */
  emptyPickBays: Id[];
  /**
   * Gniazda, w których jedno miejsce kompletacyjne jest puste, ale towar stoi na sąsiednim –
   * ostrzeżenie, nie alarm (WMS liczy miejsca towaru razem i uzupełni, gdy zejdzie do progu).
   */
  lowPickBays: Id[];
  skusBySpeed: Sku[];
  searchable: { sku: Sku; text: string }[];
  stats: WorldStats;
}

const cache = new WeakMap<SimWorldData, WorldIndex>();

export function getWorldIndex(world: SimWorldData): WorldIndex {
  const cached = cache.get(world);
  if (cached) return cached;

  const palletsBySku = new Map<Id, Pallet[]>();
  const bayIdsBySku = new Map<Id, Set<Id>>();
  for (const p of Object.values(world.pallets)) {
    if (!p.skuId || !p.locationId) continue;
    const list = palletsBySku.get(p.skuId) ?? [];
    list.push(p);
    palletsBySku.set(p.skuId, list);
    const loc = world.locations[p.locationId];
    if (loc) {
      const bays = bayIdsBySku.get(p.skuId) ?? new Set();
      bays.add(formatBayId(loc));
      bayIdsBySku.set(p.skuId, bays);
    }
  }
  for (const list of palletsBySku.values()) list.sort((a, b) => (a.locationId! < b.locationId! ? -1 : 1));

  const pickBySku = new Map<Id, Location>();
  const emptyPickBays: Id[] = [];
  const lowPickBays: Id[] = [];
  // Kartony towaru na wszystkich jego miejscach i gniazda z pustym miejscem.
  const pickCartonsBySku = new Map<Id, number>();
  const emptyFaces: { bayId: Id; skuId: Id }[] = [];
  const stats: WorldStats = {
    skus: Object.keys(world.skus).length,
    pallets: Object.keys(world.pallets).length,
    reserveUsed: 0,
    reserveTotal: 0,
    pickUsed: 0,
    pickTotal: 0,
  };
  for (const l of Object.values(world.locations)) {
    if (l.pickSku) {
      pickBySku.set(l.pickSku.skuId, l);
      const cartons = l.palletIds.reduce((s, id) => s + (world.pallets[id]?.lines.reduce((t, x) => t + x.cartons, 0) ?? 0), 0);
      pickCartonsBySku.set(l.pickSku.skuId, (pickCartonsBySku.get(l.pickSku.skuId) ?? 0) + cartons);
      if (cartons === 0) emptyFaces.push({ bayId: formatBayId(l), skuId: l.pickSku.skuId });
    }
    const used = l.palletIds.length > 0 ? 1 : 0;
    if (l.type === 'reserve') {
      stats.reserveTotal++;
      stats.reserveUsed += used;
    } else if (l.type === 'pick') {
      stats.pickTotal++;
      stats.pickUsed += used;
    }
  }

  for (const { bayId, skuId } of emptyFaces) {
    const list = (pickCartonsBySku.get(skuId) ?? 0) === 0 ? emptyPickBays : lowPickBays;
    if (!list.includes(bayId)) list.push(bayId);
  }
  // Gniazdo z pustym towarem jest czerwone, nawet gdy inny towar w nim tylko ostrzega.
  const lowOnly = lowPickBays.filter((id) => !emptyPickBays.includes(id));

  const bayFill: Record<Id, number> = {};
  for (const bay of Object.values(world.layout.bays)) {
    const used = bay.locationIds.filter((id) => world.locations[id]?.palletIds.length).length;
    bayFill[bay.id] = bay.locationIds.length ? used / bay.locationIds.length : 0;
  }

  const skus = Object.values(world.skus);
  const index: WorldIndex = {
    palletsBySku,
    pickBySku,
    bayIdsBySku: new Map([...bayIdsBySku].map(([k, v]) => [k, [...v]])),
    bayFill,
    emptyPickBays,
    lowPickBays: lowOnly,
    skusBySpeed: [...skus].sort((a, b) => b.avgDailyCartons - a.avgDailyCartons),
    searchable: skus.map((sku) => ({ sku, text: `${sku.id} ${sku.name}`.toLowerCase() })),
    stats,
  };
  cache.set(world, index);
  return index;
}

export function useWorldIndex(): WorldIndex | null {
  const world = useSimStore((s) => s.world);
  return world ? getWorldIndex(world) : null;
}

/** Wyszukiwanie po indeksie albo fragmentach nazwy („sok jabł 1 l”). */
export function searchSkus(index: WorldIndex, query: string, limit = 30): Sku[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return index.skusBySpeed.slice(0, limit);
  const out: Sku[] = [];
  for (const { sku, text } of index.searchable) {
    if (tokens.every((t) => text.includes(t))) {
      out.push(sku);
      if (out.length >= limit) break;
    }
  }
  return out;
}
