// Jeden paleciak na TIR-a (2.12): drugi stałby przed dokiem i blokował drogę. Gracz najpierw
// odwołuje przydzielonego (ponowny klik w jego przycisk), potem może dać innego.

import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import type { InboundAppointment, WorldState } from '../model/types';
import type { Route } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { addAppointment, foodSku, runUntil } from '../testing/inboundFixtures';
import { createInitialWorld } from '../worldgen/world';
import { createInboundSystem, startCheck, startUnload, stopUnload } from './inbound';
import { startLoad, stopLoad } from './outbound';
import { createVehicleSystem } from './vehicles';
import { createYardSystem, gateSend, setGateMode } from './yard';
import { createStaffSystem, tickStaff } from './staff';
import { hireInitialStaff } from '../worldgen/staff';
import { atHome } from '../traffic/traffic';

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

  /** TIR z 6 paletami pod dokiem, PT-01 rozładowuje. */
  function docked() {
    const { world, engine } = setup();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 6 }]);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    const dock = world.layout.docks.filter((d) => d.kind === 'inbound').sort((x, y) => x.number - y.number)[0].id;
    gateSend(world, a.id, { kind: 'dock', dockId: dock });
    runUntil(engine, () => a.truck?.stage === 'docked', 900);
    expect(startUnload(world, a.id, 'PT-01')).toEqual({ ok: true });
    return { world, engine, a };
  }
  const onTrailer = (world: WorldState, a: InboundAppointment) => a.palletIds.filter((id) => world.pallets[id]?.locationId === a.dockId).length;
  const checked = (world: WorldState, a: InboundAppointment) => a.palletIds.filter((id) => world.pallets[id]?.status !== 'inbound').length;
  const uncheckedInBuffer = (world: WorldState, a: InboundAppointment) =>
    a.palletIds.filter((id) => {
      const p = world.pallets[id];
      return p?.status === 'inbound' && world.locations[p.locationId ?? '']?.type === 'buffer';
    }).length;

  it('ten sam paleciak: klik w „Kontroluj” – po rozładunku, na bieżąco, bez kontroli', () => {
    const { world, a } = docked();
    const pt = world.equipment['PT-01'];
    expect(startCheck(world, a.id, 'PT-01')).toEqual({ ok: true });
    expect([pt.assignedAppointmentId, pt.checkingAppointmentId, pt.checkMode]).toEqual([a.id, a.id, 'after']);
    expect(startCheck(world, a.id, 'PT-01')).toEqual({ ok: true });
    expect(pt.checkMode).toBe('live');
    expect(startCheck(world, a.id, 'PT-01')).toEqual({ ok: true });
    expect([pt.assignedAppointmentId, pt.checkingAppointmentId ?? null]).toEqual([a.id, null]);
  });

  it('po rozładunku: żadna paleta nie jest sprawdzana, póki coś jest na naczepie; potem wszystkie', () => {
    const { world, engine, a } = docked();
    startCheck(world, a.id, 'PT-01');
    let early = 0;
    for (let i = 0; i < 4000 && checked(world, a) < 6; i++) {
      engine.step();
      if (onTrailer(world, a) > 0 && checked(world, a) > 0) early++;
    }
    expect(early).toBe(0);
    expect(checked(world, a)).toBe(6);
  });

  it('na bieżąco: w buforze czeka najwyżej jedna niesprawdzona paleta, a kończy się z kompletem', () => {
    const { world, engine, a } = docked();
    startCheck(world, a.id, 'PT-01');
    startCheck(world, a.id, 'PT-01');
    let most = 0;
    for (let i = 0; i < 4000 && checked(world, a) < 6; i++) {
      engine.step();
      most = Math.max(most, uncheckedInBuffer(world, a));
    }
    expect(most).toBeLessThanOrEqual(1);
    expect(checked(world, a)).toBe(6);
  });
});

describe('zmiana zmiany w trakcie rozładunku z kontrolą (3.12, zgłoszenie gracza)', () => {
  // Schodzący nie bierze nowej palety, a paleciak z kontrolą stał przy palecie zamiast wrócić na postój –
  // nikt go nie przejmował, TIR stał z resztą palet na naczepie, a w panelu dalej był stary człowiek.
  function atShiftEnd(mode: 'after' | 'live', onlyPt01: boolean) {
    const world = createInitialWorld(7);
    world.inboundPlannedDay = 1;
    world.contract = undefined;
    world.dispatchMode = 'manual';
    world.manual = { palletTrucks: true, check: true, paperwork: true, putaway: true };
    setGateMode(world, 'manual');
    // Sam PT-01 na hali: popołudniowa zmiana nie ma gdzie usiąść, więc zmiennik czeka i siada właśnie na nim.
    if (onlyPt01) world.equipment = { 'PT-01': world.equipment['PT-01'] };
    world.time = 14 * 3600 - 20 * 60;
    hireInitialStaff(world);
    tickStaff(world);
    for (const w of Object.values(world.workers)) if (w.state !== 'off') Object.assign(w, { breaksTaken: 2, state: 'onDuty', breakUntil: undefined });
    const engine = new Engine(world, [createStaffSystem(), createYardSystem(), createInboundSystem(), createVehicleSystem(buildLayoutGraph(world.layout))]);
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 30 }]);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    const dock = world.layout.docks.filter((d) => d.kind === 'inbound').sort((x, y) => x.number - y.number)[0].id;
    gateSend(world, a.id, { kind: 'dock', dockId: dock });
    runUntil(engine, () => a.truck?.stage === 'docked', 900);
    runUntil(engine, () => world.time >= 14 * 3600 - 180, 3600); // rozładunek zaczyna się tuż przed zmianą
    const pt = world.equipment['PT-01'];
    const first = pt.operatorId!;
    expect(first).toBeTruthy();
    expect(startUnload(world, a.id, 'PT-01')).toEqual({ ok: true });
    startCheck(world, a.id, 'PT-01');
    if (mode === 'live') startCheck(world, a.id, 'PT-01');
    expect(pt.checkMode).toBe(mode);
    runUntil(engine, () => world.time >= 14 * 3600 + 1, 3600);
    expect(world.locations[a.dockId!].palletIds.length).toBeGreaterThan(0); // zmiana przyszła w trakcie
    // Schodzący zjeżdża na postój i tam oddaje wózek.
    runUntil(engine, () => pt.operatorId !== first, 1800);
    expect(atHome(pt)).toBe(true);
    expect(world.workers[first].state).toBe('off');
    return { world, engine, a, pt };
  }

  for (const mode of ['after', 'live'] as const) {
    it(`kontrola „${mode === 'after' ? 'po rozładunku' : 'na bieżąco'}”: zmiennik przejmuje paleciak na postoju i kończy TIR-a`, () => {
      const { world, engine, a, pt } = atShiftEnd(mode, true);
      expect(world.workers[pt.operatorId!].shift).toBe('afternoon');
      expect([pt.assignedAppointmentId, pt.checkingAppointmentId, pt.checkMode]).toEqual([a.id, a.id, mode]);
      runUntil(engine, () => a.palletIds.every((id) => world.pallets[id]?.status !== 'inbound' && world.pallets[id]?.locationId !== a.dockId), 3 * 3600);
    });
  }

  it('bez zmiennika paleciak oddaje TIR-a w całości (rozładunek i kontrolę) – gracz daje inny', () => {
    const { a, pt } = atShiftEnd('after', false);
    expect(pt.operatorId).toBeNull();
    expect([pt.assignedAppointmentId ?? null, pt.checkingAppointmentId ?? null, pt.checkMode ?? null]).toEqual([null, null, null]);
    expect(a.status).toBe('unloading');
  });
});
