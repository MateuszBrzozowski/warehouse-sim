// Etap 10b – rozlokowanie w rękach gracza: przydział reach trucka do dostawy, ręczne miejsce
// dla palety i ocena miejsca.

import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import { buildLayoutGraph } from '../pathing/graph';
import { addAppointment, foodSku, runUntil } from '../testing/inboundFixtures';
import { pickLocationOf, putawayRating } from '../wms/putaway';
import { createInitialWorld } from '../worldgen/world';
import { createInboundSystem, startCheck, startUnload } from './inbound';
import { putawayAllows, retargetPutaway, startPutaway, stopPutaway } from './putawayManual';
import { setReplenishing } from './replenishManual';
import { moveTargetProblem } from './tasks';
import { createVehicleSystem } from './vehicles';
import { createYardSystem, gateSend, setGateMode } from './yard';

function setup() {
  const world = createInitialWorld(7);
  world.inboundPlannedDay = 1;
  world.contract = undefined;
  world.dispatchMode = 'manual';
  world.manual = { palletTrucks: true, check: true, paperwork: true, putaway: true };
  setGateMode(world, 'manual');
  const engine = new Engine(world, [createYardSystem(), createInboundSystem(), createVehicleSystem(buildLayoutGraph(world.layout))]);
  return { world, engine };
}

type World = ReturnType<typeof setup>['world'];

const firstInboundDock = (world: World) => world.layout.docks.filter((d) => d.kind === 'inbound').sort((a, b) => a.number - b.number)[0].id;
const reachTrucks = (world: World) => Object.values(world.equipment).filter((e) => e.type === 'reachTruck').map((e) => e.id).sort();

/** Dostawa pod dokiem, rozładowana i sprawdzona – palety stoją w buforze. */
function checkedDelivery(pallets: number) {
  const { world, engine } = setup();
  const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets }]);
  runUntil(engine, () => a.truck?.registeredAt != null, 600);
  gateSend(world, a.id, { kind: 'dock', dockId: firstInboundDock(world) });
  runUntil(engine, () => a.truck?.stage === 'docked', 900);
  startUnload(world, a.id, 'PT-01');
  startCheck(world, a.id, 'PT-02');
  runUntil(engine, () => a.status === 'checked', 2400);
  return { world, engine, a };
}

const inBuffer = (world: World, ids: string[]) => ids.filter((id) => world.locations[world.pallets[id].locationId ?? '']?.type === 'buffer').length;

describe('rozlokowanie ręcznie', () => {
  it('bez przydziału palety stoją w buforze; przydzielony reach truck rozwozi całą dostawę i staje wolny', () => {
    const { world, engine, a } = checkedDelivery(3);
    for (let i = 0; i < 600; i++) engine.step();
    expect(inBuffer(world, a.palletIds)).toBe(3);

    const rt = reachTrucks(world)[0];
    expect(startPutaway(world, a.id, rt)).toEqual({ ok: true });
    runUntil(engine, () => inBuffer(world, a.palletIds) === 0 && !world.equipment[rt].taskId, 3600);
    engine.step();
    expect(a.palletIds.every((id) => world.locations[world.pallets[id].locationId!].type === 'reserve')).toBe(true);
    expect(world.equipment[rt].putawayAppointmentId ?? null).toBeNull();
  });

  it('WMS wskazuje miejsce przy pobraniu: jeden wózek wozi całą dostawę blisko kompletacji, podgląd nie rezerwuje', () => {
    const { world, engine, a } = checkedDelivery(8);
    const open = Object.values(world.tasks).filter((t) => t.type === 'putaway' && t.putawayOf === a.id);
    expect(open).toHaveLength(8);
    expect(new Set(open.map((t) => t.toLocationId)).size).toBe(8); // podglądy się nie nakładają
    for (const t of open) expect(world.locations[t.toLocationId!].reservedByTaskId ?? null).toBeNull();

    const rt = reachTrucks(world)[0];
    startPutaway(world, a.id, rt);
    runUntil(engine, () => inBuffer(world, a.palletIds) === 0 && !world.equipment[rt].taskId, 7200);
    const pick = pickLocationOf(world, world.pallets[a.palletIds[0]].skuId!)!;
    for (const id of a.palletIds) {
      const l = world.locations[world.pallets[id].locationId!];
      expect(l.zone).toBe(pick.zone);
      expect(Math.abs(l.aisle - pick.aisle)).toBeLessThanOrEqual(2);
    }
  });

  it('wózek pożyczony z uzupełniania wraca do swojej roboty po dostawie i po „Odwołaj”', () => {
    const W = ['replenish', 'fullPallet'] as const;
    const { world, engine, a } = checkedDelivery(2);
    const rt = reachTrucks(world)[0];
    expect(setReplenishing(world, rt, ['A-01', 'A-02'], [...W])).toEqual({ ok: true });
    startPutaway(world, a.id, rt);
    const eq = world.equipment[rt];
    expect(eq.replenishing).toBe(false);
    expect(eq.replenishSaved).toEqual({ work: [...W], aisles: ['A-01', 'A-02'] });
    runUntil(engine, () => !eq.putawayAppointmentId, 3600);
    expect(eq.replenishing).toBe(true);
    expect(eq.replenishAisles).toEqual(['A-01', 'A-02']);

    // „Odwołaj” w trakcie: pierwsze – wraca do roboty, drugie (już uzupełnia) – na postój.
    const { world: w2, a: a2 } = checkedDelivery(2);
    const rt2 = reachTrucks(w2)[0];
    setReplenishing(w2, rt2, ['C-01'], ['replenish']);
    startPutaway(w2, a2.id, rt2);
    // Zmiana w trakcie rozlokowania trafia do roboty „na potem” – rozlokowania nie przerywa.
    setReplenishing(w2, rt2, ['C-02'], ['replenish']);
    expect(w2.equipment[rt2].putawayAppointmentId).toBe(a2.id);
    expect(setReplenishing(w2, rt2, [], [])).toEqual({ ok: true });
    expect(w2.equipment[rt2].replenishAisles).toEqual(['C-02']);
    expect(w2.equipment[rt2].replenishing).toBe(true);
    setReplenishing(w2, rt2, [], []);
    expect(w2.equipment[rt2].replenishing).toBe(false);
    // Odwołanie z Doków (✕ przy rozlokowaniu) też odsyła do roboty.
    setReplenishing(w2, rt2, ['A-05'], ['replenish']);
    startPutaway(w2, a2.id, rt2);
    stopPutaway(w2, rt2);
    expect(w2.equipment[rt2].replenishAisles).toEqual(['A-05']);
  });

  it('„zwolnij”: wózek przestaje brać palety tej dostawy', () => {
    const { world, engine, a } = checkedDelivery(4);
    const rt = reachTrucks(world)[0];
    startPutaway(world, a.id, rt);
    runUntil(engine, () => !!world.equipment[rt].taskId, 600);
    expect(stopPutaway(world, rt)).toEqual({ ok: true });
    runUntil(engine, () => !world.equipment[rt].taskId, 1800);
    for (let i = 0; i < 300; i++) engine.step();
    expect(inBuffer(world, a.palletIds)).toBe(3);
  });

  it('przydzielony wózek nie bierze innej pracy automatu, wolny nie bierze rozlokowania', () => {
    const { world } = setup();
    const [r1, r2] = reachTrucks(world).map((id) => world.equipment[id]);
    r1.putawayAppointmentId = 'AW-X';
    expect(putawayAllows(world, r1, { type: 'replenish' })).toBe(false);
    expect(putawayAllows(world, r1, { type: 'putaway', putawayOf: 'AW-X' })).toBe(true);
    expect(putawayAllows(world, r1, { type: 'putaway', putawayOf: 'AW-Y' })).toBe(false);
    expect(putawayAllows(world, r1, { type: 'move', preferredVehicleId: r1.id })).toBe(true);
    expect(putawayAllows(world, r2, { type: 'putaway', putawayOf: 'AW-X' })).toBe(false);
    expect(putawayAllows(world, r2, { type: 'replenish' })).toBe(true);
  });

  it('ręczne miejsce dla palety; twarde zasady obowiązują', () => {
    const { world, engine, a } = checkedDelivery(2);
    const p = world.pallets[a.palletIds[0]];
    const sku = world.skus[p.skuId!];
    const pick = pickLocationOf(world, sku.id)!;
    const spot = Object.values(world.locations).find(
      (l) => l.type === 'reserve' && l.zone === pick.zone && Math.abs(l.aisle - pick.aisle) > 3 && moveTargetProblem(p, sku, l) === null,
    )!;
    expect(retargetPutaway(world, p.id, spot.id, engine.changes)).toEqual({ ok: true });
    const task = () => Object.values(world.tasks).find((t) => t.palletId === p.id)!;
    expect(task().toLocationId).toBe(spot.id);
    expect(task().manualTarget).toBe(true);
    for (let i = 0; i < 60; i++) engine.step();
    expect(task().toLocationId).toBe(spot.id);

    // Zwykły towar nie pojedzie do strefy C (chemia).
    const hazard = Object.values(world.locations).find((l) => l.type === 'reserve' && l.zone === 'C' && l.palletIds.length === 0 && !l.reservedByTaskId)!;
    const result = retargetPutaway(world, a.palletIds[1], hazard.id, engine.changes);
    expect(result.ok).toBe(false);
    engine.step();
    // WMS wskazał paletę od nowa.
    expect(Object.values(world.tasks).some((t) => t.palletId === a.palletIds[1] && t.type === 'putaway')).toBe(true);
  });

  it('ocena miejsca: aleja kompletacji, sąsiednia, daleko', () => {
    const { world } = setup();
    const sku = foodSku(world);
    const pick = pickLocationOf(world, sku)!;
    const pallet = { id: 'X', skuId: sku } as Parameters<typeof putawayRating>[1];
    const reserve = (zone: string, aisle: number) => Object.values(world.locations).find((l) => l.type === 'reserve' && l.zone === zone && l.aisle === aisle);
    expect(putawayRating(world, pallet, reserve(pick.zone, pick.aisle)!).level).toBe('good');
    const near = reserve(pick.zone, pick.aisle + 1) ?? reserve(pick.zone, pick.aisle - 1);
    expect(putawayRating(world, pallet, near!).level).toBe('ok');
    const other = Object.values(world.locations).find((l) => l.type === 'reserve' && l.zone !== pick.zone)!;
    expect(putawayRating(world, pallet, other).level).toBe('far');
  });
});
