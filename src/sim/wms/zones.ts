// Reguły stref: gdzie wolno składować towar i w jakiej kolejności szukać miejsca.
// Wspólne dla zapasu startowego (worldgen/stock.ts) i rozlokowania przyjęć (wms/putaway.ts).

import type { Location, Sku } from '../model/types';

export const HAZARD_ZONE = 'C'; // chemia i aerozole
export const FAST_ZONE = 'A'; // szybkorotujące, przy wysyłkach
export const STANDARD_ZONE = 'B'; // reszta

/** Kolejność alei do przeszukania: aleja kompletacji, sąsiednie, potem druga strefa (bez chemii). */
export function searchOrder(sku: Sku, pick: Location, zoneAisles: Map<string, number[]>): string[] {
  const byDistance = (zone: string) =>
    (zoneAisles.get(zone) ?? [])
      .slice()
      .sort((a, b) => Math.abs(a - pick.aisle) - Math.abs(b - pick.aisle) || a - b)
      .map((a) => `${zone}-${a}`);
  if (sku.hazardous) return byDistance(HAZARD_ZONE);
  const other = pick.zone === FAST_ZONE ? STANDARD_ZONE : FAST_ZONE;
  return [...byDistance(pick.zone), ...byDistance(other)];
}

