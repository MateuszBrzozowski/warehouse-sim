import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import type { Location, WorldState } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { aisleAt, aisleLanes } from '../pathing/aisles';
import { addRoute } from '../testing/outboundFixtures';
import { createInitialWorld } from '../worldgen/world';
import { createPickTask } from './tasks';
import { createVehicleSystem } from './vehicles';

const cartonsAt = (world: WorldState, loc: Location) =>
  loc.palletIds.reduce((s, id) => s + world.pallets[id].lines.reduce((t, l) => t + l.cartons, 0), 0);

/** Lokacja kompletacyjna w alei B-xx z towarem. */
function pickIn(world: WorldState, aisle: number): Location {
  return Object.values(world.locations)
    .filter((l) => l.pickSku && l.zone === 'B' && l.aisle === aisle && cartonsAt(world, l) >= 5)
    .sort((a, b) => (a.id < b.id ? -1 : 1))[0];
}

/** KP-01 kompletuje w B-15, potem w B-17; zwraca aleje, przez które przejechał między nimi. */
function run(blockMiddle: boolean): string[] {
  const world = createInitialWorld(7);
  const keep = { 'KP-01': world.equipment['KP-01'] } as WorldState['equipment'];
  if (blockMiddle) {
    // Drugi wózek stoi w B-16 (jego stanowisko jest w alei – nigdzie nie jedzie).
    const other = Object.values(world.equipment).find((e) => e.id !== 'KP-01')!;
    const lane = aisleLanes(world.layout).find((a) => a.key === 'B-16')!;
    const x = (lane.x1 + lane.x2) / 2;
    Object.assign(other, { x, y: lane.y, home: { x, y: lane.y }, motion: null, taskId: null });
    keep[other.id] = other;
  }
  world.equipment = keep;
  const graph = buildLayoutGraph(world.layout);
  const engine = new Engine(world, [createVehicleSystem(graph)]);

  const a = pickIn(world, 15);
  const b = pickIn(world, 17);
  const { order } = addRoute(world, world.time + 6 * 3600, [
    { skuId: a.pickSku!.skuId, cartons: 1 },
    { skuId: b.pickSku!.skuId, cartons: 1 },
  ]);
  const spot = world.locations['WZ-02-001-0-1'];
  const res = createPickTask(world, order.id, [
    { locationId: a.id, skuId: a.pickSku!.skuId, cartons: 1 },
    { locationId: b.id, skuId: b.pickSku!.skuId, cartons: 1 },
  ], spot.id, engine.changes);
  expect(res.ok).toBe(true);

  const picker = world.equipment['KP-01'];
  const seen: string[] = [];
  let leftFirst = false;
  for (let s = 0; s < 3600 && picker.tasksDone === 0; s++) {
    engine.step();
    const task = Object.values(world.tasks)[0];
    const firstDone = !!task?.picks?.[0].done;
    const key = aisleAt(world.layout, picker.x, picker.y)?.key;
    if (firstDone && key !== 'B-15') leftFirst = true;
    if (leftFirst && key && !task?.picks?.[1].done && seen[seen.length - 1] !== key) seen.push(key);
  }
  expect(picker.tasksDone).toBe(1);
  return seen;
}

describe('skrót przez pustą aleję', () => {
  it('z B-15 do B-17 kompletujący przejeżdża pustą B-16 (zygzak)', () => {
    expect(run(false)).toEqual(['B-16', 'B-17']);
  });

  it('gdy w B-16 ktoś stoi, nie wjeżdża do niej – bierze następną pustą (B-18)', () => {
    expect(run(true)).toEqual(['B-18', 'B-17']);
  });
});
