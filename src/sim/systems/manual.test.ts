// Etap 10a – procesy w rękach gracza: doki, paleciaki („rozładuj”, „załaduj”), kontrola
// (operator wskazanego paleciaka), wspólne biuro PZ/WZ i kara za przestój.

import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import { createEconomySystem, todayBook } from '../economy/ledger';
import { RATES } from '../economy/rates';
import { buildLayoutGraph } from '../pathing/graph';
import { addAppointment, foodSku, runUntil } from '../testing/inboundFixtures';
import { addRoute, pickableSku } from '../testing/outboundFixtures';
import { createInitialWorld } from '../worldgen/world';
import { createInboundSystem, startCheck, startUnload } from './inbound';
import { createOutboundSystem, startLoad } from './outbound';
import { startPaperwork } from './paperwork';
import { createVehicleSystem } from './vehicles';
import { createYardSystem, gateSend, sendRouteTruck, setGateMode } from './yard';

/** Plac, przyjęcia, wysyłki i wózki; doki, paleciaki, kontrola i biuro – ręcznie. Plany dnia wyłączone. */
function setupManual() {
  const world = createInitialWorld(7);
  world.inboundPlannedDay = 1;
  world.contract = undefined;
  world.dispatchMode = 'manual';
  world.manual = { palletTrucks: true, check: true, paperwork: true };
  setGateMode(world, 'manual');
  const engine = new Engine(world, [
    createYardSystem(),
    createInboundSystem(),
    createOutboundSystem(),
    createVehicleSystem(buildLayoutGraph(world.layout)),
    createEconomySystem(),
  ]);
  return { world, engine };
}

const firstDock = (world: ReturnType<typeof setupManual>['world'], kind: 'inbound' | 'outbound') =>
  world.layout.docks.filter((d) => d.kind === kind).sort((a, b) => a.number - b.number)[0].id;

describe('przyjęcie ręcznie', () => {
  it('bez polecenia nikt nie rozładowuje; „rozładuj”, „kontroluj”, dokumenty PZ – TIR odjeżdża', () => {
    const { world, engine } = setupManual();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    expect(gateSend(world, a.id, { kind: 'dock', dockId: firstDock(world, 'inbound') })).toEqual({ ok: true });
    runUntil(engine, () => a.truck?.stage === 'docked', 900);

    // Automat nie daje paleciaka.
    for (let i = 0; i < 600; i++) engine.step();
    expect(a.status).toBe('atDock');
    expect(Object.values(world.equipment).some((e) => e.assignedAppointmentId === a.id)).toBe(false);

    expect(startUnload(world, a.id, 'PT-01')).toEqual({ ok: true });
    runUntil(engine, () => world.locations[a.dockId!].palletIds.length === 0, 1800);
    // Rozładowane, ale bez kontrolera palety stoją w buforze.
    for (let i = 0; i < 300; i++) engine.step();
    expect(a.palletIds.every((id) => world.pallets[id].status === 'inbound')).toBe(true);

    expect(startCheck(world, a.id, 'PT-01')).toEqual({ ok: true });
    runUntil(engine, () => a.status === 'checked', 900);
    expect(world.equipment['PT-01'].checkingAppointmentId ?? null).toBeNull();
    // Biuro ręcznie: TIR czeka na zlecenie dokumentów.
    for (let i = 0; i < 1200; i++) engine.step();
    expect(a.departAt).toBeNull();
    expect(a.status).toBe('checked');

    expect(startPaperwork(world, a.id, 'end')).toEqual({ ok: true });
    runUntil(engine, () => a.status === 'closed', 900);
    expect(a.truck?.stage).toBe('leaving');
  });

  it('kontrola może iść w trakcie rozładunku drugim paleciakiem', () => {
    const { world, engine } = setupManual();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 6 }]);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    gateSend(world, a.id, { kind: 'dock', dockId: firstDock(world, 'inbound') });
    runUntil(engine, () => a.truck?.stage === 'docked', 900);
    startUnload(world, a.id, 'PT-01');
    startCheck(world, a.id, 'PT-02');
    runUntil(engine, () => a.palletIds.some((id) => world.pallets[id].status === 'checked'), 900);
    expect(world.locations[a.dockId!].palletIds.length).toBeGreaterThan(0); // jeszcze rozładowują
  });
});

describe('kontrola kilkoma paleciakami', () => {
  /** Ile kroków trwa kontrola 6 palet już leżących w buforze, gdy kontroluje podana lista paleciaków. */
  function checkTime(checkers: string[]): number {
    const { world, engine } = setupManual();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 6 }]);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    gateSend(world, a.id, { kind: 'dock', dockId: firstDock(world, 'inbound') });
    runUntil(engine, () => a.truck?.stage === 'docked', 900);
    startUnload(world, a.id, 'PT-03');
    runUntil(engine, () => world.locations[a.dockId!].palletIds.length === 0 && !world.equipment['PT-03'].taskId, 1800);
    for (const id of checkers) startCheck(world, a.id, id);
    return runUntil(engine, () => a.status === 'checked', 1800);
  }

  it('dwóch kontrolujących sprawdza palety mniej więcej dwa razy szybciej', () => {
    const one = checkTime(['PT-01']);
    const two = checkTime(['PT-01', 'PT-02']);
    expect(two).toBeLessThan(one * 0.65);
  });
});

describe('wysyłka ręcznie', () => {
  it('TIR trasy z parkingu jedzie pod dok dopiero na polecenie; „załaduj”, potem dokumenty WZ', () => {
    const { world, engine } = setupManual();
    const { route } = addRoute(world, world.time + 3 * 3600, [{ skuId: pickableSku(world, 2), cartons: 6 }], world.time);
    route.truckEta = world.time;
    runUntil(engine, () => route.truck?.registeredAt != null, 600);
    expect(gateSend(world, route.id, { kind: 'parking' })).toEqual({ ok: true });
    runUntil(engine, () => route.truck?.stage === 'parked', 900);
    // WMS dał trasie pole (przed bramą WZ-01), ale TIR stoi na parkingu – bramę podstawia gracz.
    runUntil(engine, () => !!route.fieldId, 300);
    for (let i = 0; i < 600; i++) engine.step();
    expect(route.truck?.stage).toBe('parked');

    expect(route.dockId).toBeNull();
    expect(sendRouteTruck(world, route.id, route.fieldId!)).toEqual({ ok: true }); // brama przed polem
    expect(route.dockId).toBe(route.fieldId);
    runUntil(engine, () => route.truck?.stage === 'docked', 1200);
    // Palety na polu, ale bez polecenia nikt nie ładuje.
    runUntil(engine, () => Object.values(world.tasks).some((t) => t.type === 'load' && t.routeId === route.id), 3600);
    for (let i = 0; i < 300; i++) engine.step();
    expect(world.locations[route.dockId!].palletIds).toHaveLength(0);

    expect(startLoad(world, route.id, 'PT-01')).toEqual({ ok: true }); // PT-01 ma rolę „rozładunek” – polecenie ją omija
    runUntil(engine, () => !!route.loadDone, 1800);
    for (let i = 0; i < 600; i++) engine.step();
    expect(route.status).toBe('released');

    expect(startPaperwork(world, route.id, 'urgent')).toEqual({ ok: true });
    runUntil(engine, () => route.status === 'departed', 1800);
    expect(route.loadedPallets).toBe(1);
  });
});

describe('przestój TIR-a', () => {
  it('ponad 2 h od awizacji – kara za każdą rozpoczętą godzinę', () => {
    const { world, engine } = setupManual();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }]);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    // Gracz trzyma TIR-a przy szlabanie ok. 2,5 h.
    for (let i = 0; i < 2.5 * 3600; i++) engine.step();
    gateSend(world, a.id, { kind: 'dock', dockId: firstDock(world, 'inbound') });
    runUntil(engine, () => a.truck?.stage === 'docked', 900);
    startUnload(world, a.id, 'PT-01');
    startCheck(world, a.id, 'PT-02');
    runUntil(engine, () => a.status === 'checked', 1800);
    startPaperwork(world, a.id, 'urgent');
    runUntil(engine, () => a.status === 'closed', 900);
    const book = todayBook(world);
    expect(book.demurrageTrucks).toBe(1);
    expect(book.demurrageHours).toBe(1);
    expect(RATES.penalty.demurrageHour).toBeGreaterThan(0);
  });

  it('przyjazd przed awizacją nie liczy się do przestoju', () => {
    const { world, engine } = setupManual();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }], world.time + 3 * 3600);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    gateSend(world, a.id, { kind: 'dock', dockId: firstDock(world, 'inbound') });
    runUntil(engine, () => a.truck?.stage === 'docked', 900);
    startUnload(world, a.id, 'PT-01');
    startCheck(world, a.id, 'PT-02');
    runUntil(engine, () => a.status === 'checked', 1800);
    startPaperwork(world, a.id, 'end');
    runUntil(engine, () => a.status === 'closed', 900);
    expect(todayBook(world).demurrageTrucks).toBe(0);
  });
});
