import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import type { Location, Pallet, WorldState } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { addRoute } from '../testing/outboundFixtures';
import { runUntil } from '../testing/inboundFixtures';
import { createInitialWorld } from '../worldgen/world';
import { createReplenishmentSystem, setPickFaces, setPickThresholds, URGENT_REPLENISH_PRIORITY } from './replenishment';
import { createMoveTask, createPickTask } from './tasks';
import { createVehicleSystem, setVehicleRoles } from './vehicles';

function setup(withVehicles = false, seed = 7) {
  const world = createInitialWorld(seed);
  // Na starcie część półek ma stan równy min – w testach obniżamy próg, żeby liczyła się tylko badana półka.
  for (const l of Object.values(world.locations)) if (l.pickSku) l.pickSku.min = 1;
  if (withVehicles) world.equipment = { 'RT-01': world.equipment['RT-01'] };
  const systems = [createReplenishmentSystem()];
  if (withVehicles) systems.push(createVehicleSystem(buildLayoutGraph(world.layout)));
  return { world, engine: new Engine(world, systems) };
}

const cartonsAt = (world: WorldState, loc: Location) =>
  loc.palletIds.reduce((s, id) => s + (world.pallets[id]?.lines.reduce((t, l) => t + l.cartons, 0) ?? 0), 0);

/** Lokacja kompletacyjna strefy B, której SKU ma co najmniej dwie palety w rezerwie. */
function slotWithReserve(world: WorldState): { loc: Location; reserve: Pallet[] } {
  for (const loc of Object.values(world.locations).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (!loc.pickSku || loc.zone !== 'B') continue;
    const reserve = Object.values(world.pallets).filter(
      (p) => p.skuId === loc.pickSku!.skuId && p.locationId && world.locations[p.locationId].type === 'reserve',
    );
    if (reserve.length >= 2) return { loc, reserve };
  }
  throw new Error('brak SKU z rezerwą');
}

/** Zostawia na półce podaną liczbę kartonów. */
function setStock(world: WorldState, loc: Location, cartons: number): void {
  const p = world.pallets[loc.palletIds[0]];
  p.lines = [{ ...p.lines[0], cartons }];
}

const replenTasks = (world: WorldState) => Object.values(world.tasks).filter((t) => t.type === 'replenish');

describe('uzupełnianie lokacji kompletacyjnych', () => {
  it('stan ≤ min: zadanie dla reach trucka z palety z rezerwy o najkrótszej dacie, tylko raz', () => {
    const { world, engine } = setup();
    const { loc, reserve } = slotWithReserve(world);
    reserve[1].lines[0].bestBefore = '2027-03-05'; // najkrótsza data – ta paleta jedzie pierwsza (FEFO)
    setStock(world, loc, loc.pickSku!.min);
    engine.step();
    const tasks = replenTasks(world);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ palletId: reserve[1].id, toLocationId: loc.id, priority: 3, requires: { equipment: 'reachTruck' } });
    for (let i = 0; i < 30; i++) engine.step();
    expect(replenTasks(world)).toHaveLength(1);
  });

  it('stan powyżej min – bez uzupełnienia', () => {
    const { world, engine } = setup();
    const { loc } = slotWithReserve(world);
    setStock(world, loc, loc.pickSku!.min + 1);
    for (let i = 0; i < 30; i++) engine.step();
    expect(replenTasks(world)).toHaveLength(0);
  });

  it('z wyprzedzeniem: zaplanowana kompletacja zabierze towar, więc uzupełnienie rusza wcześniej', () => {
    const { world, engine } = setup();
    const { loc } = slotWithReserve(world);
    setStock(world, loc, loc.pickSku!.min + 5);
    const { order } = addRoute(world, world.time + 5 * 3600, [{ skuId: loc.pickSku!.skuId, cartons: 10 }]);
    createPickTask(world, order.id, [{ locationId: loc.id, skuId: loc.pickSku!.skuId, cartons: 10 }], 'WZ-01-001-0-1', engine.changes);
    engine.step();
    expect(replenTasks(world)).toHaveLength(1);
  });

  it('paleta nie zmieści się do max – uzupełnienie czeka', () => {
    const { world, engine } = setup();
    const { loc } = slotWithReserve(world);
    setStock(world, loc, loc.pickSku!.min);
    setPickThresholds(world, loc.id, loc.pickSku!.min, loc.pickSku!.min + 1);
    engine.step();
    expect(replenTasks(world)).toHaveLength(0);
  });

  it('reach truck przywozi paletę: resztki przechodzą na nową paletę, stara znika', () => {
    const { world, engine } = setup(true);
    const { loc } = slotWithReserve(world);
    const old = world.pallets[loc.palletIds[0]];
    setPickThresholds(world, loc.id, 5, 1000);
    setStock(world, loc, 3);
    engine.step();
    const task = replenTasks(world)[0];
    const fresh = world.pallets[task.palletId!];
    const source = world.locations[fresh.locationId!];
    const freshCartons = fresh.lines.reduce((s, l) => s + l.cartons, 0);
    runUntil(engine, () => world.equipment['RT-01'].tasksDone === 1, 3600);
    expect(loc.palletIds).toEqual([fresh.id]);
    expect(world.pallets[old.id]).toBeUndefined();
    expect(cartonsAt(world, loc)).toBe(freshCartons + 3);
    expect(fresh.status).toBe('stored');
    expect(source.palletIds).toEqual([]);
    expect(loc.reservedByTaskId).toBeNull();
  });

  it('gracz ręcznie przenosi paletę z rezerwy na półkę swojego towaru, na której stoi pusta paleta: stara znika', () => {
    const world = createInitialWorld(7);
    world.equipment = { 'RT-01': world.equipment['RT-01'] };
    const engine = new Engine(world, [createVehicleSystem(buildLayoutGraph(world.layout))]);
    const { loc, reserve } = slotWithReserve(world);
    const old = world.pallets[loc.palletIds[0]];
    setStock(world, loc, 0);
    old.lines = [];
    const fresh = reserve[0];
    const freshCartons = fresh.lines.reduce((s, l) => s + l.cartons, 0);
    // Inna lokacja kompletacyjna (inny towar) dalej jest dla tej palety zajęta.
    const other = Object.values(world.locations).find((l) => l.pickSku && l.pickSku.skuId !== fresh.skuId && l.palletIds.length > 0)!;
    expect(createMoveTask(world, fresh.id, other.id, engine.changes).ok).toBe(false);
    const made = createMoveTask(world, fresh.id, loc.id, engine.changes);
    expect(made.ok).toBe(true);
    runUntil(engine, () => world.equipment['RT-01'].tasksDone === 1, 3600);
    expect(loc.palletIds).toEqual([fresh.id]);
    expect(world.pallets[old.id]).toBeUndefined();
    expect(cartonsAt(world, loc)).toBe(freshCartons);
  });

  it('reach truck bez roli „uzupełnianie” go nie bierze', () => {
    const { world, engine } = setup(true);
    setVehicleRoles(world, 'RT-01', ['putaway', 'move']);
    const { loc } = slotWithReserve(world);
    setStock(world, loc, 0);
    for (let i = 0; i < 20; i++) engine.step();
    expect(replenTasks(world)[0].status).toBe('open');
  });

  it('brak towaru w rezerwie: komunikat raz, bez zadania', () => {
    const { world, engine } = setup();
    const { loc, reserve } = slotWithReserve(world);
    for (const p of reserve) {
      const at = world.locations[p.locationId!];
      at.palletIds = [];
      delete world.pallets[p.id];
    }
    setStock(world, loc, 0);
    engine.step();
    for (let i = 0; i < 30; i++) engine.step();
    expect(replenTasks(world)).toHaveLength(0);
    expect(engine.changes.takeNotices().filter((n) => n.includes(loc.id))).toHaveLength(1);
  });

  it('progi min/max: walidacja', () => {
    const { world } = setup();
    const { loc } = slotWithReserve(world);
    expect(setPickThresholds(world, loc.id, 10, 5).ok).toBe(false);
    expect(setPickThresholds(world, loc.id, 0, 5).ok).toBe(false);
    expect(setPickThresholds(world, 'B-01-001-3-1', 5, 10).ok).toBe(false);
    expect(setPickThresholds(world, loc.id, 12, 300).ok).toBe(true);
    expect(loc.pickSku).toMatchObject({ min: 12, max: 300 });
  });

  it('brak zastany przez kompletatora („do dobrania”) to pilne uzupełnienie', () => {
    const { world, engine } = setup();
    const { loc } = slotWithReserve(world);
    setStock(world, loc, loc.pickSku!.min + 5);
    const { order } = addRoute(world, world.time + 5 * 3600, [{ skuId: loc.pickSku!.skuId, cartons: 20 }]);
    order.status = 'picking';
    order.lines[0].short = 12;
    engine.step();
    const tasks = replenTasks(world);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].priority).toBe(URGENT_REPLENISH_PRIORITY);
  });
});

describe('szybki towar na kilku miejscach w gnieździe', () => {
  /** Towar z dwoma miejscami kompletacyjnymi (sąsiednie pozycje jednego gniazda). */
  function twoFaces(world: WorldState): Location[] {
    const bySku = new Map<string, Location[]>();
    for (const l of Object.values(world.locations)) if (l.pickSku) bySku.set(l.pickSku.skuId, [...(bySku.get(l.pickSku.skuId) ?? []), l]);
    return [...bySku.values()].find((f) => f.length === 2)!.sort((a, b) => a.position - b.position);
  }

  it('gdy na jednym miejscu zrobi się pusto, paleta jedzie na nie, choć obok jeszcze stoi towar', () => {
    const { world, engine } = setup();
    const [a, b] = twoFaces(world);
    for (const id of b.palletIds) delete world.pallets[id];
    b.palletIds = [];
    engine.step();
    const tasks = replenTasks(world);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].toLocationId).toBe(b.id);
    expect(cartonsAt(world, a)).toBeGreaterThan(0);
  });

  it('gracz oddaje puste miejsce i bierze je z powrotem; miejsca z paletą oddać nie można', () => {
    const { world, engine } = setup();
    const [a, b] = twoFaces(world);
    expect(setPickFaces(world, a.id, 1, engine.changes).ok).toBe(false); // obie mają palety
    for (const id of b.palletIds) delete world.pallets[id];
    b.palletIds = [];
    expect(setPickFaces(world, a.id, 1, engine.changes).ok).toBe(true);
    expect(b.pickSku).toBeUndefined();
    expect(setPickFaces(world, a.id, 2, engine.changes).ok).toBe(true);
    expect(b.pickSku?.skuId).toBe(a.pickSku!.skuId);
  });
});
