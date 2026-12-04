// Wysyłki: plan doby (zamówienia, trasy, fale), puszczanie fal, przydział doków WZ
// i pól odkładczych, odjazd trasy. Cut-off to godzina planowana, nie twardy koniec: TIR trasy
// (systems/yard.ts) stoi pod dokiem, aż wszystko będzie skompletowane, i odjeżdża także po
// cut-off (spóźnienie liczy się do kar w etapie 9). Automat nie wypuszcza spóźnionego TIR-a –
// robi to gracz („Odjazd teraz”): TIR jedzie z tym, co ma, a reszta to brak.
//
// Załadunek: gdy TIR stoi pod dokiem, paleciaki z rolą „załadunek” wożą palety z pola trasy
// na naczepę – w kolejności odwrotnej do rozwożenia (ostatni sklep pierwszy, w głąb naczepy).
// Palety następnego sklepu jadą dopiero wtedy, gdy poprzedni jest skompletowany i cały
// załadowany – kolejności nie łamiemy. Paleta jest gotowa, gdy kompletator skończy ją owijać.
// Jak przy rozładunku: jeden paleciak na TIR-a. Automat przypina wolnego paleciaka do TIR-a,
// który ma palety do załadunku, a gdy gotowych palet nie ma, paleciak wraca do puli.

import { manned } from './staff';
import { onBreakLabel, stopChecking } from './inbound';
import type { ChangeTracker, System } from '../engine';
import { bookDemurrage, bookRoute } from '../economy/ledger';
import type { Id, Order, Pallet, PickStop, Route, Task, Wave, WorldState } from '../model/types';
import type { Rng } from '../rng';
import { GAME_START_TIME, readClock } from '../time';
import { dayVolume, FORECAST_DAYS, isShippingDay, WAVE_KINDS, waveFirstDeparture, waveOrdersAt } from '../worldgen/contract';
import { DEFAULT_OUTBOUND_CONFIG, generateWaveOrders, OUTBOUND_TRUCK_BEFORE_CUTOFF_S, type OutboundConfig } from '../worldgen/orders';
import { allocateLine, allocateOrder, freeStock, noStockOf } from '../wms/allocation';
import { cartonLoad, chooseFieldSpot, fieldSpots, MAX_LOAD_HEIGHT_CM, MAX_LOAD_WEIGHT_KG, planPickPallets } from '../wms/picking';
import { cartonsPerPallet } from '../worldgen/skus';
import { pickFacesOf, pickLocationOf } from '../wms/putaway';
import { cancelTask, createMoveTask, createPickChain, isActive, palletInTask } from './tasks';
import { splitLegs } from '../wms/pickZones';
import { freeOutboundDocks, freeOutboundFields, sendOutboundTruckAway, type CommandResult } from './yard';
import { doesTask } from '../wms/roles';
import { enqueuePaperwork, paperworkSeconds, tickPaperwork } from './paperwork';

/** Po ilu godzinach od odjazdu trasa (z zamówieniami i falą) znika z pamięci gry. */
const FORGET_AFTER_SECONDS = 12 * 3600;

export function createOutboundSystem(config: OutboundConfig = DEFAULT_OUTBOUND_CONFIG): System {
  // Trasy, o których już powiedzieliśmy graczowi, że czekają na dok albo mają pełne pole.
  const warnedNoDock = new Set<Id>();
  const warnedFieldFull = new Set<Id>();
  const warnedTrailerFull = new Set<Id>();
  // Paleciaki z robotą w poprzednim kroku – żeby powiedzieć graczowi, który właśnie się zwolnił.
  const busyPts = new Set<Id>();

  return (world, ctx) => {
    planWaves(world, ctx.rng, config);
    // Fale ze spływem przed startem gry puścił poprzedni kierownik – w trybie ręcznym też ruszają.
    for (const w of sortedWaves(world)) {
      if (w.status !== 'planned' || w.releaseAt > world.time) continue;
      if (world.waveMode === 'auto' || w.releaseAt < GAME_START_TIME) releaseWave(world, w.id, ctx.changes);
    }
    if (world.waveMode === 'onTime') releaseOnTime(world, ctx.changes);
    assignFields(world, ctx.changes, warnedNoDock);
    const active = activeTasksByOrder(world);
    const topUp = world.time % TOP_UP_EVERY_SECONDS === 0;
    // Wolny stan do dokładania alokacji liniom z brakiem (towar mógł przyjść z dostawą).
    const free = topUp ? freeStock(world) : null;
    for (const r of sortedRoutes(world)) {
      if (r.status !== 'released' || r.paperwork || r.loadDone) continue;
      if (free) reallocate(world, r, free);
      if (!r.fieldId) continue;
      createPickTasks(world, r, active, ctx.changes, warnedFieldFull);
      if (topUp) topUpShorts(world, r, active, ctx.changes);
      updateOrderStatuses(world, r, active);
    }
    // Biuro robi dokumenty z początku kolejki (WZ tras i PZ dostaw); gotowe – TIR odjeżdża.
    for (const id of tickPaperwork(world, ctx.dt)) {
      const r = world.routes[id];
      if (r) {
        departRoute(world, r, ctx.changes);
        sendOutboundTruckAway(world, r);
        continue;
      }
      const a = world.appointments[id];
      if (a && a.departAt === null) a.departAt = world.time; // PZ gotowe – plac wypuszcza TIR-a
    }
    const loads = loadTasksByRoute(world);
    for (const r of sortedRoutes(world)) {
      if (r.status !== 'released' || r.truck?.stage !== 'docked' || r.paperwork || r.loadDone) continue;
      const loading = loads.get(r.id) ?? [];
      if (!r.departRequested) createLoadTasks(world, r, active, loading, ctx.changes, warnedTrailerFull);
      // Załadunek skończony, gdy wszystko skompletowane i załadowane. Na „Odjazd teraz” kierowca
      // czeka tylko na palety właśnie wiezione (na pole albo na naczepę); reszta przepada.
      const busy = loading.some((t) => t.status === 'inProgress');
      const done = loading.length === 0 && routeComplete(world, r, active);
      // Pełna naczepa, a na polu zostały palety: więcej nie wejdzie, więc TIR jedzie z tym, co ma
      // (reszta to brak) – trasa nie może stać pod dokiem w nieskończoność.
      const go = r.departRequested ? !busy && !hasPickInProgress(r, active) : done && (fieldEmpty(world, r) || trailerFull(world, r));
      if (!go) continue;
      for (const t of loading) cancelTask(world, t, ctx.changes);
      // Niezaczęta kompletacja przepada od razu – nikt już jej nie bierze w czasie dokumentów.
      cancelOpenPicks(world, r, ctx.changes);
      r.loadedAt = world.time;
      if (world.manual?.paperwork) {
        // Biuro ręcznie (etap 10a): TIR stoi pod dokiem, aż gracz zleci dokumenty WZ.
        r.loadDone = true;
        ctx.changes.notice(`Trasa ${r.id} (${r.name}) załadowana – czeka na dokumenty WZ.`);
      } else enqueuePaperwork(world, r.id, paperworkSeconds(r));
    }
    releaseFields(world);
    assignLoaders(world, loadTasksByRoute(world));
    if (world.manual?.palletTrucks) noticeFreedPalletTrucks(world, busyPts, ctx.changes);
    for (const w of Object.values(world.waves)) {
      if (w.status === 'released' && w.routeIds.every((id) => world.routes[id]?.status !== 'released')) w.status = 'done';
    }
    forgetOld(world);
  };
}

/**
 * Fala, której pierwszy wyjazd jest bliżej niż to od spływu, jest pomijana – nie da się jej zrobić.
 * W zwykłym rytmie od spływu do wyjazdu mija 7–13 h, więc dotyczy to tylko startu gry
 * (poniedziałek 6:00 – fala poranna z wyjazdami 3–6 już wyjechała).
 */
const MIN_WAVE_LEAD_S = 3 * 3600;

/**
 * Spływ zamówień z kontraktu: o godzinie spływu fala dostaje trasy i zamówienia (automat puszcza ją
 * od razu, w trybie ręcznym czeka na gracza). Patrzymy na wyjazdy dziś i jutro; w niedzielę nie
 * ma wyjazdów. Fale, których nie da się już zdążyć (start gry), są pomijane.
 */
export function planWaves(world: WorldState, rng: Rng, config: OutboundConfig = DEFAULT_OUTBOUND_CONFIG): void {
  if (!world.contract) return;
  const today = readClock(world.time).day;
  const planned = (world.plannedWaves ??= []);
  dayVolume(world, today + FORECAST_DAYS); // prognoza klienta na tydzień do przodu
  for (const departDay of [today, today + 1]) {
    if (!isShippingDay(departDay)) continue;
    for (const kind of WAVE_KINDS) {
      const key = `${departDay}:${kind}`;
      if (planned.includes(key) || waveOrdersAt(kind, departDay) > world.time) continue;
      planned.push(key);
      if (waveFirstDeparture(kind, departDay) < world.time + MIN_WAVE_LEAD_S) continue;
      const { wave, routes, orders } = generateWaveOrders(rng, world, kind, departDay, config);
      world.waves[wave.id] = wave;
      for (const r of routes) world.routes[r.id] = r;
      for (const o of orders) world.orders[o.id] = o;
    }
  }
  // Starsze klucze nie są już potrzebne (sprawdzamy tylko dziś i jutro).
  world.plannedWaves = planned.filter((k) => Number(k.split(':')[0]) >= today);
}

const byId = <T extends { id: Id }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function sortedWaves(world: WorldState): Wave[] {
  return Object.values(world.waves).sort((a, b) => a.releaseAt - b.releaseAt || byId(a, b));
}

function sortedRoutes(world: WorldState): Route[] {
  return Object.values(world.routes).sort((a, b) => a.cutoff - b.cutoff || byId(a, b));
}

/**
 * Puszcza falę do kompletacji: jej trasy, które jeszcze czekają (część mogła zostać puszczona
 * wcześniej, pojedynczo), i ich zamówienia przechodzą w stan „puszczone”.
 * Gracz może to zrobić także w trybie automatycznym – wcześniej niż automat.
 */
export function releaseWave(world: WorldState, waveId: Id, changes: ChangeTracker): CommandResult {
  const wave = world.waves[waveId];
  if (!wave) return { ok: false, reason: 'Nie ma takiej fali.' };
  if (wave.status !== 'planned') return { ok: false, reason: `Fala ${wave.id} jest już puszczona.` };
  wave.status = 'released';
  releaseRoutes(world, wave.routeIds.map((id) => world.routes[id]).filter((r): r is Route => !!r && r.status === 'planned'), changes);
  return { ok: true };
}

/**
 * Puszcza jedną trasę bez reszty fali (np. pilną albo żeby zająć wolnych kompletatorów).
 * Towar rezerwuje się teraz – przed trasami fali, które jeszcze czekają. Gdy puszczone są już
 * wszystkie trasy fali, fala też jest puszczona.
 */
export function releaseRoute(world: WorldState, routeId: Id, changes: ChangeTracker): CommandResult {
  const route = world.routes[routeId];
  if (!route) return { ok: false, reason: 'Nie ma takiej trasy.' };
  if (route.status !== 'planned') return { ok: false, reason: `Trasa ${route.id} jest już puszczona.` };
  releaseRoutes(world, [route], changes);
  const wave = world.waves[route.waveId];
  if (wave?.status === 'planned' && wave.routeIds.every((id) => world.routes[id]?.status !== 'planned')) wave.status = 'released';
  return { ok: true };
}

/** Trasy i ich zamówienia w stan „puszczone”; alokacja stanu od najwcześniejszego cut-off, przydział doków. */
function releaseRoutes(world: WorldState, routes: Route[], changes: ChangeTracker): void {
  const free = freeStock(world);
  for (const route of [...routes].sort((a, b) => a.cutoff - b.cutoff || byId(a, b))) {
    route.status = 'released';
    for (const orderId of route.orderIds) {
      const order = world.orders[orderId];
      if (!order) continue;
      if (order.status === 'new') order.status = 'released';
      allocateOrder(order, free);
    }
  }
  assignFields(world, changes, new Set());
}

/**
 * Wstrzymuje albo wznawia kompletację puszczonej trasy. Wstrzymana: kompletatorzy nie biorą
 * niezaczętych palet (ani reach trucki pełnych palet producenta), a palety już zaczęte – także
 * stojące na P&D między podstrefami – jadą do końca. Trasa i tak odjeżdża o cut-off.
 */
export function setRoutePaused(world: WorldState, routeId: Id, paused: boolean): CommandResult {
  const route = world.routes[routeId];
  if (!route) return { ok: false, reason: 'Nie ma takiej trasy.' };
  if (route.status !== 'released') return { ok: false, reason: `Trasa ${route.id} nie jest w kompletacji.` };
  route.paused = paused || undefined;
  return { ok: true };
}

/** Czy zadanie czeka, bo jego trasa jest wstrzymana (tylko niezaczęte palety). */
export function heldByRoutePause(world: WorldState, task: Task): boolean {
  if (!task.orderId) return false;
  if (task.type !== 'fullPallet' && !(task.type === 'pick' && !task.palletId)) return false;
  const order = world.orders[task.orderId];
  return !!(order && world.routes[order.routeId]?.paused);
}

/**
 * „Odjazd teraz” (kierownik podpisuje papiery): TIR trasy, który stoi pod dokiem, odjeżdża
 * z tym, co ma – po palecie, którą kompletator właśnie wiezie na pole.
 */
export function departNow(world: WorldState, routeId: Id): CommandResult {
  const route = world.routes[routeId];
  if (!route) return { ok: false, reason: 'Nie ma takiej trasy.' };
  if (route.status !== 'released') return { ok: false, reason: `Trasa ${route.id} nie czeka na odjazd.` };
  if (route.truck?.stage !== 'docked') return { ok: false, reason: `TIR trasy ${route.id} nie stoi jeszcze pod dokiem.` };
  if (route.paperwork || route.loadDone) return { ok: false, reason: `Trasa ${route.id} jest już załadowana.` };
  route.departRequested = true;
  return { ok: true };
}

/**
 * Gracz podstawia trasę pod wskazany wolny dok WZ: trasa bez doku (puszczona albo z TIR-em
 * czekającym na parkingu lub na zewnątrz). TIR z parkingu jedzie od razu, z zewnątrz jest wzywany.
 */
export function assignRouteDock(world: WorldState, routeId: Id, dockId: Id): CommandResult {
  const route = world.routes[routeId];
  if (!route) return { ok: false, reason: 'Nie ma takiej trasy.' };
  if (route.status === 'departed') return { ok: false, reason: `Trasa ${route.id} już odjechała.` };
  if (route.dockId) return { ok: false, reason: `Trasa ${route.id} ma już dok ${route.dockId}.` };
  if (!world.layout.docks.some((d) => d.id === dockId && d.kind === 'outbound')) return { ok: false, reason: `Nie ma doku wysyłek ${dockId}.` };
  if (!freeOutboundDocks(world).includes(dockId)) return { ok: false, reason: `Dok ${dockId} jest zajęty.` };
  route.dockId = dockId;
  return { ok: true };
}

export function setWaveMode(world: WorldState, mode: WorldState['waveMode']): void {
  world.waveMode = mode;
}

/** Tryb „na czas”: domyślnie najwyżej tyle tras naraz w kompletacji (pomiar 3.12: 12 lepsze niż 20 i 28). */
export const DEFAULT_PICK_AHEAD = 12;
export const MAX_PICK_AHEAD = 48;

export function setPickAhead(world: WorldState, routes: number): void {
  world.pickAhead = Math.max(1, Math.min(MAX_PICK_AHEAD, Math.round(routes)));
}

/**
 * Trasa w kompletacji (do limitu „na czas”): puszczona, bez dokumentów i z zamówieniem, które
 * jeszcze nie jest skompletowane. Wstrzymana też się liczy – gracz ją tylko zatrzymał.
 */
export function inPicking(world: WorldState, route: Route): boolean {
  if (route.status !== 'released' || route.paperwork || route.loadDone) return false;
  return route.orderIds.some((id) => {
    const st = world.orders[id]?.status;
    return st === 'new' || st === 'released' || st === 'picking';
  });
}

/**
 * „Na czas” (4.12): po spływie zamówień trasy nie idą do kompletacji całą falą – WMS wpuszcza je
 * według cut-off, gdy w kompletacji jest mniej niż pickAhead tras. Trasa skompletowana zwalnia
 * miejsce następnej. Gracz może wpuścić trasę od razu („Puść teraz”) – ponad limit.
 */
function releaseOnTime(world: WorldState, changes: ChangeTracker): void {
  const limit = world.pickAhead ?? DEFAULT_PICK_AHEAD;
  const routes = sortedRoutes(world);
  let room = limit - routes.filter((r) => inPicking(world, r)).length;
  if (room <= 0) return;
  const next: Route[] = [];
  for (const r of routes) {
    if (room <= 0) break;
    if (r.status !== 'planned') continue;
    const wave = world.waves[r.waveId];
    if (!wave || wave.releaseAt > world.time) continue; // zamówienia jeszcze nie spłynęły
    next.push(r);
    room--;
  }
  if (next.length === 0) return;
  releaseRoutes(world, next, changes);
  for (const id of new Set(next.map((r) => r.waveId))) {
    const wave = world.waves[id];
    if (wave?.status === 'planned' && wave.routeIds.every((rid) => world.routes[rid]?.status !== 'planned')) wave.status = 'released';
  }
}

/**
 * Pola odkładcze (3.12, W1): puszczona trasa bez pola dostaje wolne pole – najpierw najbliższy
 * cut-off. Najpierw pole przed bramą, pod którą już stoi jej TIR, potem pola przed bramami (od
 * najniższego numeru), a gdy wszystkie zajęte – bufor wysyłkowy. Bramę dla TIR-a przydziela plac
 * (yard.chooseOutboundDock), osobno: pole przed bramą może należeć do innej trasy niż TIR pod nią.
 */
function assignFields(world: WorldState, changes: ChangeTracker, warned: Set<Id>): void {
  const waiting = sortedRoutes(world).filter((r) => !r.fieldId && r.status === 'released');
  if (waiting.length === 0) return;
  const free = freeOutboundFields(world);
  for (const route of waiting) {
    const own = route.dockId ? free.indexOf(route.dockId) : -1; // pole przed bramą WZ-03 ma id "WZ-03"
    const field = own >= 0 ? free.splice(own, 1)[0] : free.shift();
    if (field) {
      route.fieldId = field;
      warned.delete(route.id);
    } else if (!warned.has(route.id)) {
      warned.add(route.id);
      changes.notice(`Trasa ${route.id} (${route.name}) czeka na wolne pole odkładcze.`);
    }
  }
}

// --- kompletacja ---

/**
 * Co ile sekund WMS przegląda braki: dokłada alokację liniom bez towaru i zleca dobranie tego,
 * czego zabrakło na półce, a już jest. Uzupełnienie po braku jedzie od razu (pilne), więc
 * dobranie rusza zaraz po nim – nie trzeba czekać długo.
 */
const TOP_UP_EVERY_SECONDS = 120;

/** Priorytet kompletacji: wcześniejszy cut-off = wyższy priorytet. */
const pickPriority = (route: Route) => -Math.floor(route.cutoff / 60);

/** Aktywne zadania kompletacji według zamówienia (raz na krok, zamiast przeglądać wszystkie zadania dla każdego zamówienia). */
function activeTasksByOrder(world: WorldState): Map<Id, Task[]> {
  const map = new Map<Id, Task[]>();
  for (const t of Object.values(world.tasks)) {
    if ((t.type !== 'pick' && t.type !== 'fullPallet') || !t.orderId || !isActive(t)) continue;
    if (!map.has(t.orderId)) map.set(t.orderId, []);
    map.get(t.orderId)!.push(t);
  }
  return map;
}

/**
 * Zamówienia puszczonej trasy, które jeszcze nie mają planu, dostają zadania: linie na pełną
 * paletę producenta – reach truck wiezie ją z rezerwy prosto na pole; reszta – kompletacja,
 * po jednym zadaniu na paletę wysyłkową. Planujemy tylko zaalokowane kartony (brak w magazynie
 * zostaje brakiem). Każde zadanie ma zarezerwowane miejsce na polu trasy; gdy miejsc nie
 * starczy na całe zamówienie, czeka ono w całości (bez połowicznego planu).
 */
function createPickTasks(world: WorldState, route: Route, active: Map<Id, Task[]>, changes: ChangeTracker, warned: Set<Id>): void {
  for (const orderId of route.orderIds) {
    const order = world.orders[orderId];
    if (!order || order.status !== 'released') continue;
    if (order.lines.some((l) => l.allocated === undefined)) allocateOrder(order, freeStock(world));
    const full = fullPallets(world, order);
    const fullCartons = new Map<Id, number>();
    for (const f of full) fullCartons.set(f.skuId, (fullCartons.get(f.skuId) ?? 0) + f.cartons);
    const toPick = order.lines.map((l) => ({ skuId: l.skuId, cartons: (l.allocated ?? 0) - (fullCartons.get(l.skuId) ?? 0) }));
    const pallets = planPickPallets(world, toPick);
    const spots = fieldSpots(world, route.fieldId!).filter((l) => l.palletIds.length === 0 && !l.reservedByTaskId && !l.blocked);
    if (spots.length < pallets.length + full.length) {
      if (!warned.has(route.id)) {
        warned.add(route.id);
        changes.notice(`Pole odkładcze trasy ${route.id} jest pełne – kompletacja czeka na miejsce.`);
      }
      return; // to i dalsze zamówienia poczekają (spróbujemy w kolejnym kroku)
    }
    const add = (task: Task) => {
      if (!active.has(order.id)) active.set(order.id, []);
      active.get(order.id)!.push(task);
    };
    for (const f of full) {
      const result = createMoveTask(world, f.palletId, spots.shift()!.id, changes, {
        type: 'fullPallet',
        priority: FULL_PALLET_PRIORITY,
        orderId: order.id,
      });
      if (result.ok) add(result.task);
    }
    for (const stops of pallets) {
      const result = createPickChain(world, order.id, stops, spots.shift()!.id, changes, { priority: pickPriority(route) });
      if (result.ok) add(result.task);
    }
    order.status = 'picking';
  }
}

/** Priorytet pełnej palety dla reach trucka: jak uzupełnienie – bez niej trasa pojedzie niepełna. */
const FULL_PALLET_PRIORITY = 3;

/**
 * Linie na pełną paletę producenta: zaalokowane co najmniej tyle, ile ma pełna paleta, i jest
 * w rezerwie pełna paleta tego towaru bez zadania (najkrótsza data). Tyle palet, ile pełnych
 * palet mieści się w alokacji; czego w rezerwie zabraknie, idzie kompletacją.
 */
function fullPallets(world: WorldState, order: Order): { skuId: Id; palletId: Id; cartons: number }[] {
  const out: { skuId: Id; palletId: Id; cartons: number }[] = [];
  const wanted = order.lines.filter((l) => {
    const sku = world.skus[l.skuId];
    return sku && (l.allocated ?? 0) >= cartonsPerPallet(sku);
  });
  if (wanted.length === 0) return out;
  const skus = new Set(wanted.map((l) => l.skuId));
  const candidates = new Map<Id, Pallet[]>();
  for (const p of Object.values(world.pallets)) {
    if (!p.skuId || !skus.has(p.skuId) || p.status !== 'stored' || !p.locationId) continue;
    if (world.locations[p.locationId]?.type !== 'reserve') continue;
    const size = p.lines.reduce((s, l) => s + l.cartons, 0);
    if (size !== cartonsPerPallet(world.skus[p.skuId]) || palletInTask(world, p.id)) continue;
    if (!candidates.has(p.skuId)) candidates.set(p.skuId, []);
    candidates.get(p.skuId)!.push(p);
  }
  const bestBefore = (p: Pallet) => p.lines.reduce((m, l) => (l.bestBefore < m ? l.bestBefore : m), '9999-12-31');
  for (const l of wanted) {
    const list = (candidates.get(l.skuId) ?? []).sort((a, b) =>
      bestBefore(a) < bestBefore(b) ? -1 : bestBefore(a) > bestBefore(b) ? 1 : a.id < b.id ? -1 : 1,
    );
    const perPallet = cartonsPerPallet(world.skus[l.skuId]);
    for (let n = Math.floor((l.allocated ?? 0) / perPallet); n > 0; n--) {
      const p = list.shift();
      if (!p) break;
      out.push({ skuId: l.skuId, palletId: p.id, cartons: perPallet });
    }
  }
  return out;
}

/**
 * Linie z brakiem w magazynie dostają alokację z towaru, który doszedł (np. z dostawy).
 * Zamówienie już w kompletacji: dołożone kartony idą do dobrania.
 */
function reallocate(world: WorldState, route: Route, free: Map<Id, number>): void {
  for (const orderId of route.orderIds) {
    const order = world.orders[orderId];
    if (!order || (order.status !== 'released' && order.status !== 'picking')) continue;
    for (const l of order.lines) {
      if (l.allocated === undefined || l.allocated >= l.cartons) continue;
      const added = allocateLine(l, free);
      if (order.status === 'picking') l.short += added;
    }
  }
}

/**
 * Kartony stojące na lokacji kompletacyjnej, pomniejszone o te, które zabiorą już zaplanowane,
 * niezaczęte kompletacje tras o tym samym albo wcześniejszym cut-off. Kompletacje tras, które
 * wyjeżdżają później, nie blokują towaru – pierwszeństwo ma wcześniejszy wyjazd (inaczej fala
 * poranna na jutro, puszczona o 14:00, „zaklepywała” półkę przed dobraniem trasy wyjeżdżającej dziś).
 */
function freeCartons(world: WorldState, locId: Id, skuId: Id, cutoff: number): number {
  // Towar może mieć kilka sąsiednich miejsc w gnieździe – liczymy je razem.
  const faces = pickFacesOf(world, skuId);
  const ids = new Set(faces.length ? faces.map((f) => f.id) : [locId]);
  let n = 0;
  for (const id of ids) for (const pid of world.locations[id]?.palletIds ?? []) for (const l of world.pallets[pid]?.lines ?? []) if (l.skuId === skuId) n += l.cartons;
  for (const t of Object.values(world.tasks)) {
    if (t.type !== 'pick' || t.status !== 'open') continue;
    const route = t.orderId ? world.routes[world.orders[t.orderId]?.routeId ?? ''] : undefined;
    if (route && route.cutoff > cutoff) continue;
    for (const p of [...(t.picks ?? []), ...(t.legs ?? []).flatMap((l) => l.picks)]) if (ids.has(p.locationId)) n -= p.cartons;
  }
  return n;
}

/**
 * Dobranie: brakujące kartony (short), dla których na lokacji jest już towar, wracają do kompletacji.
 * Najpierw dopisujemy je do niezaczętego zadania tego zamówienia (jeśli wszystko zmieści się na palecie),
 * a gdy takiego nie ma – zlecamy osobne, małe zadanie dobrania.
 */
function topUpShorts(world: WorldState, route: Route, active: Map<Id, Task[]>, changes: ChangeTracker): void {
  for (const orderId of route.orderIds) {
    const order = world.orders[orderId];
    if (!order || order.status !== 'picking') continue;
    // Dobieramy tyle, ile jest teraz na półce (reszta przy kolejnym przeglądzie): przy szybko
    // rotującym towarze kilka sklepów czeka naraz, a nowa paleta wejdzie na półkę dopiero,
    // gdy coś z niej zejdzie – czekanie na cały brak blokowałoby i dobranie, i uzupełnienie.
    const extra: { skuId: Id; cartons: number }[] = [];
    for (const l of order.lines) {
      if (l.short === 0) continue;
      const loc = pickLocationOf(world, l.skuId);
      const take = loc ? Math.min(l.short, freeCartons(world, loc.id, l.skuId, route.cutoff)) : 0;
      if (take > 0) extra.push({ skuId: l.skuId, cartons: take });
    }
    if (extra.length === 0) continue;

    // Dopisujemy do niezaczętej palety (pierwsza część jeszcze bez palety) – plan części od nowa.
    const open = (active.get(order.id) ?? []).find((t) => t.type === 'pick' && t.status === 'open' && !t.palletId);
    if (open) {
      const merged = planPickPallets(world, [...open.picks!, ...(open.legs ?? []).flatMap((l) => l.picks), ...extra]);
      if (merged.length === 1) {
        const parts = splitLegs(world, merged[0]);
        open.picks = parts[0].picks;
        open.subzone = parts[0].subzone;
        if (parts.length > 1) {
          open.legs = parts.slice(1);
          delete open.toLocationId;
        } else {
          delete open.legs;
          open.toLocationId = open.fieldSpotId ?? open.toLocationId;
        }
        for (const e of extra) {
          const line = order.lines.find((l) => l.skuId === e.skuId);
          if (line) line.short -= e.cartons;
        }
        continue;
      }
    }
    for (const stops of planPickPallets(world, extra)) {
      // Najpierw na paletę tego sklepu, która stoi na polu i ma miejsce – osobna mała paleta
      // to dodatkowe miejsce na naczepie (kilka dobrań i trasa się nie mieści).
      const into = mergeTarget(world, route, order.id, stops);
      const spot = into ? world.locations[into.locationId!] : chooseFieldSpot(world, route.fieldId!);
      if (!spot) return;
      const result = createPickChain(world, order.id, stops, spot.id, changes, {
        priority: pickPriority(route) + 1,
        ...(into ? { mergeIntoPalletId: into.id } : {}),
      });
      if (!result.ok) continue;
      result.task.topUp = true;
      if (!active.has(order.id)) active.set(order.id, []);
      active.get(order.id)!.push(result.task);
      for (const s of stops) {
        const line = order.lines.find((l) => l.skuId === s.skuId);
        if (line) line.short -= s.cartons;
      }
    }
  }
}

/**
 * Paleta sklepu na polu trasy, na którą zmieści się dobranie (wysokość i waga ładunku):
 * gotowa (nikt jej nie wiezie ani nie dokłada), zbudowana przy kompletacji (nie pełna paleta
 * producenta). Bierzemy najniższą – dobranie wyrównuje niepełne palety.
 */
function mergeTarget(world: WorldState, route: Route, orderId: Id, stops: PickStop[]): Pallet | null {
  if (!route.fieldId) return null;
  const extra = cartonLoad(world, stops);
  let best: Pallet | null = null;
  for (const spot of fieldSpots(world, route.fieldId)) {
    for (const id of spot.palletIds) {
      const p = world.pallets[id];
      if (!p || p.orderId !== orderId || p.skuId || palletInTask(world, p.id)) continue;
      const load = cartonLoad(world, p.lines);
      if (load.heightCm + extra.heightCm > MAX_LOAD_HEIGHT_CM + 1e-9 || load.weightKg + extra.weightKg > MAX_LOAD_WEIGHT_KG + 1e-9) continue;
      if (!best || p.heightCm < best.heightCm) best = p;
    }
  }
  return best;
}

/** Zamówienie jest skompletowane, gdy nie ma już zadań kompletacji ani braków do dobrania. */
function updateOrderStatuses(world: WorldState, route: Route, active: Map<Id, Task[]>): void {
  for (const orderId of route.orderIds) {
    const order = world.orders[orderId];
    if (!order || order.status !== 'picking') continue;
    if ((active.get(order.id) ?? []).length === 0 && order.lines.every((l) => l.short === 0)) order.status = 'picked';
  }
}

// --- załadunek ---

/** Priorytet załadunku: jak rozładunek – TIR stoi pod dokiem i czeka. */
const LOAD_PRIORITY = 2;

/** Aktywne zadania załadunku według trasy (po doku – naczepa ma adres doku). */
function loadTasksByRoute(world: WorldState): Map<Id, Task[]> {
  const routeByDock = new Map<Id, Id>();
  for (const r of Object.values(world.routes)) if (r.status === 'released' && r.dockId) routeByDock.set(r.dockId, r.id);
  const map = new Map<Id, Task[]>();
  for (const t of Object.values(world.tasks)) {
    if (t.type !== 'load' || !isActive(t) || !t.toLocationId) continue;
    const routeId = routeByDock.get(t.toLocationId);
    if (!routeId) continue;
    if (!map.has(routeId)) map.set(routeId, []);
    map.get(routeId)!.push(t);
  }
  return map;
}

/**
 * Załadowana trasa oddaje pole odkładcze, gdy jest puste i nikt na nie nic nie wiezie
 * (TIR może jeszcze czekać pod dokiem na dokumenty) – pole dostaje kolejna trasa (yard.freeOutboundDocks).
 */
function releaseFields(world: WorldState): void {
  for (const r of Object.values(world.routes)) {
    if (r.status !== 'released' || r.fieldReleased || r.loadedAt == null || !r.fieldId) continue;
    if (fieldSpots(world, r.fieldId).every((l) => l.palletIds.length === 0 && !l.reservedByTaskId)) r.fieldReleased = true;
  }
}

/** Pole trasy jest puste (wszystko na naczepie albo nic nie stoi). */
function fieldEmpty(world: WorldState, route: Route): boolean {
  return !route.fieldId || fieldSpots(world, route.fieldId).every((l) => l.palletIds.length === 0);
}

/** Naczepa trasy nie ma już ani jednego wolnego miejsca na paletę. */
function trailerFull(world: WorldState, route: Route): boolean {
  const trailer = route.dockId ? world.locations[route.dockId] : undefined;
  return !!trailer && trailer.palletIds.length >= (trailer.capacity ?? 1);
}

/** Zamówienie sklepu jest skompletowane: ma plan, nie ma zadań ani braków do dobrania. */
function orderComplete(world: WorldState, orderId: Id, active: Map<Id, Task[]>): boolean {
  const order = world.orders[orderId];
  return !order || ((order.status === 'picked' || order.status === 'shipped') && (active.get(orderId) ?? []).length === 0);
}

/**
 * Zadania załadunku dla bieżącego sklepu: ostatni na trasie pierwszy. Gotowe palety tego sklepu
 * z pola (owinięte – bez zadania) jadą na naczepę, ile się zmieści. Następny sklep rusza, gdy
 * ten jest skompletowany, a jego palety stoją już wszystkie na naczepie.
 */
function createLoadTasks(world: WorldState, route: Route, active: Map<Id, Task[]>, loading: Task[], changes: ChangeTracker, warned: Set<Id>): void {
  const trailer = route.dockId ? world.locations[route.dockId] : undefined;
  if (!trailer) return;
  const onField = new Map<Id, Pallet[]>(); // zamówienie → palety na polu
  for (const spot of route.fieldId ? fieldSpots(world, route.fieldId) : []) {
    for (const id of spot.palletIds) {
      const p = world.pallets[id];
      if (!p?.orderId) continue;
      if (!onField.has(p.orderId)) onField.set(p.orderId, []);
      onField.get(p.orderId)!.push(p);
    }
  }
  const loadingPallets = new Set(loading.map((t) => t.palletId));
  // Palety, które kompletator jeszcze owija (zadanie trwa), nie są gotowe.
  const busy = new Set<Id>();
  for (const list of active.values()) {
    for (const t of list) {
      if (t.palletId) busy.add(t.palletId);
      // Na tę paletę jedzie dobranie – zostaje na polu, aż kompletator dołoży kartony.
      if (t.mergeIntoPalletId) busy.add(t.mergeIntoPalletId);
    }
  }

  for (const store of [...route.stopOrder].reverse()) {
    const orderId = route.orderIds.find((id) => world.orders[id]?.storeId === store);
    if (!orderId) continue;
    const ready = (onField.get(orderId) ?? []).filter((p) => !loadingPallets.has(p.id) && !busy.has(p.id));
    let room = (trailer.capacity ?? 1) - trailer.palletIds.length - loading.length;
    for (const p of ready) {
      if (room <= 0) {
        if (!warned.has(route.id)) {
          warned.add(route.id);
          changes.notice(`Naczepa trasy ${route.id} (${route.name}) jest pełna – reszta palet zostaje na polu.`);
        }
        return;
      }
      const result = createMoveTask(world, p.id, trailer.id, changes, {
        type: 'load',
        priority: LOAD_PRIORITY,
        equipment: 'palletTruck',
        orderId,
        routeId: route.id,
      });
      if (result.ok) {
        loading.push(result.task);
        room--;
      }
    }
    // Ten sklep jeszcze nie skończony (kompletacja trwa albo palety jadą na naczepę) – następny czeka.
    const stillOnField = (onField.get(orderId) ?? []).length > 0;
    if (!orderComplete(world, orderId, active) || stillOnField) return;
  }
}

/**
 * Jeden paleciak na TIR-a: zostaje przy swoim TIR-ze do odjazdu (także gdy chwilowo nie ma co
 * ładować, bo kompletacja następnego sklepu trwa). Oddaje go tylko wtedy, gdy stoi bez pracy,
 * a inny TIR ma palety do załadunku i nie ma żadnego wolnego paleciaka. Wolny paleciak z rolą
 * „załadunek” dostaje TIR-a z czekającym załadunkiem – najpierw trasę o najwcześniejszym cut-off.
 */
function assignLoaders(world: WorldState, loads: Map<Id, Task[]>): void {
  const pts = Object.values(world.equipment)
    .filter((e) => e.type === 'palletTruck')
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const eq of pts) {
    if (!eq.assignedRouteId) continue;
    const r = world.routes[eq.assignedRouteId];
    if (!r || r.status !== 'released' || r.truck?.stage !== 'docked' || r.paperwork || r.loadDone || !doesTask(eq, 'load')) eq.assignedRouteId = null;
    // Bez człowieka (koniec zmiany bez zmiennika) paleciak oddaje TIR-a innemu.
    else if (!eq.taskId && !manned(world, eq)) eq.assignedRouteId = null;
  }
  if (world.manual?.palletTrucks) return; // paleciak dostaje TIR-a tylko na polecenie gracza
  const served = new Set(pts.flatMap((e) => (e.assignedRouteId ? [e.assignedRouteId] : [])));
  const waiting = sortedRoutes(world).filter((r) => !served.has(r.id) && (loads.get(r.id) ?? []).length > 0);
  const free = pts.filter((e) => !e.assignedRouteId && !e.assignedAppointmentId && !e.checkingAppointmentId && doesTask(e, 'load') && manned(world, e));
  // Brak wolnych: paleciak bez pracy przy swoim TIR-ze przechodzi do czekającego.
  for (const eq of pts) {
    if (free.length >= waiting.length) break;
    if (eq.assignedRouteId && !eq.taskId && (loads.get(eq.assignedRouteId) ?? []).length === 0) {
      eq.assignedRouteId = null;
      free.push(eq);
    }
  }
  for (const r of waiting) {
    const eq = free.shift();
    if (!eq) return;
    eq.assignedRouteId = r.id;
  }
}

/** Paleciak, który miał TIR-a (rozładunek, załadunek, kontrola), a teraz nie ma – gracz dostaje komunikat. */
function noticeFreedPalletTrucks(world: WorldState, busy: Set<Id>, changes: ChangeTracker): void {
  for (const e of Object.values(world.equipment)) {
    if (e.type !== 'palletTruck') continue;
    const now = !!(e.assignedAppointmentId || e.assignedRouteId || e.checkingAppointmentId);
    if (now) busy.add(e.id);
    else if (busy.delete(e.id)) changes.notice(`${e.id} skończył przy TIR-ze – wolny, czeka na polecenie.`);
  }
}

/**
 * „Załaduj”: gracz stawia paleciak przy TIR-ze trasy stojącym pod dokiem (zabiera mu inną robotę –
 * bieżącą paletę wózek dowiezie). W trybie ręcznym polecenie jest ważniejsze od roli z karty floty.
 */
export function startLoad(world: WorldState, routeId: Id, vehicleId: Id): CommandResult {
  const r = world.routes[routeId];
  if (!r) return { ok: false, reason: 'Nie ma takiej trasy.' };
  if (r.status !== 'released' || r.truck?.stage !== 'docked') return { ok: false, reason: `TIR trasy ${r.id} nie stoi pod dokiem albo trasa nie jest puszczona.` };
  if (r.paperwork || r.loadDone) return { ok: false, reason: `Trasa ${r.id} jest już załadowana.` };
  const eq = world.equipment[vehicleId];
  if (!eq || eq.type !== 'palletTruck') return { ok: false, reason: 'Ładuje paleciak – wskaż paleciak.' };
  if (!manned(world, eq)) return { ok: false, reason: `Na ${eq.id} nikt nie siedzi – posadź kogoś w zakładce „Ludzie”.` };
  if (!doesTask(eq, 'load')) {
    if (!world.manual?.palletTrucks) return { ok: false, reason: `${eq.id} nie robi załadunku – zmień jego role w karcie floty.` };
    eq.roles = [...(eq.roles ?? []), 'load'];
  }
  // Jeden paleciak na TIR-a trasy (2.12) – drugiego najpierw odwołaj.
  const other = Object.values(world.equipment).find((e) => e.id !== eq.id && e.type === 'palletTruck' && e.assignedRouteId === r.id);
  if (other) return { ok: false, reason: `TIR trasy ${r.id} ładuje już ${other.id}${onBreakLabel(world, other)}. Odwołaj go (✕), żeby dać innego.` };
  eq.assignedAppointmentId = null;
  stopChecking(eq);
  eq.assignedRouteId = r.id;
  return { ok: true };
}

/** Odwołanie paleciaka z załadunku (ponowny klik w jego przycisk): dowiezie paletę i schodzi z TIR-a. */
export function stopLoad(world: WorldState, routeId: Id, vehicleId: Id): CommandResult {
  const eq = world.equipment[vehicleId];
  if (!eq || eq.assignedRouteId !== routeId) return { ok: false, reason: `${vehicleId} nie ładuje trasy ${routeId}.` };
  eq.assignedRouteId = null;
  return { ok: true };
}

/** Czy na pole trasy jedzie właśnie paleta (kompletacja albo pełna paleta w toku). */
function hasPickInProgress(route: Route, active: Map<Id, Task[]>): boolean {
  return route.orderIds.some((id) => (active.get(id) ?? []).some((t) => t.status === 'inProgress'));
}

/**
 * Trasa skompletowana: każde zamówienie ma plan i nie ma już zadań ani braków do dobrania.
 * Brak, którego nikt nie dobierze, zatrzyma TIR-a – wtedy decyduje gracz („Odjazd teraz”).
 */
function routeComplete(world: WorldState, route: Route, active: Map<Id, Task[]>): boolean {
  return route.orderIds.every((id) => orderComplete(world, id, active));
}

/** Odjazd po dokumentach: palety z naczepy jadą, z pola wracają do „nie zebrano”, niezebrane kartony to braki. */
function departRoute(world: WorldState, route: Route, changes: ChangeTracker): void {
  cancelOpenPicks(world, route, changes);
  // Na naczepie – pojechało. Na polu (niezaładowane, np. po „Odjazd teraz”) – nie pojechało:
  // kartony wracają do „nie zebrano”, a paleta znika z pola (zwroty do magazynu – później).
  let pallets = 0;
  if (route.dockId) {
    const trailer = world.locations[route.dockId];
    if (trailer) {
      for (const id of trailer.palletIds) {
        delete world.pallets[id];
        changes.pallet(id);
        pallets++;
      }
      trailer.palletIds = [];
      changes.location(trailer.id);
    }
    // Oddane pole (fieldReleased) było puste i należy już do następnej trasy – jej palet nie ruszamy.
  }
  if (route.fieldId) {
    for (const spot of route.fieldReleased ? [] : fieldSpots(world, route.fieldId)) {
      if (spot.palletIds.length === 0) continue;
      for (const id of spot.palletIds) {
        const p = world.pallets[id];
        const order = p?.orderId ? world.orders[p.orderId] : undefined;
        for (const l of p?.lines ?? []) {
          const line = order?.lines.find((x) => x.skuId === l.skuId);
          if (line) line.picked = Math.max(0, line.picked - l.cartons);
        }
        delete world.pallets[id];
        changes.pallet(id);
      }
      spot.palletIds = [];
      changes.location(spot.id);
    }
  }
  route.loadedPallets = pallets;
  settleRoute(world, route, pallets, changes);
}

/** Niezaczęta kompletacja trasy przepada razem z rezerwacjami miejsc na polu. */
function cancelOpenPicks(world: WorldState, route: Route, changes: ChangeTracker): void {
  const orderIds = new Set(route.orderIds);
  for (const t of Object.values(world.tasks)) {
    if ((t.type === 'pick' || t.type === 'fullPallet') && t.orderId && orderIds.has(t.orderId) && t.status === 'open') {
      // Paleta w połowie (na P&D) nie pojedzie: jej kartony wracają do „nie zebrano”, paleta znika z P&D.
      const half = t.type === 'pick' && t.palletId ? world.pallets[t.palletId] : undefined;
      if (half?.locationId) {
        const order = world.orders[t.orderId];
        for (const l of half.lines) {
          const line = order?.lines.find((x) => x.skuId === l.skuId);
          if (line) line.picked = Math.max(0, line.picked - l.cartons);
        }
        const at = world.locations[half.locationId];
        if (at) {
          at.palletIds = at.palletIds.filter((id) => id !== half.id);
          changes.location(at.id);
        }
        delete world.pallets[half.id];
        changes.pallet(half.id);
      }
      const field = t.fieldSpotId ? world.locations[t.fieldSpotId] : undefined;
      if (field?.reservedByTaskId === t.id) {
        field.reservedByTaskId = null;
        changes.location(field.id);
      }
      cancelTask(world, t, changes);
    }
  }
}

/** Rozliczenie odjazdu: braki i ich przyczyny, status, spóźnienie, komunikat dla gracza. */
function settleRoute(world: WorldState, route: Route, pallets: number, changes: ChangeTracker): void {
  let ordered = 0;
  let picked = 0;
  const lost = { noStock: 0, shelf: 0, late: 0 };
  for (const orderId of route.orderIds) {
    const order = world.orders[orderId];
    if (!order) continue;
    for (const line of order.lines) {
      line.missing = Math.max(0, line.cartons - line.picked);
      // Przyczyny: najpierw brak w magazynie, potem brak na półce (czekało na dobranie), reszta – nie zdążyli.
      const noStock = Math.min(line.missing, noStockOf(line));
      const shelf = Math.min(line.missing - noStock, line.short);
      line.lost = { noStock, shelf, late: line.missing - noStock - shelf };
      line.short = 0;
      ordered += line.cartons;
      picked += line.picked;
      lost.noStock += line.lost.noStock;
      lost.shelf += line.lost.shelf;
      lost.late += line.lost.late;
    }
    order.status = 'shipped';
  }
  route.status = 'departed';
  route.departedAt = world.time;
  bookRoute(world, route, { pallets, ordered, shipped: picked, lost });
  const hours = bookDemurrage(world, route.cutoff - OUTBOUND_TRUCK_BEFORE_CUTOFF_S, route.truckArrivedAt);
  if (hours > 0) changes.notice(`Przestój TIR-a trasy ${route.id} (${route.name}): ${hours} h ponad czas wolny – kara od przewoźnika.`);
  const late = Math.floor((world.time - route.cutoff) / 60);
  const lateText = late > 0 ? ` ze spóźnieniem ${late} min` : '';
  if (picked < ordered) {
    changes.notice(`Trasa ${route.id} (${route.name}) odjechała niepełna${lateText}: ${picked} z ${ordered} kartonów, ${pallets} palet.`);
  } else if (late > 0) {
    changes.notice(`Trasa ${route.id} (${route.name}) odjechała${lateText}.`);
  }
}

/** Zapomina trasy, zamówienia i fale, które odjechały dawno (żeby stan gry nie rósł bez końca). */
function forgetOld(world: WorldState): void {
  for (const route of Object.values(world.routes)) {
    if (route.status !== 'departed' || route.departedAt === null || world.time - route.departedAt < FORGET_AFTER_SECONDS) continue;
    for (const orderId of route.orderIds) delete world.orders[orderId];
    delete world.routes[route.id];
  }
  for (const wave of Object.values(world.waves)) {
    if (wave.status === 'done' && wave.routeIds.every((id) => !world.routes[id])) delete world.waves[wave.id];
  }
}
