// Etap 10c – uzupełnianie w rękach gracza: rola „uzupełniaj” (ze strefą), kolejka WMS
// i ręczne zmiany kolejki (na początek, wstrzymaj, zrób teraz).

import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import type { Location, Pallet, WorldState } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { runUntil } from '../testing/inboundFixtures';
import { replenishQueue } from '../wms/replenishQueue';
import { ONE_TASK_WAIT_S, setOneTask } from '../wms/pickZones';
import { createInitialWorld } from '../worldgen/world';
import { createReplenishmentSystem } from './replenishment';
import { bumpReplenish, holdReplenish, replenishAllows, replenishNow, setReplenishing } from './replenishManual';
import { createVehicleSystem } from './vehicles';

function setup() {
  const world = createInitialWorld(7);
  for (const l of Object.values(world.locations)) if (l.pickSku) l.pickSku.min = 1;
  world.manual = { replenish: true };
  const engine = new Engine(world, [createReplenishmentSystem(), createVehicleSystem(buildLayoutGraph(world.layout))]);
  return { world, engine };
}

/** Lokacje kompletacyjne danej strefy, których towar ma paletę w rezerwie tej samej strefy. */
function slots(world: WorldState, zone: string, n: number): Location[] {
  const out: Location[] = [];
  for (const loc of Object.values(world.locations).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (!loc.pickSku || loc.zone !== zone || loc.palletIds.length === 0) continue;
    const reserve = Object.values(world.pallets).some((p: Pallet) => p.skuId === loc.pickSku!.skuId && p.locationId && world.locations[p.locationId].type === 'reserve' && world.locations[p.locationId].zone === zone);
    if (reserve && !out.some((o) => o.pickSku!.skuId === loc.pickSku!.skuId)) out.push(loc);
    if (out.length === n) break;
  }
  return out;
}

/** Półka prawie pusta – WMS zleci uzupełnienie. */
function drain(world: WorldState, loc: Location): void {
  const p = world.pallets[loc.palletIds[0]];
  p.lines = [{ ...p.lines[0], cartons: 1 }];
}

const replTasks = (world: WorldState) => Object.values(world.tasks).filter((t) => t.type === 'replenish');

describe('uzupełnianie ręcznie', () => {
  it('bez roli nikt nie wozi; „uzupełniaj” – wózek bierze pozycje z kolejki', () => {
    const { world, engine } = setup();
    const [loc] = slots(world, 'B', 1);
    drain(world, loc);
    for (let i = 0; i < 120; i++) engine.step();
    expect(replTasks(world)).toHaveLength(1);
    expect(replTasks(world)[0].status).toBe('open');

    expect(setReplenishing(world, 'RT-01', [], ['replenish', 'fullPallet'])).toEqual({ ok: true }); // bez alej – cała hala
    runUntil(engine, () => replTasks(world).length === 0, 1800);
    expect(world.equipment['RT-01'].replenishing).toBe(true);
  });

  it('aleje: wózek bierze uzupełnienia tylko z alej swoich półek i tylko przypisany rodzaj pracy', () => {
    const { world } = setup();
    const rt = world.equipment['RT-01'];
    const [b] = slots(world, 'B', 1);
    const reserve = Object.values(world.pallets).find((p) => p.skuId === b.pickSku!.skuId && world.locations[p.locationId!].type === 'reserve')!;
    const task = { id: 'T-X', type: 'replenish', priority: 3, palletId: reserve.id, fromLocationId: reserve.locationId!, toLocationId: b.id, requires: {}, assignedTo: null, createdAt: 0, status: 'open' } as const;
    const bAisle = `B-${String(b.aisle).padStart(2, '0')}`;
    setReplenishing(world, rt.id, ['A-01'], ['replenish']);
    expect(replenishAllows(world, rt, { ...task })).toBe(false);
    setReplenishing(world, rt.id, ['A-01', bAisle], ['replenish']); // kilka alej naraz
    expect(replenishAllows(world, rt, { ...task })).toBe(true);
    expect(rt.replenishAisles).toEqual(['A-01', bAisle]);
    // Tylko pełne palety – uzupełnień nie bierze.
    setReplenishing(world, rt.id, ['A-01', bAisle], ['fullPallet']);
    expect(replenishAllows(world, rt, { ...task })).toBe(false);
    setReplenishing(world, rt.id, ['A-01', bAisle], ['replenish']);
    // Wózek z rolą nie bierze innej pracy automatu; wstrzymanej pozycji nikt nie bierze.
    expect(replenishAllows(world, rt, { ...task, type: 'move' })).toBe(false);
    expect(replenishAllows(world, rt, { ...task, held: true })).toBe(false);
  });

  it('jedno zadanie: RT bez roboty bierze jedną pozycję z alei i wraca; bez pracy w alei rezygnuje', () => {
    const { world, engine } = setup();
    const [loc] = slots(world, 'B', 1);
    drain(world, loc);
    for (let i = 0; i < 120; i++) engine.step();
    expect(replTasks(world)[0].status).toBe('open');
    const rt = world.equipment['RT-02'];
    const aisle = `B-${String(loc.aisle).padStart(2, '0')}`;
    // Pusta aleja – po chwili rezygnuje i mówi czemu.
    expect(setOneTask(world, rt.id, 'C-03')).toEqual({ ok: true });
    for (let i = 0; i < ONE_TASK_WAIT_S + 10 && rt.oneTask; i++) engine.step();
    expect(rt.oneTask).toBeNull();
    expect(engine.changes.takeNotices().some((n) => n.startsWith(`${rt.id} nie wziął zadania w C-03`))).toBe(true);
    // Aleja z uzupełnieniem – bierze je, choć nie ma roli; potem nadal bez roboty.
    expect(setOneTask(world, rt.id, aisle)).toEqual({ ok: true });
    for (let i = 0; i < 30 && !rt.taskId; i++) engine.step();
    expect(world.tasks[rt.taskId!]?.type).toBe('replenish');
    expect(rt.oneTask).toBeNull();
    expect(rt.replenishing).toBeFalsy();
  });

  it('kolejka: „na początek” na górę, „wstrzymaj” – nikt nie weźmie, „zrób teraz” – wskazany wózek bez roli', () => {
    const { world, engine } = setup();
    const locs = slots(world, 'B', 3);
    for (const l of locs) drain(world, l);
    engine.step();
    expect(replTasks(world)).toHaveLength(3);
    const order = () => replenishQueue(world).filter((i) => i.status === 'open').map((i) => i.taskId);
    const last = order()[2];
    expect(bumpReplenish(world, last)).toEqual({ ok: true });
    expect(order()[0]).toBe(last);

    const held = order()[1];
    holdReplenish(world, held, true);
    const now = order().find((id) => id !== held && id !== last)!;
    expect(replenishNow(world, now, 'RT-02')).toEqual({ ok: true });
    expect(order()[0]).toBe(now); // najświeższe „na początek” na górze

    runUntil(engine, () => world.tasks[now]?.status !== 'open', 600);
    expect(world.tasks[now]?.assignedTo).toBe('RT-02');
    for (let i = 0; i < 600; i++) engine.step();
    expect(world.tasks[held]?.status).toBe('open');
  });

  it('kolejność WMS: pilne przed na falę przed na zapas', () => {
    const { world, engine } = setup();
    const [a, b, c] = slots(world, 'B', 3);
    for (const l of [a, b, c]) drain(world, l);
    // b – na falę (zaplanowana kompletacja zabierze towar), c – pilne (dobranie czeka).
    const routeId = 'TR-T';
    world.routes[routeId] = { id: routeId, name: 'Test', waveId: 'W', dockId: null, cutoff: world.time + 3600, stopOrder: [], orderIds: ['ZS-T'], status: 'released' } as unknown as WorldState['routes'][string];
    world.orders['ZS-T'] = { id: 'ZS-T', storeId: 'S', routeId, status: 'picking', lines: [{ skuId: c.pickSku!.skuId, cartons: 5, picked: 0, short: 5, missing: 0 }] };
    world.tasks['T-P'] = { id: 'T-P', type: 'pick', priority: 0, orderId: 'ZS-T', picks: [{ locationId: b.id, skuId: b.pickSku!.skuId, cartons: 1, done: false }], requires: { equipment: 'orderPicker' }, assignedTo: null, createdAt: 0, status: 'open' } as unknown as WorldState['tasks'][string];
    engine.step();
    const kinds = replenishQueue(world).filter((i) => i.type === 'replenish').map((i) => [i.toLocationId, i.kind]);
    expect(kinds).toEqual([
      [c.id, 'urgent'],
      [b.id, 'wave'],
      [a.id, 'stock'],
    ]);
  });
});
