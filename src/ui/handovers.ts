// Stanowiska P&D według grupy alej, przy której alejach stoją – liczone raz na halę.
// Lokacje są stałe (zmienia się tylko ich zawartość), a przeglądanie wszystkich lokacji
// przy każdym odświeżeniu migawki zacinało grę (1.12).

import type { Id, Layout, Location } from '../sim/model/types';
import { aisleKey, groupOfAisle, PICK_SUBZONES } from '../sim/wms/pickZones';

const cache = new WeakMap<Layout, Map<string, Id[]>>();

/** Identyfikatory lokacji P&D w każdej grupie alej (dawnej podstrefie) – przy jej alejach poza pierwszą w strefie. */
export function handoverIds(layout: Layout, locations: Record<Id, Location>): Map<string, Id[]> {
  let map = cache.get(layout);
  if (!map) {
    map = new Map(PICK_SUBZONES.map((s) => [s.id, [] as Id[]]));
    for (const l of Object.values(locations)) {
      if (l.type !== 'handover') continue;
      const sub = groupOfAisle(aisleKey(l.zone.slice(1), l.aisle));
      if (sub) map.get(sub)!.push(l.id);
    }
    cache.set(layout, map);
  }
  return map;
}

const byAisleCache = new WeakMap<Layout, Map<string, Id[]>>();

/** Identyfikatory lokacji P&D przy każdej alei („A-07” → P&D alei A-07). */
export function handoverIdsByAisle(layout: Layout, locations: Record<Id, Location>): Map<string, Id[]> {
  let map = byAisleCache.get(layout);
  if (!map) {
    map = new Map();
    for (const l of Object.values(locations)) {
      if (l.type !== 'handover') continue;
      const key = aisleKey(l.zone.slice(1), l.aisle);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(l.id);
    }
    byAisleCache.set(layout, map);
  }
  return map;
}
