// Kompletator z kilkoma alejami: paletę, która przechodzi przez jego aleje, wiezie dalej bez
// odstawiania na P&D. Następna aleja cudza – odstawia na P&D tej alei (zasady alej, 4.12).

import { describe, expect, it } from 'vitest';
import { Engine, type ChangeTracker } from '../engine';
import type { Location, WorldState } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { fieldSpots } from '../wms/picking';
import { aislesOf, groupsOf, setPickZone, subzoneOf } from '../wms/pickZones';
import { createInitialWorld } from '../worldgen/world';
import { createPickChain } from './tasks';
import { createVehicleSystem } from './vehicles';

const noop = { notice: () => {}, location: () => {}, pallet: () => {} } as unknown as ChangeTracker;

/** Miejsce kompletacji z towarem w podstrefie. */
function pickFace(world: WorldState, sub: string): Location {
  return Object.values(world.locations).find(
    (l) => l.type === 'pick' && subzoneOf(l.zone, l.aisle)?.id === sub && l.palletIds.some((id) => (world.pallets[id]?.lines[0]?.cartons ?? 0) > 2),
  )!;
}

function setup(zones: string[]) {
  const world = createInitialWorld(7);
  world.contract = undefined;
  world.manual = { picking: true };
  world.orders['O-T'] = { id: 'O-T', routeId: 'TR-T', lines: [] } as unknown as WorldState['orders'][string];
  for (const e of Object.values(world.equipment)) if (e.type === 'orderPicker') delete e.pickAisles;
  for (const z of zones) expect(setPickZone(world, 'KP-01', z)).toEqual({ ok: true });
  const stops = ['A1', 'A2'].map((sub) => {
    const loc = pickFace(world, sub);
    return { locationId: loc.id, skuId: world.pallets[loc.palletIds[0]].lines[0].skuId, cartons: 2 };
  });
  const dock = world.layout.docks.find((d) => d.kind === 'outbound')!.id;
  const field = fieldSpots(world, dock).find((l) => !l.reservedByTaskId && l.palletIds.length === 0)!;
  const res = createPickChain(world, 'O-T', stops, field.id, noop);
  expect(res.ok).toBe(true);
  const engine = new Engine(world, [createVehicleSystem(buildLayoutGraph(world.layout))]);
  return { world, engine, field };
}

/** Kroki do chwili, gdy paleta stanie na polu albo minie limit; czy po drodze ktoś zarezerwował P&D. */
function run(world: WorldState, engine: Engine, field: Location, limit = 3600) {
  const handovers = Object.values(world.locations).filter((l) => l.type === 'handover');
  for (let i = 0; i < limit && field.palletIds.length === 0; i++) {
    engine.step();
    if (handovers.some((l) => l.reservedByTaskId || l.palletIds.length > 0)) return true;
  }
  return false;
}

describe('kompletator z kilkoma alejami', () => {
  it('przełączanie grup alej: klik dodaje, ponowny zabiera, limit 3 KP na aleję', () => {
    const { world } = setup(['A1', 'A2']);
    const kp = world.equipment['KP-01'];
    expect(groupsOf(kp)).toEqual(['A1', 'A2']);
    expect(aislesOf(kp)).toHaveLength(10);
    expect(setPickZone(world, 'KP-01', 'A1')).toEqual({ ok: true });
    expect(groupsOf(kp)).toEqual(['A2']);
    for (const id of ['KP-02', 'KP-03']) expect(setPickZone(world, id, 'A2')).toEqual({ ok: true });
    expect(setPickZone(world, 'KP-04', 'A2').ok).toBe(false);
  });

  it('A1+A2: paleta A1→A2 jedzie od razu na pole, bez P&D', () => {
    const { world, engine, field } = setup(['A1', 'A2']);
    expect(run(world, engine, field)).toBe(false);
    expect(field.palletIds).toHaveLength(1);
    expect(world.pallets[field.palletIds[0]].lines.reduce((s, l) => s + l.cartons, 0)).toBe(4);
  });

  it('samo A1: paleta zostaje na P&D alei w A2', () => {
    const { world, engine, field } = setup(['A1']);
    expect(run(world, engine, field, 1800)).toBe(true);
    expect(field.palletIds).toHaveLength(0);
  });

  it('A2 dołożone w trakcie palety: po części w A1 dokleja A2 zamiast odstawiać na P&D', () => {
    const { world, engine, field } = setup(['A1']);
    const kp = world.equipment['KP-01'];
    for (let i = 0; i < 60 && !kp.taskId; i++) engine.step();
    expect(kp.taskId).toBeTruthy();
    const handovers = Object.values(world.locations).filter((l) => l.type === 'handover');
    expect(handovers.some((l) => l.reservedByTaskId === kp.taskId)).toBe(true);
    expect(setPickZone(world, 'KP-01', 'A2')).toEqual({ ok: true });
    for (let i = 0; i < 3600 && field.palletIds.length === 0; i++) {
      engine.step();
      expect(handovers.some((l) => l.palletIds.length > 0)).toBe(false);
    }
    expect(field.palletIds).toHaveLength(1);
    expect(world.pallets[field.palletIds[0]].lines.reduce((s, l) => s + l.cartons, 0)).toBe(4);
    expect(handovers.some((l) => l.reservedByTaskId)).toBe(false);
  });
});
