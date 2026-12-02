// Jeden paleciak na TIR-a (2.12): drugi stałby przed dokiem i blokował drogę. Gracz najpierw
// odwołuje przydzielonego (ponowny klik w jego przycisk), potem może dać innego.

import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import type { Route } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { addAppointment, foodSku, runUntil } from '../testing/inboundFixtures';
import { createInitialWorld } from '../worldgen/world';
import { createInboundSystem, startUnload, stopUnload } from './inbound';
import { startLoad, stopLoad } from './outbound';
import { createVehicleSystem } from './vehicles';
import { createYardSystem, gateSend, setGateMode } from './yard';

function setup() {
  const world = createInitialWorld(7);
  world.inboundPlannedDay = 1;
  world.contract = undefined;
  world.dispatchMode = 'manual';
  world.manual = { palletTrucks: true, check: true, paperwork: true, putaway: true };
  setGateMode(world, 'manual');
  const engine = new Engine(world, [createYardSystem(), createInboundSystem(), createVehicleSystem(buildLayoutGraph(world.layout))]);
  return { world, engine };
}

describe('jeden paleciak na TIR-a', () => {
  it('rozładunek: drugi paleciak odmówiony, po odwołaniu pierwszego – można dać innego', () => {
    const { world, engine } = setup();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 6 }]);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    const dock = world.layout.docks.filter((d) => d.kind === 'inbound').sort((x, y) => x.number - y.number)[0].id;
    gateSend(world, a.id, { kind: 'dock', dockId: dock });
    runUntil(engine, () => a.truck?.stage === 'docked', 900);

    expect(startUnload(world, a.id, 'PT-01')).toEqual({ ok: true });
    const refused = startUnload(world, a.id, 'PT-02');
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.reason).toContain('PT-01');
    expect(world.equipment['PT-02'].assignedAppointmentId ?? null).toBeNull();

    expect(stopUnload(world, a.id, 'PT-01')).toEqual({ ok: true });
    expect(world.equipment['PT-01'].assignedAppointmentId ?? null).toBeNull();
    expect(startUnload(world, a.id, 'PT-02')).toEqual({ ok: true });
  });

  it('załadunek: tak samo – drugi odmówiony, odwołanie zwalnia TIR-a', () => {
    const { world } = setup();
    const dock = world.layout.docks.find((d) => d.kind === 'outbound')!.id;
    const route = {
      id: 'TR-T',
      name: 'Test',
      waveId: 'W',
      dockId: dock,
      cutoff: world.time + 3600,
      stopOrder: [],
      orderIds: [],
      status: 'released',
      truck: { stage: 'docked' },
    } as unknown as Route;
    world.routes[route.id] = route;

    expect(startLoad(world, route.id, 'PT-03')).toEqual({ ok: true });
    const refused = startLoad(world, route.id, 'PT-04');
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.reason).toContain('PT-03');

    expect(stopLoad(world, route.id, 'PT-03')).toEqual({ ok: true });
    expect(startLoad(world, route.id, 'PT-04')).toEqual({ ok: true });
  });
});
