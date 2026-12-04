// Kolejka uzupełnień (etap 10c): co reach trucki z rolą „uzupełniaj” mają wozić i w jakiej
// kolejności. WMS sortuje sam, na bieżąco:
//   1. pilne – towar czeka na dobranie (kompletator zastał pustą półkę), według cut-off trasy;
//   2. pełna paleta na pole – cała paleta z rezerwy prosto na pole trasy (bez kompletacji),
//      według cut-off trasy;
//   3. pod kompletację – zaplanowane kompletacje (puszczona fala) zabiorą towar z półki, według
//      cut-off najwcześniejszej takiej trasy;
//   4. na zapas – stan spadł do min, najbardziej pusta półka pierwsza.
// Ręczne zmiany gracza są ważniejsze: „na początek” (bumpedAt) idzie na samą górę.

import type { Id, Location, SimTime, Task, WorldState } from '../model/types';
import { pickFacesOf } from './putaway';

export type ReplenishKind = 'urgent' | 'field' | 'wave' | 'stock';

export interface ReplenishItem {
  taskId: Id;
  type: 'replenish' | 'fullPallet';
  kind: ReplenishKind;
  skuId: Id | null;
  palletId: Id | null;
  /** Skąd (rezerwa) i dokąd (półka albo pole trasy). */
  fromLocationId: Id | null;
  toLocationId: Id | null;
  /** Strefa palety w rezerwie. */
  zone: string | null;
  /**
   * Aleja pozycji – po niej wybiera wózek z alejami (4.12): uzupełnienie należy do alei półki
   * (tam brakuje towaru kompletatorom), pełna paleta – do alei rezerwy, z której jedzie.
   */
  aisle: string | null;
  /** Trasa, która czeka albo zabierze towar, i jej cut-off. */
  routeId: Id | null;
  cutoff: SimTime | null;
  /** Półka (wszystkie miejsca towaru): kartony teraz, po zaplanowanych kompletacjach i dobraniach, próg min. */
  shelf: number;
  projected: number;
  min: number;
  status: 'open' | 'inProgress';
  assignedTo: Id | null;
  preferredVehicleId: Id | null;
  held: boolean;
  bumped: boolean;
}

type QueueWorld = Pick<WorldState, 'tasks' | 'orders' | 'routes' | 'locations' | 'pallets'>;

const aisleOfLoc = (loc: Location | undefined): string | null => (loc && loc.aisle > 0 ? `${loc.zone}-${String(loc.aisle).padStart(2, '0')}` : null);

/** Aleja zadania z kolejki: uzupełnienie – aleja półki, pełna paleta – aleja rezerwy. */
export function replenishAisle(world: Pick<WorldState, 'locations' | 'pallets'>, t: Task): string | null {
  const fromId = t.fromLocationId ?? (t.palletId ? world.pallets[t.palletId]?.locationId : null);
  const from = fromId ? world.locations[fromId] : undefined;
  const to = t.toLocationId ? world.locations[t.toLocationId] : undefined;
  return t.type === 'replenish' ? (aisleOfLoc(to) ?? aisleOfLoc(from)) : aisleOfLoc(from);
}

const KIND_ORDER: Record<ReplenishKind, number> = { urgent: 0, field: 1, wave: 2, stock: 3 };

const cartonsOn = (world: QueueWorld, loc: Location) => {
  let n = 0;
  for (const id of loc.palletIds) for (const l of world.pallets[id]?.lines ?? []) n += l.cartons;
  return n;
};

/** Zadania uzupełnień i pełnych palet (czekające i w drodze), w kolejności obsługi. */
export function replenishQueue(world: QueueWorld): ReplenishItem[] {
  const tasks = Object.values(world.tasks).filter((t) => (t.type === 'replenish' || t.type === 'fullPallet') && (t.status === 'open' || t.status === 'inProgress'));
  if (tasks.length === 0) return [];

  const cutoffOf = (orderId: Id | undefined) => {
    const route = orderId ? world.routes[world.orders[orderId]?.routeId ?? ''] : undefined;
    return route ? { routeId: route.id, cutoff: route.cutoff } : null;
  };
  const earlier = (a: { routeId: Id; cutoff: SimTime } | undefined, b: { routeId: Id; cutoff: SimTime } | null) => (b && (!a || b.cutoff < a.cutoff) ? b : a);

  // Co zaplanowane kompletacje zabiorą z każdej półki i dla której trasy (najwcześniejszy cut-off).
  const claimed = new Map<Id, number>();
  const claimRoute = new Map<Id, { routeId: Id; cutoff: SimTime }>();
  for (const t of Object.values(world.tasks)) {
    if (t.type !== 'pick' || t.status === 'done' || t.status === 'cancelled') continue;
    const r = cutoffOf(t.orderId);
    for (const s of [...(t.picks ?? []), ...(t.legs ?? []).flatMap((l) => l.picks)]) {
      if (s.done) continue;
      claimed.set(s.locationId, (claimed.get(s.locationId) ?? 0) + s.cartons);
      const best = earlier(claimRoute.get(s.locationId), r);
      if (best) claimRoute.set(s.locationId, best);
    }
  }
  // Dobrania: towar, którego zabrakło na półce, i trasa, która na niego czeka.
  const short = new Map<Id, number>();
  const shortRoute = new Map<Id, { routeId: Id; cutoff: SimTime }>();
  for (const o of Object.values(world.orders)) {
    if (o.status !== 'picking') continue;
    for (const l of o.lines) {
      if (l.short <= 0) continue;
      short.set(l.skuId, (short.get(l.skuId) ?? 0) + l.short);
      const best = earlier(shortRoute.get(l.skuId), cutoffOf(o.id));
      if (best) shortRoute.set(l.skuId, best);
    }
  }

  const items: (ReplenishItem & { createdAt: SimTime; bumpedAt: SimTime })[] = tasks.map((t: Task) => {
    const pallet = t.palletId ? world.pallets[t.palletId] : undefined;
    const from = t.fromLocationId ? world.locations[t.fromLocationId] : pallet?.locationId ? world.locations[pallet.locationId] : undefined;
    const skuId = pallet?.skuId ?? null;
    const base = {
      taskId: t.id,
      skuId,
      palletId: t.palletId ?? null,
      fromLocationId: from?.id ?? null,
      toLocationId: t.toLocationId ?? null,
      zone: from?.zone ?? null,
      aisle: replenishAisle(world, t),
      status: t.status as 'open' | 'inProgress',
      assignedTo: t.assignedTo,
      preferredVehicleId: t.preferredVehicleId ?? null,
      held: !!t.held,
      bumped: t.bumpedAt != null,
      createdAt: t.createdAt,
      bumpedAt: t.bumpedAt ?? -1,
    };
    if (t.type === 'fullPallet') {
      const r = cutoffOf(t.orderId);
      return { ...base, type: 'fullPallet' as const, kind: 'field' as const, routeId: r?.routeId ?? null, cutoff: r?.cutoff ?? null, shelf: 0, projected: 0, min: 0 };
    }
    const faces = skuId ? pickFacesOf(world, skuId) : [];
    const shelf = faces.reduce((n, f) => n + cartonsOn(world, f), 0);
    const taken = faces.reduce((n, f) => n + (claimed.get(f.id) ?? 0), 0);
    const missing = skuId ? (short.get(skuId) ?? 0) : 0;
    const route = missing > 0 && skuId ? shortRoute.get(skuId) : faces.map((f) => claimRoute.get(f.id)).reduce<{ routeId: Id; cutoff: SimTime } | undefined>((a, b) => earlier(a, b ?? null), undefined);
    const kind: ReplenishKind = missing > 0 ? 'urgent' : taken > 0 ? 'wave' : 'stock';
    return {
      ...base,
      type: 'replenish' as const,
      kind,
      routeId: kind === 'stock' ? null : (route?.routeId ?? null),
      cutoff: kind === 'stock' ? null : (route?.cutoff ?? null),
      shelf,
      projected: shelf - taken - missing,
      min: faces[0]?.pickSku?.min ?? 0,
    };
  });

  items.sort((a, b) => {
    // W drodze na górze listy (to już jedzie), potem „na początek” od najświeższego, potem WMS.
    if (a.status !== b.status) return a.status === 'inProgress' ? -1 : 1;
    if (a.bumpedAt !== b.bumpedAt) return b.bumpedAt - a.bumpedAt;
    if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    const ca = a.cutoff ?? Infinity;
    const cb = b.cutoff ?? Infinity;
    if (ca !== cb) return ca - cb;
    if (a.kind === 'stock') {
      const ra = a.min > 0 ? a.projected / a.min : a.projected;
      const rb = b.min > 0 ? b.projected / b.min : b.projected;
      if (ra !== rb) return ra - rb;
    }
    return a.createdAt - b.createdAt || (a.taskId < b.taskId ? -1 : 1);
  });
  return items.map(({ createdAt: _c, bumpedAt: _b, ...rest }) => rest);
}
