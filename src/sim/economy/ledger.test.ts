import { describe, expect, it } from 'vitest';
import { createEmptyWorld } from '../engine';
import type { Equipment, Route, Worker, WorldState } from '../model/types';
import { balanceOf, bookInbound, bookRoute, dayKpi, dayMoney, emptyDayBook, routeDeadline, tickEconomy, todayBook } from './ledger';
import { RATES } from './rates';
import { OUTBOUND_TRUCK_BEFORE_CUTOFF_S } from '../worldgen/orders';

const H = 3600;
/** Awizacja trasy z cut-off 10:00. */
const AW = 10 * H - OUTBOUND_TRUCK_BEFORE_CUTOFF_S;

function route(cutoff: number, truckArrivedAt: number | null, departedAt: number): Route {
  return {
    id: 'TR-0001',
    name: 'Test',
    waveId: 'FA-0001',
    dockId: null,
    cutoff,
    stopOrder: [],
    orderIds: [],
    status: 'departed',
    departedAt,
    truckArrivedAt,
  };
}

const none = { noStock: 0, shelf: 0, late: 0 };

function worker(id: string, employment: Worker['employment'], state: Worker['state'], equipmentId: string | null = null): Worker {
  return {
    id,
    name: id,
    employment,
    permits: ['KP'],
    shift: 'morning',
    productivity: 1,
    productivityCap: 1,
    daysWorked: 100,
    errorRate: 0,
    state,
    equipmentId,
    breaksTaken: 0,
  };
}

function kp(id: string, taskId: string | null): Equipment {
  return {
    id,
    type: 'orderPicker',
    batteryPct: 100,
    speedMps: 2,
    status: 'available',
    x: 0,
    y: 0,
    heading: 0,
    forkCm: 0,
    home: { x: 0, y: 0 },
    motion: null,
    motionIndex: 0,
    taskId,
    carryingPalletId: null,
    tasksDone: 0,
  };
}

describe('termin trasy', () => {
  it('TIR na czas – termin to cut-off', () => {
    expect(routeDeadline(route(10 * H, AW - 600, 0))).toBe(10 * H);
  });

  it('TIR spóźniony o 40 min względem awizacji przesuwa termin o 40 min', () => {
    expect(routeDeadline(route(10 * H, AW + 40 * 60, 0))).toBe(10 * H + 40 * 60);
  });
});

describe('księga dnia', () => {
  it('nowa doba liczy palety w magazynie i flotę', () => {
    const world = createEmptyWorld(1);
    world.pallets.a = { id: 'a', skuId: 'S1', lines: [], heightCm: 0, weightKg: 0, status: 'stored', locationId: 'L', carriedBy: null };
    world.pallets.b = { id: 'b', skuId: 'S1', lines: [], heightCm: 0, weightKg: 0, status: 'inbound', locationId: 'T', carriedBy: null };
    world.pallets.c = { id: 'c', skuId: null, lines: [], heightCm: 0, weightKg: 0, status: 'outbound', locationId: 'F', carriedBy: null };
    world.equipment.k1 = kp('k1', null);
    const book = todayBook(world);
    expect(book.storagePallets).toBe(1);
    expect(book.fleet.orderPicker?.units).toBe(1);
  });

  it('trasa na czas i kompletna liczy się do OTIF; spóźniona – kwadranse kary', () => {
    const world = createEmptyWorld(1);
    world.time = 10 * H;
    bookRoute(world, route(10 * H, AW, 10 * H), { pallets: 20, ordered: 1000, shipped: 1000, lost: none });
    world.time = 10 * H + 20 * 60;
    bookRoute(world, route(10 * H, AW, 10 * H + 20 * 60), { pallets: 18, ordered: 900, shipped: 880, lost: { noStock: 0, shelf: 5, late: 15 } });
    const b = todayBook(world);
    expect(b.routes).toBe(2);
    expect(b.otif).toBe(1);
    expect(b.routesLate).toBe(1);
    expect(b.lateQuarters).toBe(2); // 20 min = 2 rozpoczęte kwadranse
    const m = dayMoney(b);
    expect(m.penalties.late).toBe(RATES.penalty.lateRoute + 2 * RATES.penalty.lateQuarter);
    expect(m.penalties.lost).toBe(20 * RATES.penalty.lostCarton);
    expect(dayKpi(b).onTime).toBe(0.5);
  });

  it('brak w magazynie nie psuje OTIF ani nie daje kary', () => {
    const world = createEmptyWorld(1);
    world.time = 10 * H;
    bookRoute(world, route(10 * H, AW, 10 * H), { pallets: 20, ordered: 1000, shipped: 990, lost: { noStock: 10, shelf: 0, late: 0 } });
    const b = todayBook(world);
    expect(b.otif).toBe(1);
    expect(dayMoney(b).penalties.total).toBe(0);
    expect(dayKpi(b).fill).toBe(1);
  });

  it('spóźnienie przez TIR przewoźnika – bez kary', () => {
    const world = createEmptyWorld(1);
    world.time = 10 * H + 30 * 60;
    bookRoute(world, route(10 * H, AW + 45 * 60, 10 * H + 30 * 60), { pallets: 20, ordered: 1000, shipped: 1000, lost: none });
    const b = todayBook(world);
    expect(b.routesLate).toBe(0);
    expect(b.carrierLate).toBe(1);
    expect(b.otif).toBe(1);
  });

  it('godziny ludzi: własni, agencja, noc, kompletujący; prąd tylko wózków z zadaniem', () => {
    const world = createEmptyWorld(1);
    world.time = 23 * H; // noc
    world.equipment.k1 = kp('k1', 'T-1');
    world.equipment.k2 = kp('k2', null);
    world.workers.p1 = worker('p1', 'own', 'onDuty', 'k1');
    world.workers.p2 = worker('p2', 'agency', 'break');
    world.workers.p3 = worker('p3', 'own', 'off');
    for (let i = 0; i < 3600; i++) tickEconomy(world, 1);
    const b = todayBook(world);
    expect(b.labor).toEqual({ ownS: 3600, agencyS: 3600, nightS: 7200, pickS: 3600 });
    expect(b.fleet.orderPicker).toEqual({ units: 2, busyS: 3600 });
    const m = dayMoney(b);
    expect(m.costs.labor).toBe(RATES.labor.ownHour + RATES.labor.agencyHour + 2 * RATES.labor.nightBonusHour);
    expect(m.costs.fleet).toBe(2 * RATES.fleet.orderPicker.day);
  });

  it('przyjęcie i saldo sumują dni', () => {
    const world: WorldState = createEmptyWorld(1);
    world.time = 5 * H;
    bookInbound(world, 30);
    world.time = 24 * H + 5 * H;
    bookInbound(world, 10);
    expect(Object.keys(world.economy!.days)).toEqual(['1', '2']);
    expect(balanceOf(world.economy)).toBe(RATES.startBalance + 40 * RATES.revenue.inboundPallet);
    expect(dayMoney(emptyDayBook(3)).result).toBe(0);
  });
});
