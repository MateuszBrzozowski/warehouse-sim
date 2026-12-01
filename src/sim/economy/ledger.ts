// Księga ekonomii: liczniki zdarzeń każdego dnia gry (przyjęcia, odjazdy tras, godziny ludzi,
// praca wózków). Pieniądze i wskaźniki liczy się z liczników i stawek (economy/rates.ts) –
// w księdze nie ma kwot, więc strojenie stawek nie wymaga przeliczania historii.
//
// Dzień = doba kalendarzowa gry (0–24). Zdarzenie trafia do dnia, w którym się stało: kara za
// spóźnioną trasę do dnia odjazdu, godziny nocnej zmiany po północy – do nowego dnia.

import type { System } from '../engine';
import type { DayBook, Economy, Pallet, Route, WorldState } from '../model/types';
import { readClock, shiftAt } from '../time';
import { OUTBOUND_TRUCK_BEFORE_CUTOFF_S } from '../worldgen/orders';
import { RATES, type Rates } from './rates';

export function emptyDayBook(day: number): DayBook {
  return {
    day,
    inPallets: 0,
    storagePallets: 0,
    outPallets: 0,
    orderedCartons: 0,
    shippedCartons: 0,
    lost: { noStock: 0, shelf: 0, late: 0 },
    routes: 0,
    routesLate: 0,
    lateQuarters: 0,
    lateMinutes: 0,
    carrierLate: 0,
    demurrageTrucks: 0,
    demurrageHours: 0,
    otif: 0,
    labor: { ownS: 0, agencyS: 0, nightS: 0, pickS: 0 },
    fleet: {},
  };
}

function economyOf(world: WorldState): Economy {
  return (world.economy ??= { startBalance: RATES.startBalance, days: {} });
}

/** Paleta, za której składowanie płaci klient: towar producenta w magazynie (nie na naczepie, nie wysyłkowa). */
function storedPallet(p: Pallet): boolean {
  return p.skuId !== null && (p.status === 'checked' || p.status === 'stored' || p.status === 'quarantine');
}

/**
 * Księga bieżącego dnia. Nowa doba otwiera się stanem magazynu (składowanie) i flotą (leasing) –
 * liczonymi raz, w chwili otwarcia (pierwszy dzień: na starcie gry).
 */
export function todayBook(world: WorldState): DayBook {
  const eco = economyOf(world);
  const day = readClock(world.time).day;
  let book = eco.days[day];
  if (!book) {
    book = eco.days[day] = emptyDayBook(day);
    for (const p of Object.values(world.pallets)) if (storedPallet(p)) book.storagePallets++;
    for (const eq of Object.values(world.equipment)) {
      const f = (book.fleet[eq.type] ??= { units: 0, busyS: 0 });
      f.units++;
    }
  }
  return book;
}

/** Dostawa sprawdzona w całości: tyle palet przyjęto. */
export function bookInbound(world: WorldState, pallets: number): void {
  todayBook(world).inPallets += pallets;
}

/**
 * Przestój TIR-a przy odjeździe (dostawa i trasa): od późniejszej z godzin – awizacja albo przyjazd
 * (kto przyjechał za wcześnie, czeka na własny koszt) – do odjazdu. Ponad czas wolny każda
 * rozpoczęta godzina to kara. Zwraca liczbę godzin (0 = bez kary).
 */
export function bookDemurrage(world: WorldState, planned: number, arrived: number | null | undefined, rates: Rates = RATES): number {
  const from = Math.max(planned, arrived ?? planned);
  const over = world.time - from - rates.penalty.demurrageFreeS;
  if (over <= 0) return 0;
  const hours = Math.ceil(over / 3600);
  const book = todayBook(world);
  book.demurrageTrucks++;
  book.demurrageHours += hours;
  return hours;
}

/** Co zostało z trasy przy odjeździe (systems/outbound.ts, settleRoute). */
export interface RouteOutcome {
  pallets: number;
  ordered: number;
  shipped: number;
  lost: { noStock: number; shelf: number; late: number };
}

/**
 * Termin trasy z winy magazynu: cut-off przesunięty o spóźnienie TIR-a przewoźnika względem
 * awizacji (godzina przed cut-off). TIR, który przyjechał 40 min za późno, daje magazynowi 40 min więcej.
 */
export function routeDeadline(route: Route): number {
  const planned = route.cutoff - OUTBOUND_TRUCK_BEFORE_CUTOFF_S;
  const carrierDelay = route.truckArrivedAt != null ? Math.max(0, route.truckArrivedAt - planned) : 0;
  return route.cutoff + carrierDelay;
}

/** Odjazd trasy: palety i kartony, braki, spóźnienie (z winy magazynu albo przewoźnika), OTIF. */
export function bookRoute(world: WorldState, route: Route, out: RouteOutcome): void {
  const book = todayBook(world);
  book.routes++;
  book.outPallets += out.pallets;
  book.orderedCartons += out.ordered;
  book.shippedCartons += out.shipped;
  book.lost.noStock += out.lost.noStock;
  book.lost.shelf += out.lost.shelf;
  book.lost.late += out.lost.late;
  const departed = route.departedAt ?? world.time;
  const overDeadline = departed - routeDeadline(route);
  const onTime = overDeadline <= 0;
  if (!onTime) {
    book.routesLate++;
    book.lateQuarters += Math.ceil(overDeadline / 900);
    book.lateMinutes += Math.ceil(overDeadline / 60);
  } else if (departed > route.cutoff) {
    book.carrierLate++;
  }
  if (onTime && out.lost.shelf + out.lost.late === 0) book.otif++;
}

/** Ile pieniędzy dał dzień – rozbicie na przychód, kary i koszty. */
export interface DayMoney {
  revenue: { inbound: number; storage: number; picking: number; outbound: number; total: number };
  penalties: { late: number; lost: number; demurrage: number; total: number };
  costs: { labor: number; fleet: number; energy: number; materials: number; total: number };
  /** Przychód − kary − koszty. */
  result: number;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

export function dayMoney(b: DayBook, rates: Rates = RATES): DayMoney {
  const r = rates.revenue;
  const revenue = {
    inbound: b.inPallets * r.inboundPallet,
    storage: b.storagePallets * r.storagePalletDay,
    picking: round2(b.shippedCartons * r.shippedCarton),
    outbound: b.outPallets * r.outboundPallet,
    total: 0,
  };
  revenue.total = round2(revenue.inbound + revenue.storage + revenue.picking + revenue.outbound);
  const p = rates.penalty;
  const penalties = {
    late: b.routesLate * p.lateRoute + b.lateQuarters * p.lateQuarter,
    lost: (b.lost.shelf + b.lost.late) * p.lostCarton,
    demurrage: (b.demurrageHours ?? 0) * p.demurrageHour,
    total: 0,
  };
  penalties.total = penalties.late + penalties.lost + penalties.demurrage;
  const l = rates.labor;
  let fleet = 0;
  let energy = 0;
  for (const [type, f] of Object.entries(b.fleet) as [keyof Rates['fleet'], { units: number; busyS: number }][]) {
    fleet += f.units * rates.fleet[type].day;
    energy += (f.busyS / 3600) * rates.fleet[type].busyHour;
  }
  const costs = {
    labor: round2(((b.labor.ownS * l.ownHour + b.labor.agencyS * l.agencyHour + b.labor.nightS * l.nightBonusHour) / 3600)),
    fleet,
    energy: round2(energy),
    materials: b.outPallets * rates.materials.outboundPallet,
    total: 0,
  };
  costs.total = round2(costs.labor + costs.fleet + costs.energy + costs.materials);
  return { revenue, penalties, costs, result: round2(revenue.total - penalties.total - costs.total) };
}

/** Wskaźniki dnia (null = nie ma z czego liczyć, np. dzień bez tras). */
export interface DayKpi {
  /** Trasy na czas (z winy magazynu) / wszystkie trasy dnia. */
  onTime: number | null;
  /** Trasy na czas i kompletne / wszystkie. */
  otif: number | null;
  /** Kartony, które pojechały / zamówione (bez braków w magazynie). */
  fill: number | null;
  /** Kartony, które pojechały, na godzinę pracy kompletujących. */
  cartonsPerPickHour: number | null;
  /** Koszty dnia na paletę przyjętą i wydaną. */
  costPerPallet: number | null;
}

export function dayKpi(b: DayBook, money: DayMoney = dayMoney(b)): DayKpi {
  const orderedInStock = b.orderedCartons - b.lost.noStock;
  const moved = b.inPallets + b.outPallets;
  return {
    onTime: b.routes > 0 ? (b.routes - b.routesLate) / b.routes : null,
    otif: b.routes > 0 ? b.otif / b.routes : null,
    fill: orderedInStock > 0 ? b.shippedCartons / orderedInStock : null,
    cartonsPerPickHour: b.labor.pickS > 0 ? b.shippedCartons / (b.labor.pickS / 3600) : null,
    costPerPallet: moved > 0 ? money.costs.total / moved : null,
  };
}

/** Saldo: start plus wyniki wszystkich dni (bieżącego – do tej chwili). */
export function balanceOf(eco: Economy | undefined, rates: Rates = RATES): number {
  if (!eco) return rates.startBalance;
  let sum = eco.startBalance;
  for (const b of Object.values(eco.days)) sum += dayMoney(b, rates).result;
  return round2(sum);
}

/**
 * Podsystem ekonomii – ostatni w kroku: godziny ludzi obecnych w pracy (także na przerwie –
 * przerwa jest płatna) i czas pracy wózków z zadaniem (prąd).
 */
export function tickEconomy(world: WorldState, dt: number): void {
  const book = todayBook(world);
  const night = shiftAt(world.time) === 'night';
  for (const w of Object.values(world.workers)) {
    if (w.state === 'off') continue;
    if (w.employment === 'agency') book.labor.agencyS += dt;
    else book.labor.ownS += dt;
    if (night) book.labor.nightS += dt;
    if (w.equipmentId && world.equipment[w.equipmentId]?.type === 'orderPicker') book.labor.pickS += dt;
  }
  for (const eq of Object.values(world.equipment)) {
    if (!eq.taskId) continue;
    const f = (book.fleet[eq.type] ??= { units: 0, busyS: 0 });
    f.busyS += dt;
  }
}

/** Ile ostatnich dni idzie do UI (raport). */
export const REPORT_DAYS = 7;

/** Saldo i raporty ostatnich dni dla UI – bieżący dzień na końcu. */
export function economySummary(world: WorldState): { balance: number; days: { book: DayBook; money: DayMoney; kpi: DayKpi }[] } {
  const eco = world.economy;
  const books = eco ? Object.values(eco.days).sort((a, b) => a.day - b.day).slice(-REPORT_DAYS) : [];
  return {
    balance: balanceOf(eco),
    days: books.map((book) => {
      const money = dayMoney(book);
      return { book, money, kpi: dayKpi(book, money) };
    }),
  };
}

export function createEconomySystem(): System {
  return (world, ctx) => tickEconomy(world, ctx.dt);
}
