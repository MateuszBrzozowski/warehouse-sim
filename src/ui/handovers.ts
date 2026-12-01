// Stanowiska P&D według podstrefy, na której wejściu stoją – liczone raz na halę.
// Lokacje są stałe (zmienia się tylko ich zawartość), a przeglądanie wszystkich lokacji
// przy każdym odświeżeniu migawki zacinało grę (1.12).

import type { Id, Layout, Location } from '../sim/model/types';
import { PICK_SUBZONES } from '../sim/wms/pickZones';

const cache = new WeakMap<Layout, Map<string, Id[]>>();

/** Identyfikatory lokacji P&D przed każdą podstrefą (pusta lista: pierwsza podstrefa strefy i C). */
export function handoverIds(layout: Layout, locations: Record<Id, Location>): Map<string, Id[]> {
  let map = cache.get(layout);
  if (!map) {
    map = new Map(PICK_SUBZONES.map((s) => [s.id, [] as Id[]]));
    for (const l of Object.values(locations)) {
      if (l.type !== 'handover') continue;
      const sub = PICK_SUBZONES.find((s) => `P${s.zone}` === l.zone && s.from === l.aisle);
      if (sub) map.get(sub.id)!.push(l.id);
    }
    cache.set(layout, map);
  }
  return map;
}
