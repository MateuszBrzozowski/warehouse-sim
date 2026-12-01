import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import type { Location, Pallet, WorldState } from '../model/types';
import { stationaryPhase } from '../movement/motion';
import { buildLayoutGraph, LANE_OFFSET_M } from '../pathing/graph';
import { buildCells, locate } from '../traffic/cells';
import { createInitialWorld } from '../worldgen/world';
import { createMoveTask, moveTargetProblem } from './tasks';
import { createVehicleSystem } from './vehicles';

function pickMove(world: WorldState, fromAisle: string, toAisle: string): { pallet: Pallet; target: Location } {
  const inAisle = (l: Location, key: string) => `${l.zone}-${String(l.aisle).padStart(2, '0')}` === key;
  const pallet = Object.values(world.pallets).find((p) => {
    const loc = p.locationId ? world.locations[p.locationId] : undefined;
    return loc && loc.type === 'reserve' && inAisle(loc, fromAisle);
  })!;
  const target = Object.values(world.locations).find((l) => inAisle(l, toAisle) && moveTargetProblem(pallet, world.skus[pallet.skuId!], l) === null)!;
  return { pallet, target };
}

/**
 * RT-01 jedzie z zadaniem; na jego trasie, na prostym odcinku drogi dwukierunkowej,
 * stoi RT-02 (pracuje w miejscu przez 5 min). Zwraca świat po ustawieniu sceny.
 */
function scene(overtaking: boolean) {
  const world = createInitialWorld(7);
  world.equipment = { 'RT-01': world.equipment['RT-01'], 'RT-02': world.equipment['RT-02'] };
  world.overtaking = overtaking;
  const graph = buildLayoutGraph(world.layout);
  const net = buildCells(graph);
  const engine = new Engine(world, [createVehicleSystem(graph)]);
  const { pallet, target } = pickMove(world, 'B-07', 'B-12');
  expect(createMoveTask(world, pallet.id, target.id, engine.changes, { vehicleId: 'RT-01' }).ok).toBe(true);
  engine.step();
  const a = world.equipment['RT-01'];
  // Prosty kawałek trasy po torze z lewym pasem obok, ≥ 16 m.
  let spot: { x: number; y: number; heading: number } | null = null;
  for (const ph of a.motion!.phases) {
    if (ph.kind !== 'drive' || !ph.points || spot) continue;
    const pts = ph.points;
    for (let i = 0; i + 1 < pts.length && !spot; i++) {
      let j = i + 1;
      const dx0 = Math.sign(pts[j].x - pts[i].x);
      const dy0 = Math.sign(pts[j].y - pts[i].y);
      while (j + 1 < pts.length && Math.sign(pts[j + 1].x - pts[j].x) === dx0 && Math.sign(pts[j + 1].y - pts[j].y) === dy0) j++;
      const len = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
      if (len < 16 || (dx0 !== 0 && dy0 !== 0) || (dx0 === 0 && dy0 === 0)) continue;
      const x = pts[i].x + dx0 * 9;
      const y = pts[i].y + dy0 * 9;
      const own = locate(net, x, y, dx0, dy0);
      const left = locate(net, x + dy0 * 2 * LANE_OFFSET_M, y - dx0 * 2 * LANE_OFFSET_M, -dx0, -dy0);
      if (own && left && left.track.dx === -dx0 && left.track.dy === -dy0) spot = { x, y, heading: Math.atan2(dy0, dx0) };
    }
  }
  expect(spot).not.toBeNull();
  const b = world.equipment['RT-02'];
  b.x = spot!.x;
  b.y = spot!.y;
  b.heading = spot!.heading;
  b.motion = { phases: [stationaryPhase('scan', world.time, 300, spot!, b.forkCm, b.forkCm, false)] };
  b.motionIndex = 0;
  return { world, engine, a, b };
}

function run(overtaking: boolean) {
  const { world, engine, a, b } = scene(overtaking);
  let overtook = false;
  let closest = Infinity;
  let steps = 0;
  while (a.tasksDone === 0 && steps < 1500) {
    engine.step();
    steps++;
    if (a.motion?.phases.some((p) => p.overtakeCells)) overtook = true;
    closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y));
  }
  return { world, steps, overtook, closest, done: a.tasksDone };
}

describe('omijanie stojącego', () => {
  it('wózek omija stojącego lewym pasem i jedzie dalej, nie najeżdżając na niego', () => {
    const r = run(true);
    expect(r.overtook).toBe(true);
    expect(r.done).toBe(1);
    // Pasy są 1,6 m od siebie – bliżej środki wózków się nie zbliżają.
    expect(r.closest).toBeGreaterThan(2 * LANE_OFFSET_M - 0.05);
  });

  it('z wyłączonym przełącznikiem czeka za stojącym, aż ten skończy', () => {
    const on = run(true);
    const off = run(false);
    expect(off.overtook).toBe(false);
    // Stojący pracuje 5 min – bez omijania zadanie trwa o tyle dłużej.
    expect(off.steps).toBeGreaterThan(on.steps + 200);
  });
});
