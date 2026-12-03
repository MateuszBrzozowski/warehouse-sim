// Kompletator z kilkoma podstrefami (2.12): paletę, która przechodzi przez jego podstrefy, wiezie
// dalej bez odstawiania na P&D. Z jedną podstrefą – jak dotąd: odstawia na P&D następnej.

import { describe, expect, it } from 'vitest';
import { Engine, type ChangeTracker } from '../engine';
import type { Location, WorldState } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { fieldSpots } from '../wms/picking';
import { setPickZone, subzoneOf, zonesOf } from '../wms/pickZones';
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
  for (const e of Object.values(world.equipment)) if (e.type === 'orderPicker') e.pickZone = null;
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

describe('kompletator z kilkoma podstrefami', () => {
  it('przełączanie podstref: klik dodaje, ponowny zabiera, limit 4 liczy każdą', () => {
    const { world } = setup(['A1', 'A2']);
    const kp = world.equipment['KP-01'];
    expect(zonesOf(kp)).toEqual(['A1', 'A2']);
    expect(setPickZone(world, 'KP-01', 'A1')).toEqual({ ok: true });
    expect(zonesOf(kp)).toEqual(['A2']);
    for (const id of ['KP-02', 'KP-03', 'KP-04']) expect(setPickZone(world, id, 'A2')).toEqual({ ok: true });
    expect(setPickZone(world, 'KP-05', 'A2').ok).toBe(false);
  });

  it('A1+A2: paleta A1→A2 jedzie od razu na pole, bez P&D', () => {
    const { world, engine, field } = setup(['A1', 'A2']);
    expect(run(world, engine, field)).toBe(false);
    expect(field.palletIds).toHaveLength(1);
    expect(world.pallets[field.palletIds[0]].lines.reduce((s, l) => s + l.cartons, 0)).toBe(4);
  });

  it('samo A1: paleta zostaje na P&D przed A2 (jak dotąd)', () => {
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
