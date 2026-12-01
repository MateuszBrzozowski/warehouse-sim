// Wspólne pomocnicze funkcje testów przyjęć i placu (tylko dla testów).

import { Engine, type System } from '../engine';
import type { Id, InboundAppointment, WorldState } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { createInboundSystem } from '../systems/inbound';
import { createVehicleSystem } from '../systems/vehicles';
import { createYardSystem } from '../systems/yard';
import { createInitialWorld } from '../worldgen/world';

/** Świat bez automatycznego planu dostaw – awizacje dodaje test. Plac i przyjęcia, opcjonalnie wózki. */
export function setupInbound(withVehicles = false, seed = 7) {
  const world = createInitialWorld(seed);
  world.inboundPlannedDay = 1;
  const systems: System[] = [createYardSystem(), createInboundSystem()];
  if (withVehicles) systems.push(createVehicleSystem(buildLayoutGraph(world.layout)));
  const engine = new Engine(world, systems);
  return { world, engine };
}

export function addAppointment(
  world: WorldState,
  eta: number,
  expected: { skuId: Id; pallets: number }[],
  slotStart = eta,
): InboundAppointment {
  const id = `AW-${String(world.nextAppointmentNo++).padStart(4, '0')}`;
  const a: InboundAppointment = {
    id,
    carrier: 'Test',
    slotStart,
    eta,
    arrivedAt: null,
    dockId: null,
    expected,
    palletIds: [],
    checkingPalletId: null,
    checkDoneAt: null,
    departAt: null,
    dockedAt: null,
    unloadHeld: false,
    status: 'planned',
    truck: null,
  };
  world.appointments[id] = a;
  return a;
}

export const foodSku = (world: WorldState, n = 0) =>
  Object.values(world.skus)
    .filter((s) => !s.hazardous)
    .sort((a, b) => b.avgDailyCartons - a.avgDailyCartons)[n].id;

/** Kroki silnika, aż warunek będzie spełniony; zwraca liczbę kroków albo rzuca, gdy za długo. */
export function runUntil(engine: Engine, done: () => boolean, maxSteps = 3600): number {
  for (let i = 0; i < maxSteps; i++) {
    if (done()) return i;
    engine.step();
  }
  throw new Error('warunek nie został spełniony');
}
