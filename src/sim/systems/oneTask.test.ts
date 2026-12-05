// „Jedno zadanie” (5.12, gracz): wolny KP bierze jedną część palety w obcej alei i wraca do swoich.
// Gdy nic tam nie weźmie w ONE_TASK_WAIT_S – rezygnuje i mówi czemu.

import { describe, expect, it } from 'vitest';
import { Engine, type ChangeTracker } from '../engine';
import type { WorldState } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { fieldSpots } from '../wms/picking';
import { aislesOf, ONE_TASK_WAIT_S, pickersInAisle, setOneTask, setPickZone, stopAisle, subzoneOf } from '../wms/pickZones';
import { createInitialWorld } from '../worldgen/world';
import { createPickChain } from './tasks';
import { createVehicleSystem } from './vehicles';

const noop = { notice: () => {}, location: () => {}, pallet: () => {} } as unknown as ChangeTracker;

/** KP-01 ma aleję B-20 (bez pracy); jedna paleta do zrobienia w A1. Zwraca aleję tej palety. */
function setup() {
  const world: WorldState = createInitialWorld(7);
  world.contract = undefined;
  world.manual = { picking: true };
  world.orders['O-T'] = { id: 'O-T', routeId: 'TR-T', lines: [] } as unknown as WorldState['orders'][string];
  for (const e of Object.values(world.equipment)) if (e.type === 'orderPicker') delete e.pickAisles;
  expect(setPickZone(world, 'KP-01', 'B-20')).toEqual({ ok: true });
  const loc = Object.values(world.locations).find(
    (l) => l.type === 'pick' && subzoneOf(l.zone, l.aisle)?.id === 'A1' && l.palletIds.some((id) => (world.pallets[id]?.lines[0]?.cartons ?? 0) > 2),
  )!;
  const stop = { locationId: loc.id, skuId: world.pallets[loc.palletIds[0]].lines[0].skuId, cartons: 2 };
  const dock = world.layout.docks.find((d) => d.kind === 'outbound')!.id;
  const field = fieldSpots(world, dock).find((l) => !l.reservedByTaskId && l.palletIds.length === 0)!;
  expect(createPickChain(world, 'O-T', [stop], field.id, noop).ok).toBe(true);
  const engine = new Engine(world, [createVehicleSystem(buildLayoutGraph(world.layout))]);
  return { world, engine, aisle: stopAisle(world, stop)! };
}

describe('jedno zadanie', () => {
  it('KP bierze część palety w obcej alei, aleja znika, jego aleje zostają', () => {
    const { world, engine, aisle } = setup();
    const kp = world.equipment['KP-01'];
    expect(setOneTask(world, 'KP-01', aisle)).toEqual({ ok: true });
    expect(pickersInAisle(world, aisle)).toBe(1);
    for (let i = 0; i < 30 && !kp.taskId; i++) engine.step();
    expect(kp.taskId).toBeTruthy();
    expect(kp.oneTask).toBeNull();
    expect(aislesOf(kp)).toEqual(['B-20']);
    expect(engine.changes.takeNotices().filter((n) => n.includes('nie wziął'))).toEqual([]);
  });

  it('bez pracy w alei rezygnuje po chwili i mówi czemu', () => {
    const { world, engine } = setup();
    const kp = world.equipment['KP-01'];
    expect(setOneTask(world, 'KP-01', 'C-02')).toEqual({ ok: true });
    for (let i = 0; i < ONE_TASK_WAIT_S + 10 && kp.oneTask; i++) engine.step();
    expect(kp.oneTask).toBeNull();
    expect(kp.taskId).toBeFalsy();
    expect(engine.changes.takeNotices().some((n) => n.startsWith('KP-01 nie wziął zadania w C-02'))).toBe(true);
  });

  it('odmowy: zajęty, jego aleja, komplet KP', () => {
    const { world, aisle } = setup();
    expect(setOneTask(world, 'KP-01', 'B-20').ok).toBe(false);
    for (const id of ['KP-02', 'KP-03', 'KP-04']) expect(setPickZone(world, id, aisle)).toEqual({ ok: true });
    expect(setOneTask(world, 'KP-01', aisle).ok).toBe(false);
    world.equipment['KP-01'].taskId = 'T-x';
    expect(setOneTask(world, 'KP-01', 'C-02').ok).toBe(false);
  });
});
