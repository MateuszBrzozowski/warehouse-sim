// Etap 10d – kompletacja w rękach gracza: podstrefy daje gracz, automat nie przerzuca,
// kolejka: trasy „na początek”, dobrania, reszta według cut-off.

import { describe, expect, it } from 'vitest';
import type { ChangeTracker } from '../engine';
import type { Route, Task, WorldState } from '../model/types';
import { GAME_START_TIME } from '../time';
import { setPickZone } from '../wms/pickZones';
import { createInitialWorld } from '../worldgen/world';
import { bumpRoutePick, comparePickTasks, noticeIdlePickers, orderPickTasks, updatePickZones } from './pickManual';

function setup(): WorldState {
  const world = createInitialWorld(7);
  world.manual = { picking: true };
  return world;
}

function route(world: WorldState, id: string, cutoff: number): Route {
  const r = { id, name: id, waveId: 'W', dockId: null, cutoff, stopOrder: [], orderIds: [], status: 'released', departedAt: null } as Route;
  world.routes[id] = r;
  world.orders[`O-${id}`] = { id: `O-${id}`, routeId: id } as unknown as WorldState['orders'][string];
  return r;
}

function pick(world: WorldState, id: string, routeId: string, extra: Partial<Task> = {}): Task {
  const r = world.routes[routeId];
  const t = {
    id,
    type: 'pick',
    priority: -Math.floor(r.cutoff / 60),
    orderId: `O-${routeId}`,
    aisle: 'A-06',
    picks: [],
    requires: { equipment: 'orderPicker' },
    assignedTo: null,
    createdAt: 0,
    status: 'open',
    ...extra,
  } as Task;
  world.tasks[id] = t;
  return t;
}

function tracker(): { ch: ChangeTracker; notices: string[] } {
  const notices: string[] = [];
  const ch = { notice: (t: string) => notices.push(t), location: () => {} } as unknown as ChangeTracker;
  return { ch, notices };
}

describe('kompletacja ręcznie', () => {
  it('kolejka: „na początek”, potem dobrania, potem cut-off', () => {
    const world = setup();
    route(world, 'TR-1', 10 * 3600);
    route(world, 'TR-2', 12 * 3600);
    const early = pick(world, 'T-1', 'TR-1');
    const late = pick(world, 'T-2', 'TR-2');
    const topUp = pick(world, 'T-3', 'TR-2', { topUp: true });
    const move = { ...early, id: 'T-9', type: 'move' } as Task;
    const order = (ts: Task[]) => orderPickTasks(world, ts).map((t) => t.id);
    expect(order([late, early, topUp, move])).toEqual(['T-9', 'T-3', 'T-1', 'T-2']);

    world.time = GAME_START_TIME + 100;
    expect(bumpRoutePick(world, 'TR-2')).toEqual({ ok: true });
    expect(order([early, late, topUp])).toEqual(['T-3', 'T-2', 'T-1']);
    // Bez flagi kolejność się nie zmienia (automat).
    world.manual = {};
    expect(order([late, early])).toEqual(['T-2', 'T-1']);
    // Trasa „na początek” wyprzedza wcześniejszy cut-off.
    expect(comparePickTasks(world, late, early)).toBeLessThan(0);
  });

  it('zaczęte palety przed nowymi: P&D wygrywa przy tej samej trasie, między P&D – dłużej czekająca', () => {
    const world = setup();
    route(world, 'TR-1', 10 * 3600);
    route(world, 'TR-2', 12 * 3600);
    const fresh = pick(world, 'T-1', 'TR-1', { createdAt: 0 });
    const pdB3 = pick(world, 'T-2', 'TR-1', { createdAt: 500, fromLocationId: 'PB-14-001-0-1' });
    const pdB2 = pick(world, 'T-3', 'TR-1', { createdAt: 300, fromLocationId: 'PB-08-001-0-1' });
    const laterRoute = pick(world, 'T-4', 'TR-2', { createdAt: 100, fromLocationId: 'PB-08-001-0-2' });
    const order = (ts: Task[]) => orderPickTasks(world, ts).map((t) => t.id);
    // Wcześniejszy cut-off nadal najważniejszy: P&D późniejszej trasy dopiero po nowej palecie TR-1.
    expect(order([laterRoute, fresh, pdB3, pdB2])).toEqual(['T-3', 'T-2', 'T-1', 'T-4']);
  });

  it('aleje daje gracz: najwyżej 3 KP na aleję, „Odwołaj” zdejmuje', () => {
    const world = setup();
    for (const id of ['KP-01', 'KP-02', 'KP-03']) expect(setPickZone(world, id, 'A1')).toEqual({ ok: true });
    expect(setPickZone(world, 'KP-04', 'A-03').ok).toBe(false);
    expect(setPickZone(world, 'KP-04', 'A-06')).toEqual({ ok: true });
    expect(setPickZone(world, 'KP-01', null)).toEqual({ ok: true });
    expect(world.equipment['KP-01'].pickAisles).toBeUndefined();
    expect(setPickZone(world, 'KP-04', 'A-03')).toEqual({ ok: true });
    expect(world.equipment['KP-04'].pickAisles).toEqual(['A-03', 'A-06']);
  });

  it('automat nie daje alej – także na starcie gry', () => {
    const world = setup();
    route(world, 'TR-1', 10 * 3600);
    pick(world, 'T-1', 'TR-1', { aisle: 'B-08' });
    world.time = GAME_START_TIME;
    updatePickZones(world, 10);
    expect(Object.values(world.equipment).some((e) => e.pickAisles)).toBe(false);

    world.time = GAME_START_TIME + 600;
    updatePickZones(world, 10);
    expect(Object.values(world.equipment).some((e) => e.pickAisles)).toBe(false);
  });

  it('brak pracy w alejach – jeden komunikat', () => {
    const world = setup();
    route(world, 'TR-1', 10 * 3600);
    world.time = GAME_START_TIME + 600;
    setPickZone(world, 'KP-01', 'A3');
    const { ch, notices } = tracker();
    noticeIdlePickers(world, ch, new Map());
    const told = new Map<string, string>();
    noticeIdlePickers(world, ch, told);
    noticeIdlePickers(world, ch, told);
    expect(notices.filter((n) => n.startsWith('KP-01')).length).toBe(2); // pierwszy przebieg z własną mapą + jeden z told
    // Praca w jego alei – komunikat znika.
    pick(world, 'T-1', 'TR-1', { aisle: 'A-12' });
    noticeIdlePickers(world, ch, told);
    expect(told.has('KP-01')).toBe(false);
  });
});
