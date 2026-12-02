// Automat rozlokowania (2.12): reach trucki dzielą się po równo między dostawy według kolejności
// przyjazdu; wózek zmienia dostawę tylko bez palety na widłach.

import { describe, expect, it } from 'vitest';
import type { InboundAppointment, WorldState } from '../model/types';
import { createInitialWorld } from '../worldgen/world';
import { balancePutawayTrucks, putawayAllows } from './putawayManual';

/** Dostawa „sprawdzona”, z jedną paletą w buforze; przyjechała o `arrivedAt`. */
function delivery(world: WorldState, no: number, arrivedAt: number): InboundAppointment {
  const buffer = Object.values(world.locations).filter((l) => l.type === 'buffer')[no];
  const template = Object.values(world.pallets)[0];
  const palletId = `TEST-${no}`;
  world.pallets[palletId] = { ...template, id: palletId, locationId: buffer.id };
  const a = {
    id: `AW-T${no}`,
    carrier: 'test',
    slotStart: arrivedAt,
    eta: arrivedAt,
    arrivedAt,
    dockId: null,
    expected: [],
    palletIds: [palletId],
    checkingPalletId: null,
    checkDoneAt: null,
    departAt: null,
    dockedAt: null,
    unloadHeld: false,
    status: 'checked',
    truck: null,
  } satisfies InboundAppointment;
  world.appointments[a.id] = a;
  return a;
}

const rts = (world: WorldState) => Object.values(world.equipment).filter((e) => e.type === 'reachTruck');
const split = (world: WorldState) => {
  const out: Record<string, number> = {};
  for (const e of rts(world)) if (e.putawayAppointmentId) out[e.putawayAppointmentId] = (out[e.putawayAppointmentId] ?? 0) + 1;
  return out;
};

function setup() {
  const world = createInitialWorld(7);
  world.appointments = {};
  expect(rts(world)).toHaveLength(6);
  return world;
}

describe('automat rozlokowania – podział reach trucków', () => {
  it('1 dostawa – wszystkie, 2 – po 3, 4 – 2+2+1+1 (więcej tym, które przyjechały wcześniej)', () => {
    const world = setup();
    delivery(world, 0, 100);
    balancePutawayTrucks(world);
    expect(split(world)).toEqual({ 'AW-T0': 6 });

    delivery(world, 1, 200);
    balancePutawayTrucks(world);
    expect(split(world)).toEqual({ 'AW-T0': 3, 'AW-T1': 3 });

    delivery(world, 2, 300);
    delivery(world, 3, 400);
    balancePutawayTrucks(world);
    expect(split(world)).toEqual({ 'AW-T0': 2, 'AW-T1': 2, 'AW-T2': 1, 'AW-T3': 1 });
  });

  it('7. dostawa czeka (przyjechała najpóźniej), a po skończonej dostawie wózek przechodzi do niej', () => {
    const world = setup();
    for (let i = 0; i < 7; i++) delivery(world, i, 100 * (i + 1));
    balancePutawayTrucks(world);
    const s = split(world);
    expect(Object.keys(s)).toHaveLength(6);
    expect(s['AW-T6']).toBeUndefined();

    // Dostawa AW-T2 rozlokowana: jej wózek idzie do czekającej AW-T6.
    world.pallets['TEST-2'].locationId = Object.values(world.locations).find((l) => l.type === 'reserve')!.id;
    const freed = rts(world).find((e) => e.putawayAppointmentId === 'AW-T2')!;
    freed.putawayAppointmentId = null; // jak releasePutawayTrucks po ostatniej palecie
    balancePutawayTrucks(world);
    expect(freed.putawayAppointmentId).toBe('AW-T6');
  });

  it('wózek z paletą na widłach dokańcza ją – nowa dostawa dostaje go dopiero, gdy jest wolny', () => {
    const world = setup();
    delivery(world, 0, 100);
    balancePutawayTrucks(world);
    for (const e of rts(world)) e.taskId = 'T-busy';
    delivery(world, 1, 200);
    balancePutawayTrucks(world);
    expect(split(world)).toEqual({ 'AW-T0': 6 });

    for (const e of rts(world)) e.taskId = null;
    balancePutawayTrucks(world);
    expect(split(world)).toEqual({ 'AW-T0': 3, 'AW-T1': 3 });
  });

  it('paletę dostawy wozi tylko wózek do niej przydzielony; uzupełnianie bierze każdy', () => {
    const world = setup();
    delivery(world, 0, 100);
    delivery(world, 1, 200);
    balancePutawayTrucks(world);
    const e = rts(world).find((x) => x.putawayAppointmentId === 'AW-T0')!;
    expect(putawayAllows(world, e, { type: 'putaway', putawayOf: 'AW-T0' })).toBe(true);
    expect(putawayAllows(world, e, { type: 'putaway', putawayOf: 'AW-T1' })).toBe(false);
    expect(putawayAllows(world, e, { type: 'replenish' })).toBe(true);
  });
});
