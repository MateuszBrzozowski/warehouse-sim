import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import type { Id, Location, WorldState } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { aisleAt } from '../pathing/aisles';
import { sampleMotion } from '../movement/motion';
import { addRoute } from '../testing/outboundFixtures';
import { runUntil } from '../testing/inboundFixtures';
import { pickLocationOf } from '../wms/putaway';
import { createInitialWorld } from '../worldgen/world';
import { createMoveTask, createPickTask } from './tasks';
import { createVehicleSystem } from './vehicles';

/** Świat z jednym wózkiem kompletacyjnym KP-01. */
function setup(seed = 7) {
  const world = createInitialWorld(seed);
  world.equipment = { 'KP-01': world.equipment['KP-01'] };
  const graph = buildLayoutGraph(world.layout);
  const engine = new Engine(world, [createVehicleSystem(graph)]);
  return { world, engine, graph };
}

const cartonsAt = (world: WorldState, loc: Location) =>
  loc.palletIds.reduce((s, id) => s + world.pallets[id].lines.reduce((t, l) => t + l.cartons, 0), 0);

/** Dwa SKU (nie chemia) z lokacjami kompletacyjnymi w tej samej alei i jedno z innej alei. */
function skusInAisles(world: WorldState): { same: [Id, Id]; other: Id } {
  const picks = Object.values(world.locations)
    .filter((l) => l.pickSku && l.zone === 'B' && cartonsAt(world, l) >= 10)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const first = picks[0];
  const second = picks.find((l) => l.aisle === first.aisle && l.id !== first.id)!;
  const other = picks.find((l) => l.aisle !== first.aisle)!;
  return { same: [first.pickSku!.skuId, second.pickSku!.skuId], other: other.pickSku!.skuId };
}

describe('zadanie kompletacji', () => {
  it('wózek zbiera kartony z kilku lokacji i odstawia paletę wysyłkową na pole trasy', () => {
    const { world, engine } = setup();
    const { same, other } = skusInAisles(world);
    const { order } = addRoute(world, world.time + 6 * 3600, [
      { skuId: same[0], cartons: 3 },
      { skuId: same[1], cartons: 4 },
      { skuId: other, cartons: 5 },
    ]);
    const locs = [...same, other].map((id) => pickLocationOf(world, id)!);
    const before = locs.map((l) => cartonsAt(world, l));
    const spot = world.locations['WZ-02-001-0-1'];
    const result = createPickTask(world, order.id, [
      { locationId: locs[0].id, skuId: same[0], cartons: 3 },
      { locationId: locs[1].id, skuId: same[1], cartons: 4 },
      { locationId: locs[2].id, skuId: other, cartons: 5 },
    ], spot.id, engine.changes);
    expect(result.ok).toBe(true);
    expect(spot.reservedByTaskId).not.toBeNull();

    const picker = world.equipment['KP-01'];
    runUntil(engine, () => picker.tasksDone === 1, 3600);

    expect(locs.map((l) => cartonsAt(world, l))).toEqual([before[0] - 3, before[1] - 4, before[2] - 5]);
    expect(spot.palletIds).toHaveLength(1);
    expect(spot.reservedByTaskId).toBeNull();
    const pallet = world.pallets[spot.palletIds[0]];
    expect(pallet.status).toBe('outbound');
    expect(pallet.skuId).toBeNull();
    expect(pallet.lines.map((l) => [l.skuId, l.cartons])).toEqual([
      [same[0], 3],
      [same[1], 4],
      [other, 5],
    ]);
    expect(pallet.heightCm).toBeGreaterThan(15);
    expect(order.lines.map((l) => l.picked)).toEqual([3, 4, 5]);
    expect(order.lines.every((l) => l.short === 0)).toBe(true);
    expect(Object.keys(world.tasks)).toHaveLength(0);
  });

  it('dwa przystanki w tej samej alei to jeden wjazd', () => {
    const { world, engine } = setup();
    const { same } = skusInAisles(world);
    const { order } = addRoute(world, world.time + 6 * 3600, same.map((skuId) => ({ skuId, cartons: 2 })));
    const locs = same.map((id) => pickLocationOf(world, id)!);
    createPickTask(world, order.id, locs.map((l, i) => ({ locationId: l.id, skuId: same[i], cartons: 2 })), 'WZ-02-001-0-1', engine.changes);
    engine.step();
    const picker = world.equipment['KP-01'];
    const key = `B-${String(locs[0].aisle).padStart(2, '0')}`;
    const plan = picker.motion!;
    let entries = 0;
    let inside = false;
    for (let t = plan.phases[0].start; t <= plan.phases[plan.phases.length - 1].end; t += 0.5) {
      const s = sampleMotion(plan, t);
      const here = aisleAt(world.layout, s.x, s.y)?.key === key;
      if (here && !inside) entries++;
      inside = here;
    }
    expect(entries).toBe(1);
  });

  it('brak towaru: wózek bierze, co jest, a reszta czeka na dobranie', () => {
    const { world, engine } = setup();
    const { same } = skusInAisles(world);
    const loc = pickLocationOf(world, same[0])!;
    const stock = world.pallets[loc.palletIds[0]];
    stock.lines = [{ ...stock.lines[0], cartons: 2 }];
    const { order } = addRoute(world, world.time + 6 * 3600, [{ skuId: same[0], cartons: 5 }]);
    createPickTask(world, order.id, [{ locationId: loc.id, skuId: same[0], cartons: 5 }], 'WZ-02-001-0-1', engine.changes);
    runUntil(engine, () => world.equipment['KP-01'].tasksDone === 1, 3600);
    expect(cartonsAt(world, loc)).toBe(0);
    expect(order.lines[0]).toMatchObject({ picked: 2, short: 3 });
    // Pusty nośnik zostaje na lokacji do uzupełnienia.
    expect(loc.palletIds).toEqual([stock.id]);
  });

  it('odrzuca zajęte miejsce na polu i pustą listę przystanków', () => {
    const { world, engine } = setup();
    const { same } = skusInAisles(world);
    const { order } = addRoute(world, world.time + 6 * 3600, [{ skuId: same[0], cartons: 1 }]);
    const loc = pickLocationOf(world, same[0])!;
    expect(createPickTask(world, order.id, [], 'WZ-02-001-0-1', engine.changes).ok).toBe(false);
    world.locations['WZ-02-001-0-1'].palletIds = ['X'];
    expect(createPickTask(world, order.id, [{ locationId: loc.id, skuId: same[0], cartons: 1 }], 'WZ-02-001-0-1', engine.changes).ok).toBe(false);
  });
});

describe('przydział a kompletatorzy w alei', () => {
  it('dwa kompletatory w alei nie blokują reach trucka – limit alei liczy tylko reach trucki', () => {
    const world = createInitialWorld(7);
    world.equipment = { 'KP-01': world.equipment['KP-01'], 'KP-02': world.equipment['KP-02'], 'RT-01': world.equipment['RT-01'] };
    const engine = new Engine(world, [createVehicleSystem(buildLayoutGraph(world.layout))]);
    const picks = Object.values(world.locations)
      .filter((l) => l.pickSku && l.zone === 'B' && l.aisle === 7 && cartonsAt(world, l) >= 2)
      .slice(0, 2);
    for (const [i, loc] of picks.entries()) {
      const { order } = addRoute(world, world.time + 6 * 3600, [{ skuId: loc.pickSku!.skuId, cartons: 1 }]);
      createPickTask(world, order.id, [{ locationId: loc.id, skuId: loc.pickSku!.skuId, cartons: 1 }], `WZ-0${i + 1}-001-0-1`, engine.changes);
    }
    engine.step();
    const pallet = Object.values(world.pallets).find((p) => {
      const l = p.locationId ? world.locations[p.locationId] : undefined;
      return l && l.type === 'reserve' && l.zone === 'B' && l.aisle === 7;
    })!;
    const target = Object.values(world.locations).find(
      (l) => l.type === 'reserve' && l.zone === 'B' && l.aisle === 7 && l.palletIds.length === 0 && !l.reservedByTaskId && l.maxHeightCm >= pallet.heightCm,
    )!;
    const move = createMoveTask(world, pallet.id, target.id, engine.changes);
    engine.step();
    expect(move.ok && move.task.status).toBe('inProgress');
  });
});
