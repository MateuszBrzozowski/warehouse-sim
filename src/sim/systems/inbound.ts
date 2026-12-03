// Przyjęcie towaru po dobiciu TIR-a do rampy: czekanie na paleciak (każdy paleciak pracuje
// przy jednym TIR-ze, aż opróżni naczepę) → rozładunek paleciakiem na bufor
// → kontrola na stanowisku przy doku → rozlokowanie reach truckiem do rezerwy → dokumenty PZ.
// Plan dostaw na dobę też powstaje tutaj. Przyjazd, przydział doku i odjazd obsługuje plac
// (systems/yard.ts).
//
// Każdy krok WMS tworzy jako zadanie albo zmianę statusu awizacji. Kolejność podsystemów
// w workerze: plac → przyjęcia (tworzą zadania) → demo → wózki (wykonują).

import { manned, manualSeconds, operatorOf } from './staff';
import type { ChangeTracker, System } from '../engine';
import { bookInbound } from '../economy/ledger';
import type { Equipment, Id, InboundAppointment, Location, Pallet, SimTime, WorldState } from '../model/types';
import type { Rng } from '../rng';
import { addDays, dateAt, readClock, SECONDS_PER_DAY } from '../time';
import { generateDayAppointments, DEFAULT_INBOUND_CONFIG, MAX_TRUCKS_PER_HOUR, type InboundConfig } from '../worldgen/appointments';
import { cartonsPerPallet, palletHeightFor, palletWeightFor } from '../worldgen/skus';
import { makeSscc } from '../worldgen/sscc';
import { choosePutawayLocation } from '../wms/putaway';
import { doesTask } from '../wms/roles';
import { balancePutawayTrucks, releasePutawayTrucks } from './putawayManual';
import { cancelTask, createMoveTask, palletsInActiveTasks } from './tasks';
import type { CommandResult } from './yard';

/** Kontrola jednej palety: skan SSCC, porównanie z awizem, data ważności, etykieta. */
export const CHECK_SECONDS = 45;
/** Dokumenty PZ i podpis kierowcy, zanim TIR zwolni dok. */
export const PAPERWORK_SECONDS = 10 * 60;

/** Co ile sekund paleta bez miejsca w rezerwie szuka go ponownie. */
export const NO_PLACE_RETRY_S = 60;

export function createInboundSystem(config: InboundConfig = DEFAULT_INBOUND_CONFIG): System {
  const warnedNoPlace = new Set<Id>();
  // Paleta bez miejsca w rezerwie szuka go ponownie co NO_PLACE_RETRY_S, nie co krok (przy dużym ruchu to setki palet).
  const noPlaceAt = new Map<Id, SimTime>();

  return (world, ctx) => {
    planDay(world, ctx.rng, config);
    noticeGateOpening(world, ctx.changes);
    releasePalletTrucks(world);
    releasePutawayTrucks(world, ctx.changes);
    balancePutawayTrucks(world);
    assignPalletTrucks(world);
    cancelOrphanUnloads(world, ctx.changes);

    // Jedno przejście po zadaniach na krok: które palety już mają zadanie (wcześniej – przejście na każdą paletę).
    const inTask = palletsInActiveTasks(world);
    const list = Object.values(world.appointments).sort((a, b) => a.eta - b.eta || (a.id < b.id ? -1 : 1));
    for (const a of list) {
      if (a.status === 'unloading') {
        if (palletTrucksOf(world, a.id).length > 0) createUnloadTasks(world, a, ctx.changes, inTask);
        if (a.unloadedAt == null && a.palletIds.length > 0 && a.dockId && world.locations[a.dockId]?.palletIds.length === 0) a.unloadedAt = world.time;
        runCheck(world, a, ctx.changes);
        const done = a.palletIds.every((id) => world.pallets[id]?.status !== 'inbound');
        if (done) {
          a.status = 'checked';
          a.checkedAt = world.time;
          // Biuro ręcznie (etap 10a): TIR czeka na dokumenty PZ, aż gracz je zleci (systems/paperwork.ts).
          a.departAt = world.manual?.paperwork ? null : world.time + PAPERWORK_SECONDS;
          bookInbound(world, a.palletIds.length);
          releaseCheckers(world, a.id);
          if (world.manual?.paperwork) ctx.changes.notice(`Dostawa ${a.id} (dok ${a.dockId}) sprawdzona – czeka na dokumenty PZ.`);
        }
      }
      if (a.status === 'unloading' || a.status === 'checked' || a.status === 'closed') createPutawayTasks(world, a, ctx.changes, warnedNoPlace, inTask, noPlaceAt);
    }
  };
}

/** O otwarciu przyjęć: ile TIR-ów czekało za bramą (zjeżdżają po kolei – poranny szczyt). */
function noticeGateOpening(world: WorldState, changes: ChangeTracker): void {
  let waiting = 0;
  for (const a of Object.values(world.appointments)) if (a.heldUntilOpen === world.time) waiting++;
  if (waiting === 0) return;
  const c = readClock(world.time);
  changes.notice(
    `Przyjęcia otwarte (${String(c.hours).padStart(2, '0')}:${String(c.minutes).padStart(2, '0')}) – za bramą czekało ${waiting} TIR-ów dostaw, zjeżdżają po kolei na portiernię.`,
  );
}

/** Plan dostaw na bieżący dzień gry, raz na dobę (na starcie gry i po północy). */
function planDay(world: WorldState, rng: Rng, config: InboundConfig): void {
  const day = readClock(world.time).day;
  if (world.inboundPlannedDay >= day) return;
  const dayStart = (day - 1) * SECONDS_PER_DAY;
  // Zmiana okien przyjęć od gracza wchodzi od nowego dnia.
  if (world.inboundWindowsNext) {
    world.inboundWindows = world.inboundWindowsNext;
    world.inboundWindowsNext = undefined;
  }
  for (const a of generateDayAppointments(rng, world, dayStart, world.time, config, world.inboundWindows)) world.appointments[a.id] = a;
  world.inboundPlannedDay = day;
}

/** Gracz zmienia okna przyjęć (ile TIR-ów na godzinę) – od następnego dnia, bo dostawcy już się zapisali. */
export function setInboundWindows(world: WorldState, windows: number[]): CommandResult {
  if (windows.length !== 24 || windows.some((n) => !Number.isInteger(n) || n < 0 || n > MAX_TRUCKS_PER_HOUR)) {
    return { ok: false, reason: `Okna przyjęć: 24 godziny, w każdej od 0 do ${MAX_TRUCKS_PER_HOUR} TIR-ów.` };
  }
  world.inboundWindowsNext = [...windows];
  return { ok: true };
}

/** TIR staje na doku: na naczepie pojawiają się palety z awiza (nowe SSCC, świeże partie). */
export function dockTruck(world: WorldState, a: InboundAppointment, trailer: Location, rng: Rng, changes: ChangeTracker): void {
  a.status = 'atDock';
  a.dockId = trailer.id;
  a.dockedAt = world.time;
  a.unloadHeld = false;
  const today = dateAt(world.time);
  for (const line of a.expected) {
    const sku = world.skus[line.skuId];
    if (!sku) continue;
    const cartons = cartonsPerPallet(sku);
    const bestBefore = addDays(today, Math.round(sku.shelfLifeDays * (0.9 + 0.1 * rng.next())));
    const batch = `L${today.slice(2).replaceAll('-', '')}${rng.int(1, 9)}`;
    for (let i = 0; i < line.pallets; i++) {
      const pallet: Pallet = {
        id: makeSscc(world.nextSsccNo++),
        skuId: sku.id,
        lines: [{ skuId: sku.id, cartons, batch, bestBefore }],
        heightCm: palletHeightFor(sku, cartons),
        weightKg: palletWeightFor(sku, cartons),
        status: 'inbound',
        locationId: trailer.id,
        carriedBy: null,
      };
      world.pallets[pallet.id] = pallet;
      trailer.palletIds.push(pallet.id);
      a.palletIds.push(pallet.id);
      changes.pallet(pallet.id);
    }
  }
  changes.location(trailer.id);
}

// --- paleciaki przy TIR-ach ---

/** Paleciaki przypisane do TIR-a, po kolei. */
export function palletTrucksOf(world: WorldState, appointmentId: Id): Equipment[] {
  return Object.values(world.equipment)
    .filter((e) => e.type === 'palletTruck' && e.assignedAppointmentId === appointmentId)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Czy TIR stoi przy rampie i ma jeszcze palety na naczepie. */
function hasPalletsOnTrailer(world: WorldState, a: InboundAppointment): boolean {
  if (a.status !== 'atDock' && a.status !== 'unloading') return false;
  return (a.dockId ? world.locations[a.dockId]?.palletIds.length : 0) > 0;
}

/** Paleciak wraca do puli, gdy jego TIR ma pustą naczepę, odjechał albo rozładunek wstrzymano. */
function releasePalletTrucks(world: WorldState): void {
  for (const eq of Object.values(world.equipment)) {
    if (!eq.assignedAppointmentId) continue;
    const a = world.appointments[eq.assignedAppointmentId];
    if (!a || a.unloadHeld || !hasPalletsOnTrailer(world, a)) eq.assignedAppointmentId = null;
  }
}

/**
 * Automat: wolny paleciak dostaje TIR-a, który najdłużej czeka przy rampie bez paleciaka.
 * Paleciak przypięty do załadunku trasy nie jest wolny – zostaje przy swoim TIR-ze (gracz może go przestawić).
 */
function assignPalletTrucks(world: WorldState): void {
  // Paleciak, z którego zszedł człowiek (koniec zmiany bez zmiennika), oddaje TIR-a innemu –
  // razem z kontrolą tej dostawy (3.12: zostawał „kontrolującym” bez człowieka).
  for (const e of Object.values(world.equipment)) {
    if (e.type !== 'palletTruck' || e.taskId || manned(world, e)) continue;
    if (e.checkingAppointmentId && e.checkingAppointmentId === e.assignedAppointmentId && !e.checkPalletId) stopChecking(e);
    if (e.assignedAppointmentId) e.assignedAppointmentId = null;
  }
  if (world.manual?.palletTrucks) return; // paleciak dostaje TIR-a tylko na polecenie gracza
  const free = Object.values(world.equipment)
    .filter((e) => e.type === 'palletTruck' && !e.assignedAppointmentId && !e.assignedRouteId && !e.checkingAppointmentId && doesTask(e, 'unload') && manned(world, e))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  if (free.length === 0) return;
  const waiting = Object.values(world.appointments)
    .filter((a) => !a.unloadHeld && hasPalletsOnTrailer(world, a) && palletTrucksOf(world, a.id).length === 0 && !previousInBuffer(world, a))
    .sort((a, b) => (a.dockedAt ?? 0) - (b.dockedAt ?? 0) || (a.id < b.id ? -1 : 1));
  for (const a of waiting) {
    const eq = free.shift();
    if (!eq) return;
    attachPalletTruck(a, eq);
  }
}

/**
 * W buforze doku stoi jeszcze paleta innej (poprzedniej) dostawy. Automat nie zaczyna wtedy
 * rozładunku (serie dostaw, 3.12.2026): TIR czeka pod rampą, aż reach trucki skończą poprzedni PZ.
 * Gracz może kazać rozładowywać wcześniej („Rozładuj teraz”).
 */
export function previousInBuffer(world: WorldState, a: InboundAppointment): boolean {
  const trailer = a.dockId ? world.locations[a.dockId] : undefined;
  if (!trailer) return false;
  const own = new Set(a.palletIds);
  return bufferSpots(world, trailer.aisle).some((l) => l.palletIds.some((id) => !own.has(id)));
}

function attachPalletTruck(a: InboundAppointment, eq: Equipment): void {
  eq.assignedAppointmentId = a.id;
  if (a.status === 'atDock') a.status = 'unloading';
}

// --- komendy gracza ---

function atRamp(world: WorldState, appointmentId: Id): InboundAppointment | CommandResult {
  const a = world.appointments[appointmentId];
  if (!a) return { ok: false, reason: 'Nie ma takiej awizacji.' };
  if (a.status !== 'atDock' && a.status !== 'unloading') return { ok: false, reason: `TIR ${a.id} nie stoi przy rampie.` };
  return a;
}

/**
 * „Rozładuj teraz”: gracz stawia paleciak przy TIR-ze – także zabierając go innemu
 * (wózek dowiezie paletę, którą właśnie wiezie). Zdejmuje wstrzymanie.
 */
export function startUnload(world: WorldState, appointmentId: Id, vehicleId: Id): CommandResult {
  const a = atRamp(world, appointmentId);
  if ('ok' in a) return a;
  const eq = world.equipment[vehicleId];
  if (!eq) return { ok: false, reason: 'Nie ma takiego wózka.' };
  if (eq.type !== 'palletTruck') return { ok: false, reason: `${eq.id} to nie paleciak.` };
  if (!doesTask(eq, 'unload')) {
    // Polecenie gracza w trybie ręcznym jest ważniejsze od roli z karty floty.
    if (!world.manual?.palletTrucks) return { ok: false, reason: `${eq.id} nie robi rozładunku – zmień jego role w karcie floty.` };
    eq.roles = [...(eq.roles ?? []), 'unload'];
  }
  if (!manned(world, eq)) return { ok: false, reason: `Na ${eq.id} nikt nie siedzi – posadź kogoś w zakładce „Ludzie”.` };
  if (!hasPalletsOnTrailer(world, a)) return { ok: false, reason: `Naczepa TIR-a ${a.id} jest już pusta.` };
  // Jeden paleciak na TIR-a (2.12): drugi stałby przed dokiem i blokował drogę. Najpierw odwołaj tamtego.
  const other = palletTrucksOf(world, a.id).find((e) => e.id !== eq.id);
  if (other) return { ok: false, reason: `Przy TIR-ze ${a.id} rozładowuje już ${other.id}${onBreakLabel(world, other)}. Odwołaj go (✕), żeby dać innego.` };
  a.unloadHeld = false;
  // Zabrany z załadunku: dowiezie paletę, którą wiezie, a trasa dostanie innego paleciaka od automatu.
  eq.assignedRouteId = null;
  stopChecking(eq);
  attachPalletTruck(a, eq);
  return { ok: true };
}

/**
 * Odwołanie paleciaka z rozładunku (ponowny klik w jego przycisk): dowiezie paletę, którą wiezie,
 * i schodzi z TIR-a. TIR czeka na innego (w automacie dostanie pierwszy wolny).
 */
export function stopUnload(world: WorldState, appointmentId: Id, vehicleId: Id): CommandResult {
  const eq = world.equipment[vehicleId];
  if (!eq || eq.assignedAppointmentId !== appointmentId) return { ok: false, reason: `${vehicleId} nie rozładowuje TIR-a ${appointmentId}.` };
  // Kontrola przy rozładunku (2.12) schodzi razem z nim (bieżącą paletę na stanowisku dokańcza kolejka).
  if (unloadsAndChecks(eq)) stopChecking(eq);
  eq.assignedAppointmentId = null;
  return { ok: true };
}

/** „ (na przerwie)” – do komunikatów o przydzielonym paleciaku. */
export function onBreakLabel(world: WorldState, eq: Equipment): string {
  return operatorOf(world, eq)?.state === 'break' ? ' (na przerwie)' : '';
}

/** „Wstrzymaj”: TIR stoi przy rampie bez rozładunku; paleciaki wracają do puli. */
export function holdUnload(world: WorldState, appointmentId: Id): CommandResult {
  const a = atRamp(world, appointmentId);
  if ('ok' in a) return a;
  a.unloadHeld = true;
  for (const eq of palletTrucksOf(world, a.id)) eq.assignedAppointmentId = null;
  return { ok: true };
}

/** „Wznów”: automat da TIR-owi paleciak, gdy któryś będzie wolny. */
export function resumeUnload(world: WorldState, appointmentId: Id): CommandResult {
  const a = atRamp(world, appointmentId);
  if ('ok' in a) return a;
  a.unloadHeld = false;
  return { ok: true };
}

/** Zadania rozładunku TIR-a bez paleciaka, których nikt jeszcze nie zaczął, znikają (zwalniają bufor). */
function cancelOrphanUnloads(world: WorldState, changes: ChangeTracker): void {
  for (const t of Object.values(world.tasks)) {
    if (t.type !== 'unload' || t.status !== 'open' || !t.appointmentId) continue;
    if (palletTrucksOf(world, t.appointmentId).length === 0) cancelTask(world, t, changes);
  }
}

// Miejsca w buforze przy danym doku, od strony alei głównej (największe x) – stamtąd
// reach truck ma najbliżej. Lokacje są stałe, więc liczymy raz.
const bufferCache = new WeakMap<Record<Id, Location>, Map<number, Location[]>>();
export function bufferSpots(world: WorldState, dockNumber: number): Location[] {
  let byDock = bufferCache.get(world.locations);
  if (!byDock) {
    byDock = new Map();
    for (const l of Object.values(world.locations)) {
      if (l.type !== 'buffer') continue;
      if (!byDock.has(l.aisle)) byDock.set(l.aisle, []);
      byDock.get(l.aisle)!.push(l);
    }
    for (const list of byDock.values()) list.sort((p, q) => q.x - p.x || (p.id < q.id ? -1 : 1));
    bufferCache.set(world.locations, byDock);
  }
  return byDock.get(dockNumber) ?? [];
}

/** Rozładunek: każda paleta na naczepie bez zadania dostaje zadanie dla paleciaka do wolnego miejsca w buforze. */
function createUnloadTasks(world: WorldState, a: InboundAppointment, changes: ChangeTracker, inTask: Set<Id>): void {
  const trailer = a.dockId ? world.locations[a.dockId] : undefined;
  if (!trailer) return;
  const spots = bufferSpots(world, trailer.aisle).filter((l) => l.palletIds.length === 0 && !l.reservedByTaskId && !l.blocked);
  for (const palletId of trailer.palletIds) {
    if (inTask.has(palletId)) continue;
    const spot = spots.shift();
    if (!spot) return; // bufor pełny – reszta czeka na naczepie
    const r = createMoveTask(world, palletId, spot.id, changes, { type: 'unload', priority: 2, equipment: 'palletTruck', appointmentId: a.id });
    if (r.ok) inTask.add(palletId);
  }
}

/**
 * Czy kontrolujący może wziąć następną paletę (etap 10a): człowiek w pracy (nie na przerwie),
 * paleciak bez zadania – bieżącą paletę najpierw dowiezie.
 */
function checkerReady(world: WorldState, e: Equipment): boolean {
  if (e.taskId || !manned(world, e)) return false;
  // Rozładunek i kontrola jednym paleciakiem: „po rozładunku” – dopiero przy pustej naczepie.
  if (unloadsAndChecks(e) && e.checkMode === 'after') {
    const a = world.appointments[e.checkingAppointmentId!];
    if (a && hasPalletsOnTrailer(world, a)) return false;
  }
  return !world.crewRequired || operatorOf(world, e)?.state === 'onDuty';
}

/** Paleciak rozładowuje i kontroluje tego samego TIR-a (2.12). */
export function unloadsAndChecks(e: Equipment): boolean {
  return !!e.checkingAppointmentId && e.checkingAppointmentId === e.assignedAppointmentId;
}

/**
 * Czy rozładowujący-kontrolujący może wziąć następną paletę z naczepy: „po rozładunku” – tak;
 * „na bieżąco” – dopiero gdy sprawdził, co odstawił (w buforze nie czeka nic niesprawdzonego).
 */
export function unloaderMayUnload(world: WorldState, e: Equipment): boolean {
  if (!unloadsAndChecks(e)) return !e.checkingAppointmentId;
  if (e.checkPalletId) return false;
  if (e.checkMode !== 'live') return true;
  const a = world.appointments[e.assignedAppointmentId!];
  return !a || !a.palletIds.some((id) => {
    const p = world.pallets[id];
    return !!p && p.status === 'inbound' && !!p.locationId && world.locations[p.locationId]?.type === 'buffer';
  });
}

/**
 * Kontrola ręczna: każdy paleciak wskazany przez gracza sprawdza swoją paletę – dwóch
 * kontrolujących to dwie palety naraz. Tempo zależy od człowieka.
 */
function runManualCheck(world: WorldState, a: InboundAppointment, changes: ChangeTracker): void {
  const checkers = Object.values(world.equipment)
    .filter((e) => e.checkingAppointmentId === a.id)
    .sort((x, y) => (x.id < y.id ? -1 : 1));
  for (const e of checkers) {
    if (!e.checkPalletId || e.checkDoneAt == null || world.time < e.checkDoneAt) continue;
    const done = world.pallets[e.checkPalletId];
    if (done && done.status === 'inbound') {
      done.status = 'checked';
      changes.pallet(done.id);
    }
    e.checkPalletId = null;
    e.checkDoneAt = null;
  }
  const busy = new Set(checkers.flatMap((e) => (e.checkPalletId ? [e.checkPalletId] : [])));
  const waiting = a.palletIds
    .map((id) => world.pallets[id])
    .filter((p) => p && p.status === 'inbound' && !busy.has(p.id) && p.locationId && world.locations[p.locationId]?.type === 'buffer');
  for (const e of checkers) {
    if (e.checkPalletId || !checkerReady(world, e)) continue;
    const next = waiting.shift();
    if (!next) return;
    e.checkPalletId = next.id;
    e.checkDoneAt = world.time + manualSeconds(world, e, CHECK_SECONDS);
  }
}

/** Paleciak przestaje kontrolować (inne polecenie gracza albo koniec kontroli) – niedokończona paleta wraca do kolejki. */
export function stopChecking(e: Equipment): void {
  e.checkingAppointmentId = null;
  e.checkMode = null;
  e.checkPalletId = null;
  e.checkDoneAt = null;
}

/** Kontrola skończona: paleciaki kontrolujące dostawę wracają do puli (komunikat daje outbound – noticeFreedPalletTrucks). */
function releaseCheckers(world: WorldState, appointmentId: Id): void {
  for (const e of Object.values(world.equipment)) if (e.checkingAppointmentId === appointmentId) stopChecking(e);
}

/**
 * „Kontroluj”: operator wskazanego paleciaka sprawdza palety dostawy w buforze (jedna naraz).
 * Może zacząć w trakcie rozładunku – wtedy rozładowuje inny paleciak.
 */
export function startCheck(world: WorldState, appointmentId: Id, vehicleId: Id): CommandResult {
  const a = world.appointments[appointmentId];
  if (!a) return { ok: false, reason: 'Nie ma takiej awizacji.' };
  if (a.status !== 'atDock' && a.status !== 'unloading') return { ok: false, reason: `Dostawa ${a.id} nie czeka na kontrolę.` };
  const eq = world.equipment[vehicleId];
  if (!eq || eq.type !== 'palletTruck') return { ok: false, reason: 'Kontrolę robi operator paleciaka – wskaż paleciak.' };
  if (!manned(world, eq)) return { ok: false, reason: `Na ${eq.id} nikt nie siedzi – posadź kogoś w zakładce „Ludzie”.` };
  // Ten sam paleciak rozładowuje tego TIR-a (2.12): klik przełącza „po rozładunku” → „na bieżąco” → bez kontroli.
  if (eq.assignedAppointmentId === a.id && world.manual?.check) {
    if (eq.checkingAppointmentId !== a.id) {
      stopChecking(eq);
      eq.checkingAppointmentId = a.id;
      eq.checkMode = 'after';
    } else if (eq.checkMode === 'after') eq.checkMode = 'live';
    else if (eq.checkPalletId) return { ok: false, reason: `${eq.id} sprawdza właśnie paletę – odwołasz go za chwilę.` };
    else stopChecking(eq);
    if (a.status === 'atDock') a.status = 'unloading';
    return { ok: true };
  }
  eq.assignedAppointmentId = null;
  eq.assignedRouteId = null;
  if (eq.checkingAppointmentId !== a.id) stopChecking(eq);
  eq.checkMode = null;
  eq.checkingAppointmentId = a.id;
  if (a.status === 'atDock') a.status = 'unloading';
  return { ok: true };
}

/** Kontrola: jedna paleta naraz na stanowisku przy doku, w kolejności z awiza. */
function runCheck(world: WorldState, a: InboundAppointment, changes: ChangeTracker): void {
  if (world.manual?.check) {
    runManualCheck(world, a, changes);
    return;
  }
  if (a.checkingPalletId) {
    if (a.checkDoneAt === null || world.time < a.checkDoneAt) return;
    const done = world.pallets[a.checkingPalletId];
    if (done) {
      done.status = 'checked';
      changes.pallet(done.id);
    }
    a.checkingPalletId = null;
    a.checkDoneAt = null;
  }
  const next = a.palletIds
    .map((id) => world.pallets[id])
    .find((p) => p && p.status === 'inbound' && p.locationId && world.locations[p.locationId]?.type === 'buffer');
  if (!next) return;
  a.checkingPalletId = next.id;
  a.checkDoneAt = world.time + CHECK_SECONDS;
}

/** Rozlokowanie: sprawdzona paleta w buforze dostaje zadanie dla reach trucka do lokacji wskazanej przez WMS. */
function createPutawayTasks(
  world: WorldState,
  a: InboundAppointment,
  changes: ChangeTracker,
  warned: Set<Id>,
  inTask: Set<Id>,
  noPlaceAt: Map<Id, SimTime>,
): void {
  let previews: Set<Id> | null = null;
  for (const id of a.palletIds) {
    const p = world.pallets[id];
    if (!p || p.status !== 'checked' || !p.locationId || inTask.has(id)) continue;
    if (world.locations[p.locationId]?.type !== 'buffer') continue;
    const triedAt = noPlaceAt.get(id);
    if (triedAt !== undefined && world.time - triedAt < NO_PLACE_RETRY_S) continue;
    // Podglądy innych palet nie są rezerwacją – pomijamy je, żeby każda paleta miała swoje miejsce.
    previews ??= new Set(Object.values(world.tasks).flatMap((t) => (t.type === 'putaway' && t.status === 'open' && t.toLocationId ? [t.toLocationId] : [])));
    const target = choosePutawayLocation(world, p, previews);
    if (!target) {
      noPlaceAt.set(id, world.time);
      if (!warned.has(id)) {
        warned.add(id);
        const name = p.skuId ? world.skus[p.skuId]?.name : id;
        changes.notice(`Brak wolnego miejsca w rezerwie dla palety ${name} – czeka w buforze ${p.locationId}.`);
      }
      continue;
    }
    // Cel to podgląd: WMS wskaże i zarezerwuje miejsce, gdy reach truck weźmie paletę (vehicles.ts).
    noPlaceAt.delete(id);
    const r = createMoveTask(world, id, target.id, changes, { type: 'putaway', priority: 1, putawayOf: a.id, noReserve: true });
    if (r.ok) inTask.add(id);
    previews.add(target.id);
  }
}
