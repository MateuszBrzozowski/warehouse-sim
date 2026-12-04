// Zamówienia sklepów jednej fali z kontraktu (worldgen/contract.ts): w chwili spływu zamówień
// fala dostaje swoje trasy (stałe sklepy i godziny wyjazdu) i zamówienia. Ilość towaru:
// baza kontraktu × mnożnik dnia (dzień tygodnia, losowe odchylenie) × udział fali.
// Wszystko z generatora z ziarnem.

import type { ContractRoute, Id, Order, OrderLine, Route, SimTime, Sku, Wave, WaveKind, WorldState } from '../model/types';
import type { Rng } from '../rng';
import { SECONDS_PER_DAY } from '../time';
import { DEFAULT_INBOUND_CONFIG, type InboundConfig } from './appointments';
import { dayVolume, WAVE_SPECS, waveOrdersAt } from './contract';
import { cartonsPerPallet, DEFAULT_SKU_CONFIG } from './skus';
import { planPickPallets } from '../wms/picking';

export interface OutboundConfig {
  /**
   * Od jakiej części palety (średnie zamówienie sklepu na falę) towar idzie pełnymi paletami:
   * sklep zamawia całą paletę rzadziej (z prawdopodobieństwem), zamiast co fala kilku kartonów.
   */
  fullPalletFrom: number;
  /**
   * Najmniejsza linia kartonowa: towar, którego sklep sprzedaje mniej, zamawia rzadziej
   * (z prawdopodobieństwem), po tyle kartonów naraz.
   */
  minLineCartons: number;
  /**
   * Przyjazd TIR-a trasy względem awizacji (1,5 h przed cut-off): część dużo wcześniej
   * (był w pobliżu, rozładował się blisko), część spóźniona, reszta mniej więcej na czas.
   */
  truckEarlyShare: number;
  truckEarlyMinutes: [number, number];
  truckLateShare: number;
  truckLateMinutes: [number, number];
  truckOnTimeMinutes: number;
}

export const DEFAULT_OUTBOUND_CONFIG: OutboundConfig = {
  fullPalletFrom: 0.01,
  minLineCartons: 4,
  truckEarlyShare: 0.25,
  truckEarlyMinutes: [60, 240],
  truckLateShare: 0.1,
  truckLateMinutes: [30, 90],
  truckOnTimeMinutes: 20,
};

/** Awizowany przyjazd TIR-a trasy: 1,5 h przed cut-off (4.12, z graczem – godzina nie mieściła załadunku i dokumentów z kolejką). */
export const OUTBOUND_TRUCK_BEFORE_CUTOFF_S = 5400;

/** Odchylenie faktycznego przyjazdu TIR-a trasy od awizacji (s). */
function truckOffset(rng: Rng, config: OutboundConfig): number {
  const roll = rng.next();
  if (roll < config.truckEarlyShare) return -rng.int(config.truckEarlyMinutes[0], config.truckEarlyMinutes[1]) * 60;
  if (roll < config.truckEarlyShare + config.truckLateShare) return rng.int(config.truckLateMinutes[0], config.truckLateMinutes[1]) * 60;
  return rng.int(-config.truckOnTimeMinutes, config.truckOnTimeMinutes) * 60;
}

/**
 * Jaka część „pełnego” obrotu z katalogu (`avgDailyCartons`, liczonego dla ok. 2 300 palet)
 * wychodzi naprawdę: tyle, ile przyjmujemy (TIR-y × średnia liczba palet).
 */
export function dailyDemandScale(inbound: InboundConfig = DEFAULT_INBOUND_CONFIG): number {
  const palletsIn = inbound.perDay * ((inbound.palletsMin + inbound.palletsMax) / 2);
  return palletsIn / DEFAULT_SKU_CONFIG.outboundPalletsPerDay;
}

/** SKU, które sklepy zamawiają: tylko z lokacją kompletacyjną, w stałej kolejności (determinizm). */
function orderableSkus(world: WorldState): Sku[] {
  const slotted = new Set<Id>();
  for (const l of Object.values(world.locations)) if (l.pickSku) slotted.add(l.pickSku.skuId);
  return Object.values(world.skus)
    .filter((s) => slotted.has(s.id))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Ile kartonów zamówi fala (prawdziwa ilość, nie prognoza). */
export function waveCartons(world: WorldState, kind: WaveKind, departDay: number): number {
  return world.contract!.baseCartons * dayVolume(world, departDay).factor * WAVE_SPECS[kind].share;
}

/**
 * Fala z kontraktu na dany dzień wyjazdów: trasy fali (stałe sklepy, wyjazd o stałej godzinie),
 * zamówienia sklepów i chwila puszczenia = spływ zamówień.
 */
export function generateWaveOrders(
  rng: Rng,
  world: WorldState,
  kind: WaveKind,
  departDay: number,
  config: OutboundConfig = DEFAULT_OUTBOUND_CONFIG,
): { wave: Wave; routes: Route[]; orders: Order[] } {
  const contract = world.contract!;
  const skus = orderableSkus(world);
  const dayStart = (departDay - 1) * SECONDS_PER_DAY;
  const planned: ContractRoute[] = contract.routes.filter((r) => r.wave === kind);
  const stores = planned.reduce((s, r) => s + r.stores.length, 0);
  const perStore = waveCartons(world, kind, departDay) / Math.max(1, stores);
  const weightSum = skus.reduce((sum, sku) => sum + sku.avgDailyCartons, 0);

  const wave: Wave = {
    id: `FA-${String(world.nextWaveNo++).padStart(4, '0')}`,
    routeIds: [],
    releaseAt: waveOrdersAt(kind, departDay),
    status: 'planned',
    kind,
    departDay,
  };
  const routes: Route[] = [];
  const orders: Order[] = [];
  for (const cr of planned) {
    const lines = cr.stores.map(() => storeLines(rng, skus, perStore * (0.7 + 0.6 * rng.next()), weightSum, config));
    const d = fitTrailer(world, { stores: [...cr.stores], lines });
    const cutoff: SimTime = dayStart + cr.departSecond;
    const route: Route = {
      id: `TR-${String(world.nextRouteNo++).padStart(4, '0')}`,
      name: cr.name,
      contractKey: cr.key,
      waveId: wave.id,
      dockId: null,
      cutoff,
      stopOrder: [...d.stores],
      orderIds: [],
      status: 'planned',
      departedAt: null,
      truckEta: cutoff - OUTBOUND_TRUCK_BEFORE_CUTOFF_S + truckOffset(rng, config),
      truckArrivedAt: null,
    };
    d.stores.forEach((store, k) => {
      const order: Order = {
        id: `ZS-${String(world.nextOrderNo++).padStart(5, '0')}`,
        storeId: store,
        routeId: route.id,
        lines: d.lines[k],
        status: 'new',
      };
      orders.push(order);
      route.orderIds.push(order.id);
    });
    wave.routeIds.push(route.id);
    routes.push(route);
  }
  return { wave, routes, orders };
}

/**
 * Ile palet najwyżej planujemy na trasę: naczepa mieści 33, a zapas jest na dobrania (osobne
 * palety) i na różnice między szacunkiem a podziałem przy kompletacji.
 */
export const ROUTE_MAX_PALLETS = 30;

/**
 * Trasa ma się zmieścić w jednej naczepie (jak u dyspozytora transportu): szacujemy palety
 * sklepów tak, jak WMS podzieli kompletację, i gdy jest ich za dużo, ostatnie sklepy wypadają
 * z planu dnia (zostaje co najmniej jeden).
 */
function fitTrailer<T extends { stores: string[]; lines: OrderLine[][] }>(world: WorldState, d: T): T {
  const pallets = d.lines.map((lines) => planPickPallets(world, lines.map((l) => ({ skuId: l.skuId, cartons: l.cartons }))).length);
  let n = d.stores.length;
  let sum = pallets.reduce((a, b) => a + b, 0);
  while (n > 1 && sum > ROUTE_MAX_PALLETS) sum -= pallets[--n];
  return n === d.stores.length ? d : { ...d, stores: d.stores.slice(0, n), lines: d.lines.slice(0, n) };
}

/**
 * Linie zamówienia sklepu. Każdy towar ma średnie zamówienie sklepu na falę: udział towaru
 * w obrocie całego katalogu razy budżet sklepu. Szybki towar (średnio co najmniej
 * `fullPalletFrom` palety) sklep zamawia pełnymi paletami – rzadziej, ale całą; reszta idzie
 * kartonami, a wolny ogon po `minLineCartons` kartonów, nie w każdej fali. Zaokrąglenia losowe,
 * więc średnio każdy towar schodzi tak, jak w katalogu.
 */
function storeLines(rng: Rng, skus: Sku[], budget: number, weightSum: number, config: OutboundConfig): OrderLine[] {
  const lines: OrderLine[] = [];
  const roundRandom = (x: number) => Math.floor(x) + (rng.next() < x - Math.floor(x) ? 1 : 0);
  for (const sku of skus) {
    const mean = (budget * sku.avgDailyCartons) / weightSum;
    const perPallet = cartonsPerPallet(sku);
    let cartons: number;
    if (mean >= config.fullPalletFrom * perPallet) cartons = roundRandom(mean / perPallet) * perPallet;
    else if (mean >= config.minLineCartons) cartons = roundRandom(mean);
    else cartons = rng.next() < mean / config.minLineCartons ? config.minLineCartons : 0;
    if (cartons > 0) lines.push({ skuId: sku.id, cartons, picked: 0, short: 0, missing: 0 });
  }
  return lines;
}
