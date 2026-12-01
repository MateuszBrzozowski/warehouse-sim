// Wspólne pomocnicze funkcje testów wysyłek i kompletacji (tylko dla testów).

import { Engine, type System } from '../engine';
import type { Id, Order, OrderLine, Route, SimTime, Wave, WorldState } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { createOutboundSystem } from '../systems/outbound';
import { createVehicleSystem } from '../systems/vehicles';
import { createYardSystem } from '../systems/yard';
import { createInitialWorld } from '../worldgen/world';

/** Świat bez automatycznych planów dostaw i wysyłek – trasy dodaje test. Plac (TIR-y tras), wysyłki, opcjonalnie wózki. */
export function setupOutbound(withVehicles = false, seed = 7) {
  const world = createInitialWorld(seed);
  world.inboundPlannedDay = 1;
  world.contract = undefined; // bez automatycznego planu wysyłek – trasy dodaje test
  const systems: System[] = [createYardSystem(), createOutboundSystem()];
  if (withVehicles) systems.push(createVehicleSystem(buildLayoutGraph(world.layout)));
  const engine = new Engine(world, systems);
  return { world, engine };
}

/** Fala z jedną trasą i jednym zamówieniem na podane linie. */
export function addRoute(
  world: WorldState,
  cutoff: SimTime,
  lines: { skuId: Id; cartons: number }[],
  releaseAt: SimTime = cutoff - 3 * 3600,
): { wave: Wave; route: Route; order: Order } {
  const wave: Wave = { id: `FA-${String(world.nextWaveNo++).padStart(4, '0')}`, routeIds: [], releaseAt, status: 'planned' };
  const route: Route = {
    id: `TR-${String(world.nextRouteNo++).padStart(4, '0')}`,
    name: 'Test',
    waveId: wave.id,
    dockId: null,
    cutoff,
    stopOrder: ['Sklep 100 Test'],
    orderIds: [],
    status: 'planned',
    departedAt: null,
  };
  const order: Order = {
    id: `ZS-${String(world.nextOrderNo++).padStart(5, '0')}`,
    storeId: 'Sklep 100 Test',
    routeId: route.id,
    lines: lines.map((l): OrderLine => ({ ...l, picked: 0, short: 0, missing: 0 })),
    status: 'new',
  };
  route.orderIds.push(order.id);
  wave.routeIds.push(route.id);
  world.waves[wave.id] = wave;
  world.routes[route.id] = route;
  world.orders[order.id] = order;
  return { wave, route, order };
}

/** SKU (nie chemia) z lokacją kompletacyjną: n-te według rotacji. */
export function pickableSku(world: WorldState, n = 0): Id {
  const slotted = new Set(Object.values(world.locations).flatMap((l) => (l.pickSku ? [l.pickSku.skuId] : [])));
  return Object.values(world.skus)
    .filter((s) => !s.hazardous && slotted.has(s.id))
    .sort((a, b) => b.avgDailyCartons - a.avgDailyCartons || (a.id < b.id ? -1 : 1))[n].id;
}
