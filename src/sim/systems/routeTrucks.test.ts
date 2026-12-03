// TIR-y tras: przyjazd wcześniej, na czas albo spóźniony; dok także przed falą; bez wolnego doku
// parking na placu (wczesny zostawia rezerwę dla punktualnych), a gdy pełny – parking zewnętrzny.

import { describe, expect, it } from 'vitest';
import type { Route, WorldState } from '../model/types';
import { Rng } from '../rng';
import { addRoute, pickableSku, setupOutbound } from '../testing/outboundFixtures';
import { runUntil } from '../testing/inboundFixtures';
import { createInitialWorld } from '../worldgen/world';
import { WAVE_KINDS } from '../worldgen/contract';
import { generateWaveOrders } from '../worldgen/orders';
import { assignRouteDock } from './outbound';
import { OUTBOUND_PARKING_RESERVE, OUTBOUND_TRUCK_BEFORE_CUTOFF_S, parkingShare, plannedTruckArrival } from './yard';

/** Zajmuje wszystkie doki WZ trasami w toku (cut-off daleko – ich TIR-y jeszcze nie jadą). */
function fillDocks(world: WorldState): Route[] {
  const docks = world.layout.docks.filter((d) => d.kind === 'outbound');
  return docks.map((d) => {
    const { route } = addRoute(world, world.time + 20 * 3600, []);
    route.status = 'released';
    route.dockId = d.id;
    return route;
  });
}

/** Zajmuje n stanowisk parkingu placu stojącymi TIR-ami innych tras. */
function fillParking(world: WorldState, n: number): void {
  for (let i = 0; i < n; i++) {
    const { route } = addRoute(world, world.time + 20 * 3600, []);
    const p = world.layout.yard.parking[i];
    route.truck = { stage: 'parked', motion: null, x: p.x, y: p.y, heading: p.heading, parkingSpot: i, stageUntil: null };
  }
}

describe('TIR-y tras na placu', () => {
  it('wczesny TIR dostaje wolny dok jeszcze przed falą i czeka pod rampą', () => {
    const { world, engine } = setupOutbound();
    const { route } = addRoute(world, world.time + 6 * 3600, []);
    route.truckEta = world.time; // 5 h przed awizacją
    runUntil(engine, () => route.truck?.stage === 'docked', 1800);
    expect(route.status).toBe('planned');
    expect(route.dockId).not.toBeNull();
    expect(route.truckArrivedAt).toBeLessThan(plannedTruckArrival(route));
  });

  it('wszystkie doki zajęte: punktualny na parking, po zwolnieniu doku jedzie pod rampę', () => {
    const { world, engine } = setupOutbound();
    const busy = fillDocks(world);
    const { route } = addRoute(world, world.time + OUTBOUND_TRUCK_BEFORE_CUTOFF_S + 60, []);
    runUntil(engine, () => route.truck?.stage === 'parked', 1800);
    expect(route.dockId).toBeNull();
    // Zwalniamy bramę przed polem trasy (automat czeka na swoją), a gdy trasa nie ma pola – dowolną.
    const own = busy.find((r) => r.dockId === route.fieldId) ?? busy[3];
    own.status = 'departed';
    runUntil(engine, () => route.truck?.stage === 'docked', 1800);
    expect(route.dockId).toBe(own.dockId);
  });

  it('automat: trasa z polem przed bramą WZ-n czeka na WZ-n, inna wolna brama jej nie wystarcza (3.12)', () => {
    const { world, engine } = setupOutbound();
    const busy = fillDocks(world);
    const { route } = addRoute(world, world.time + OUTBOUND_TRUCK_BEFORE_CUTOFF_S + 60, []);
    route.status = 'released';
    route.fieldId = 'WZ-05';
    busy[0].status = 'departed'; // WZ-01 wolna, ale to nie brama trasy
    runUntil(engine, () => route.truck?.stage === 'parked', 1800);
    for (let i = 0; i < 600; i++) engine.step();
    expect(route.dockId).toBeNull();
    busy.find((r) => r.dockId === 'WZ-05')!.status = 'departed';
    runUntil(engine, () => route.truck?.stage === 'docked', 1800);
    expect(route.dockId).toBe('WZ-05');
  });

  it('wczesny TIR nie zajmuje rezerwy dla punktualnych – czeka na zewnątrz i wraca na wezwanie', () => {
    const { world, engine } = setupOutbound();
    const busy = fillDocks(world);
    // TIR-y tras mają połowę parkingu (druga dla dostaw); zostaje w niej rezerwa dla punktualnych.
    fillParking(world, parkingShare(world) - OUTBOUND_PARKING_RESERVE);
    const { route: early } = addRoute(world, world.time + 5 * 3600, [{ skuId: pickableSku(world), cartons: 5 }]);
    early.truckEta = world.time;
    runUntil(engine, () => early.truck?.stage === 'external', 1800);
    // Punktualny w tej samej sytuacji staje na parkingu (z rezerwy).
    const { route: onTime } = addRoute(world, world.time + OUTBOUND_TRUCK_BEFORE_CUTOFF_S, [{ skuId: pickableSku(world), cartons: 5 }]);
    runUntil(engine, () => onTime.truck?.stage === 'parked', 1800);
    // Zwolniony dok: pierwszy najbliższy cut-off (punktualny), następny – wezwany z zewnątrz.
    busy[0].status = 'departed';
    busy[1].status = 'departed';
    runUntil(engine, () => early.truck?.stage === 'docked' && onTime.truck?.stage === 'docked', 3600);
    expect(onTime.dockId).toBe(busy[0].dockId);
    expect(early.dockId).toBe(busy[1].dockId);
  });

  it('spóźniony TIR: zapisana godzina przyjazdu po awizacji', () => {
    const { world, engine } = setupOutbound();
    const { route } = addRoute(world, world.time + OUTBOUND_TRUCK_BEFORE_CUTOFF_S, []);
    route.truckEta = world.time + 45 * 60;
    runUntil(engine, () => route.truckArrivedAt != null, 3600);
    expect(route.truckArrivedAt! - plannedTruckArrival(route)).toBeGreaterThanOrEqual(45 * 60);
  });

  it('gracz podstawia trasę pod wskazany wolny dok; zajęty dok – odmowa', () => {
    const { world } = setupOutbound();
    const { route } = addRoute(world, world.time + 4 * 3600, []);
    route.status = 'released';
    const docks = world.layout.docks.filter((d) => d.kind === 'outbound').map((d) => d.id);
    expect(assignRouteDock(world, route.id, docks[5])).toEqual({ ok: true });
    expect(route.dockId).toBe(docks[5]);
    const { route: other } = addRoute(world, world.time + 4 * 3600, []);
    expect(assignRouteDock(world, other.id, docks[5]).ok).toBe(false);
    expect(assignRouteDock(world, route.id, docks[6]).ok).toBe(false); // ma już dok
  });

  it('plan dnia: przyjazdy TIR-ów rozłożone – część wcześniej, część spóźniona, większość na czas', () => {
    const offsets: number[] = [];
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const world = createInitialWorld(seed);
      const rng = new Rng(seed);
      const routes = WAVE_KINDS.flatMap((k) => generateWaveOrders(rng, world, k, 2).routes);
      for (const r of routes) offsets.push((r.truckEta! - plannedTruckArrival(r)) / 60);
    }
    const early = offsets.filter((m) => m <= -60).length / offsets.length;
    const late = offsets.filter((m) => m >= 30).length / offsets.length;
    expect(early).toBeGreaterThan(0.1);
    expect(early).toBeLessThan(0.4);
    expect(late).toBeGreaterThan(0.02);
    expect(late).toBeLessThan(0.25);
    expect(offsets.every((m) => m >= -240 && m <= 90)).toBe(true);
  });
});
