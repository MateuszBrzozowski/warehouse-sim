// Alokacja: przy puszczeniu fali WMS rezerwuje dla każdej linii zamówienia kartony ze stanu
// magazynu (półki kompletacyjne i rezerwa). Czego nie ma, to od razu „brak w magazynie” –
// gracz widzi to w chwili puszczenia fali, a nie dopiero po odjeździe trasy. Zarezerwowanych
// kartonów nie weźmie inne zamówienie. Towar, który przyjdzie później (dostawa), WMS dokłada
// przy kolejnych przeglądach brakujących linii.
//
// Stan liczymy z palet: na półce i w rezerwie (także wiezione przy uzupełnieniu – dalej są na
// stanie). Palet w przyjęciu (bufor, kontrola, kwarantanna) jeszcze nie ma na stanie.
// Zarezerwowane = alokacja minus już zebrane (zebrane zeszły ze stanu) w zamówieniach, które
// jeszcze nie pojechały.

import type { Id, Order, OrderLine, WorldState } from '../model/types';

/** Kartony na stanie według SKU. */
function stockBySku(world: WorldState): Map<Id, number> {
  const out = new Map<Id, number>();
  for (const p of Object.values(world.pallets)) {
    if (!p.skuId || p.status !== 'stored') continue;
    let n = 0;
    for (const l of p.lines) n += l.cartons;
    out.set(p.skuId, (out.get(p.skuId) ?? 0) + n);
  }
  return out;
}

/** Kartony zarezerwowane, a jeszcze niezebrane, według SKU. */
function reservedBySku(world: WorldState): Map<Id, number> {
  const out = new Map<Id, number>();
  for (const o of Object.values(world.orders)) {
    if (o.status === 'shipped') continue;
    for (const l of o.lines) {
      const open = (l.allocated ?? 0) - l.picked;
      if (open > 0) out.set(l.skuId, (out.get(l.skuId) ?? 0) + open);
    }
  }
  return out;
}

/** Wolny stan (na stanie minus zarezerwowane) według SKU – do jednej rundy alokacji. */
export function freeStock(world: WorldState): Map<Id, number> {
  const free = stockBySku(world);
  for (const [sku, n] of reservedBySku(world)) free.set(sku, (free.get(sku) ?? 0) - n);
  return free;
}

/**
 * Rezerwuje dla linii tyle kartonów, ile się da (do zamówionej ilości). Zwraca, ile
 * kartonów doszło w tej rundzie. `free` jest pomniejszane.
 */
export function allocateLine(line: OrderLine, free: Map<Id, number>): number {
  const want = line.cartons - (line.allocated ?? 0);
  const take = Math.max(0, Math.min(want, free.get(line.skuId) ?? 0));
  line.allocated = (line.allocated ?? 0) + take;
  if (take > 0) free.set(line.skuId, (free.get(line.skuId) ?? 0) - take);
  return take;
}

/** Alokacja całego zamówienia (linie jeszcze nie alokowane albo z brakiem). */
export function allocateOrder(order: Order, free: Map<Id, number>): void {
  for (const l of order.lines) allocateLine(l, free);
}

/** Brak w magazynie na linii: zamówione, a niezarezerwowane (0, gdy jeszcze nie alokowano). */
export function noStockOf(line: OrderLine): number {
  return line.allocated === undefined ? 0 : line.cartons - line.allocated;
}
