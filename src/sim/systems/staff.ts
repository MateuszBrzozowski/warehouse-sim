// Ludzie na zmianach: kto przychodzi, kto schodzi i kto na którym wózku siedzi.
// - Na początku swojej zmiany pracownik przychodzi do pracy (agencja: nie wcześniej niż arrivesAt).
// - Automat sadza go na wolny wózek, na który ma uprawnienia (osoba z biura – za biurko).
//   Przydziału gracza (manual) automat nie rusza.
// - Po końcu zmiany schodzący kończy bieżące zadanie, odstawia wózek na postój i dopiero wtedy
//   go oddaje. Wózek bez człowieka stoi (systems/vehicles.ts, crewReady).

import type { System } from '../engine';
import type { Equipment, EquipmentType, Id, Permit, Shift, Task, WorldState, Worker } from '../model/types';
import { Rng } from '../rng';
import { atHome } from '../traffic/traffic';
import { doesTask } from '../wms/roles';
import { nextShiftStart, readClock, SECONDS_PER_DAY, SHIFT_SECONDS, shiftAt, shiftStartAt } from '../time';
import { createWorker, generateCandidates, SKILL_DAY_SECONDS, staffRng, tempoOn } from '../worldgen/staff';
import type { CommandResult } from './yard';

/** Przerwy: dwie po 15 min, pierwsza ok. 2,5 h, druga ok. 5,5 h od początku zmiany. */
export const BREAK_SECONDS = 15 * 60;
export const BREAK_AFTER_S = [2.5 * 3600, 5.5 * 3600];
/** Między przerwami co najmniej tyle pracy (gdy pierwsza się opóźniła). */
const MIN_BETWEEN_BREAKS_S = 2 * 3600;
/** Na przerwie naraz najwyżej taka część grupy (typu wózka albo biura), ale zawsze co najmniej 1 osoba. */
export const BREAK_SHARE = 1 / 3;

/** Odpoczynek między zmianami (prawo pracy): co najmniej 11 h. */
export const REST_SECONDS = 11 * 3600;
/** Agencja przysyła ludzi na zmianę, która zaczyna się co najmniej tyle po zamówieniu. */
export const AGENCY_LEAD_SECONDS = 2 * 3600;
/** Uprawnienia, z jakimi przychodzą ludzie z agencji. */
export const AGENCY_PERMITS: Permit[] = ['PT', 'KP'];
const AGENCY_MAX_ORDER = 10;

/** Uprawnienie potrzebne do prowadzenia wózka danego typu. */
// Wózek czołowy (nie ma go we flocie) – te same uprawnienia UDT co reach truck.
export const PERMIT_FOR: Record<EquipmentType, Permit> = { reachTruck: 'RT', palletTruck: 'PT', orderPicker: 'KP', counterbalance: 'RT' };

/** Czy wózek może brać pracę: bez wymogu obsady zawsze, z wymogiem – gdy siedzi na nim ktoś w pracy. */
export function crewReady(world: WorldState, eq: Equipment): boolean {
  if (!world.crewRequired) return true;
  const op = eq.operatorId ? world.workers[eq.operatorId] : undefined;
  return !!op && op.state === 'onDuty' && !op.leaving && op.pendingStation === undefined;
}

/** Zmęczenie: tyle tempa ubywa na każdą godzinę od początku zmiany albo ostatniej przerwy… */
export const FATIGUE_PER_HOUR = 0.015;
/** …najwyżej tyle. */
export const FATIGUE_MAX = 0.05;
/** Na nocnej zmianie tempo jest dodatkowo niższe o tyle. */
export const NIGHT_PENALTY = 0.03;

/**
 * Tempo czynności ręcznych pracownika w danej chwili (1 = norma): wprawa na stanowisku (bez
 * podanego – główne) razy zmęczenie.
 */
export function workerTempo(w: Worker, time: number, permit?: Permit): number {
  const since = w.lastBreakAt ?? w.shiftStartedAt ?? time;
  const fatigue = Math.min(FATIGUE_MAX, (Math.max(0, time - since) / 3600) * FATIGUE_PER_HOUR);
  const night = w.shift === 'night' ? NIGHT_PENALTY : 0;
  const base = permit ? tempoOn(w, permit) : w.productivity;
  return base * (1 - fatigue - night);
}

/** Czas czynności ręcznej (skan, kartony, owijanie) w tempie operatora na tym wózku; bez obsady – nominalny. */
export function manualSeconds(world: WorldState, eq: Equipment, nominal: number): number {
  const op = world.crewRequired ? operatorOf(world, eq) : undefined;
  if (!op) return nominal;
  return Math.max(1, Math.round(nominal / workerTempo(op, world.time, PERMIT_FOR[eq.type])));
}

/** Typ stanowiska, na którym pracownik teraz jest (wózek albo biuro). */
function stationPermit(world: WorldState, w: Worker): Permit | null {
  if (w.atDesk) return 'office';
  const eq = w.equipmentId ? world.equipment[w.equipmentId] : undefined;
  return eq ? PERMIT_FOR[eq.type] : null;
}

/** Czas na stanowisku w bieżącej zmianie (na przerwie się nie liczy). */
function trackStation(world: WorldState, w: Worker, dt: number): void {
  if (w.state !== 'onDuty') return;
  const p = stationPermit(world, w);
  if (!p) return;
  const s = (w.stationSeconds ??= {});
  s[p] = (s[p] ?? 0) + dt;
}

/** Po zmianie: dzień wprawy na każdym stanowisku, na którym przepracował co najmniej SKILL_DAY_SECONDS. */
function gainSkill(w: Worker): void {
  const skill = (w.skillDays ??= {});
  for (const [p, s] of Object.entries(w.stationSeconds ?? {}) as [Permit, number][]) {
    if (s >= SKILL_DAY_SECONDS) skill[p] = (skill[p] ?? w.daysWorked) + 1;
  }
  w.stationSeconds = {};
}

/** Ile osób pracuje teraz w biurze wysyłek (bez wymogu obsady – jedna, jak dawniej). */
export function officeDesks(world: WorldState): number {
  if (!world.crewRequired) return 1;
  let n = 0;
  for (const w of Object.values(world.workers)) if (w.atDesk && w.state === 'onDuty') n++;
  return n;
}

/** Czy wózek ma człowieka (także na przerwie) – liczy się do podziału podstref i prognoz. */
export function manned(world: WorldState, eq: Equipment): boolean {
  return !world.crewRequired || !!eq.operatorId;
}

/** Operator wózka (gdy jest). */
export function operatorOf(world: WorldState, eq: Equipment): Worker | undefined {
  return eq.operatorId ? world.workers[eq.operatorId] : undefined;
}

/** Zdejmuje pracownika ze stanowiska (wózek albo biurko). */
export function unseat(world: WorldState, w: Worker): void {
  if (w.equipmentId) {
    const eq = world.equipment[w.equipmentId];
    if (eq && eq.operatorId === w.id) eq.operatorId = null;
  }
  w.equipmentId = null;
  w.atDesk = false;
}

/** Sadza pracownika na wózek (wózek musi być wolny). */
export function seat(world: WorldState, w: Worker, eq: Equipment): void {
  unseat(world, w);
  eq.operatorId = w.id;
  w.equipmentId = eq.id;
}

function comeIn(w: Worker, shiftStart: number, now: number): void {
  w.state = 'onDuty';
  w.shiftStartedAt = shiftStart;
  w.breakUntil = undefined;
  // Przyjście w trakcie zmiany (np. agencja albo przeniesienie): przerwy, których pora
  // już minęła, nie są zaległe – człowiek jest wypoczęty od chwili przyjścia. Inaczej o 2:00 cała
  // nocna zmiana szła naraz na „zaległą” przerwę z 0:30.
  const late = now > shiftStart;
  w.breaksTaken = late ? BREAK_AFTER_S.filter((after) => shiftStart + after <= now).length : 0;
  w.lastBreakAt = late ? now : undefined;
  w.leaving = false;
  w.manual = false;
}

/**
 * Przekazanie wózka przy końcu zmiany: wózek zjeżdża na postój bez przydziału. Następna osoba
 * nie dostaje „z automatu” podstrefy kompletacji ani stref uzupełniania i rozlokowania – zadania
 * daje jej gracz (kierownik nowej zmiany). Praca w WMS (kolejki, trasy, dostawy) czeka.
 */
function handOverStation(world: WorldState, w: Worker): void {
  const eq = w.equipmentId ? world.equipment[w.equipmentId] : undefined;
  if (!eq) return;
  if (eq.type === 'orderPicker') {
    eq.pickZone = null;
    delete eq.pickZones;
    eq.pickZoneManual = false;
  }
  if (eq.type === 'reachTruck') {
    eq.replenishing = false;
    eq.replenishZones = [];
    eq.replenishZonesSaved = [];
    eq.putawayAppointmentId = null;
  }
}

function goHome(world: WorldState, w: Worker): void {
  handOverStation(world, w);
  unseat(world, w);
  w.state = 'off';
  w.leaving = false;
  w.manual = false;
  w.breakUntil = undefined;
  gainSkill(w);
  w.daysWorked++;
  w.productivity = tempoOn(w, w.permits[0]);
  w.pendingStation = undefined;
  if (w.nextShift) {
    // Przeniesienie zlecone w trakcie zmiany (moveWorkerShift policzył już godzinę przyjścia).
    w.shift = w.nextShift;
    w.arrivesAt = w.nextShiftAt;
    w.nextShift = undefined;
    w.nextShiftAt = undefined;
  }
  if (w.released || w.oneShift) delete world.workers[w.id];
}

/** Czy stanowisko można już oddać: biurko od razu, wózek – po zadaniu i na postoju. */
function canHandOver(world: WorldState, w: Worker): boolean {
  if (!w.equipmentId) return true;
  const eq = world.equipment[w.equipmentId];
  return !eq || (!eq.taskId && !eq.motion && atHome(eq));
}

/**
 * Ile pracy czeka na wózek (do wyboru stanowiska): 2 – ma przypiętego TIR-a, 1 – są otwarte
 * zadania, które mógłby wziąć (albo TIR dostawy czeka przy rampie na paleciak), 0 – nic.
 */
function demandOf(eq: Equipment, ctx: DemandCtx): number {
  if (eq.assignedRouteId || eq.assignedAppointmentId || eq.checkingAppointmentId || eq.putawayAppointmentId || eq.replenishing) return 2;
  if (eq.type === 'palletTruck' && doesTask(eq, 'unload') && ctx.unloadWaiting) return 1;
  for (const t of ctx.open) {
    if (t.requires.equipment !== eq.type || !doesTask(eq, t.type)) continue;
    if (t.type === 'putaway' && ctx.manualPutaway) continue; // rozlokowanie ręczne: tylko przydzielony wózek
    if ((t.type === 'replenish' || t.type === 'fullPallet') && ctx.manualReplenish) continue; // uzupełnianie ręczne: tylko z rolą
    if (t.appointmentId || (t.routeId && t.type === 'load' && ctx.servedRoutes.has(t.routeId))) continue;
    return 1;
  }
  return 0;
}

interface DemandCtx {
  open: Task[];
  servedRoutes: Set<Id>;
  unloadWaiting: boolean;
  manualPutaway: boolean;
  manualReplenish: boolean;
}

function demandCtx(world: WorldState): DemandCtx {
  const pts = Object.values(world.equipment).filter((e) => e.type === 'palletTruck');
  const served = new Set(pts.flatMap((e) => (e.assignedAppointmentId ? [e.assignedAppointmentId] : [])));
  const unloadWaiting = Object.values(world.appointments).some(
    (a) => (a.status === 'atDock' || a.status === 'unloading') && !a.unloadHeld && !served.has(a.id) && (a.dockId ? world.locations[a.dockId]?.palletIds.length : 0) > 0,
  );
  return {
    open: Object.values(world.tasks).filter((t) => t.status === 'open'),
    servedRoutes: new Set(pts.flatMap((e) => (e.assignedRouteId ? [e.assignedRouteId] : []))),
    unloadWaiting,
    manualPutaway: !!world.manual?.putaway,
    manualReplenish: !!world.manual?.replenish,
  };
}

/** Co tyle sekund automat sprawdza, czy ktoś stojący bez pracy nie powinien przesiąść się tam, gdzie praca czeka. */
export const REBALANCE_EVERY_S = 30;

/**
 * Automat (jak kierownik zmiany): wolni ludzie w pracy na wolne stanowiska – najpierw specjaliści
 * (mniej uprawnień), na wózek, przy którym czeka najwięcej pracy. Co REBALANCE_EVERY_S osoba,
 * której wózek stoi bez pracy na postoju, przesiada się na pusty wózek tego samego typu z czekającą pracą
 * – tylko w schowanym automacie; w grze (manual.crew) siedzący zostają, gdzie są, przesadza ich gracz.
 */
function autoSeat(world: WorldState, workers: Worker[]): void {
  const waiting = workers
    .filter((w) => w.state !== 'off' && !w.leaving && !w.manual && !w.equipmentId && !w.atDesk)
    .sort((a, b) => a.permits.length - b.permits.length || (a.id < b.id ? -1 : 1));
  const rebalance = !world.manual?.crew && world.time % REBALANCE_EVERY_S === 0;
  if (waiting.length === 0 && !rebalance) return;
  const free = Object.values(world.equipment)
    .filter((eq) => !eq.operatorId)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  if (free.length === 0) return;
  const ctx = demandCtx(world);
  const demand = new Map(free.map((e) => [e.id, demandOf(e, ctx)]));
  const best = (permit: Permit) =>
    free.filter((e) => PERMIT_FOR[e.type] === permit).sort((a, b) => demand.get(b.id)! - demand.get(a.id)!)[0];
  for (const w of waiting) {
    if (w.permits.includes('office')) {
      w.atDesk = true;
      continue;
    }
    for (const permit of w.permits) {
      const eq = best(permit);
      if (!eq) continue;
      seat(world, w, eq);
      free.splice(free.indexOf(eq), 1);
      break;
    }
  }
  if (!rebalance) return;
  for (const w of workers) {
    if (w.state !== 'onDuty' || w.leaving || w.manual || !w.equipmentId) continue;
    const cur = world.equipment[w.equipmentId];
    if (!cur || cur.taskId || cur.motion || !atHome(cur) || demandOf(cur, ctx) > 0) continue;
    // Tylko w obrębie swojego typu wózka – kierowca RT nie zostawia reach trucka dla paleciaka.
    const eq = best(PERMIT_FOR[cur.type]);
    if (!eq || demand.get(eq.id)! === 0) continue;
    free.splice(free.indexOf(eq), 1);
    free.push(cur);
    demand.set(cur.id, 0);
    seat(world, w, eq);
  }
}

/** Grupa do limitu przerw: typ wózka, biuro albo „bez stanowiska” (null – bez limitu). */
function breakGroup(world: WorldState, w: Worker): string | null {
  if (w.atDesk) return 'office';
  const eq = w.equipmentId ? world.equipment[w.equipmentId] : undefined;
  return eq ? eq.type : null;
}

/** Czy stanowisko jest wolne od pracy (przerwa może ruszyć): wózek bez zadania albo biurko. */
function stationIdle(world: WorldState, w: Worker): boolean {
  const eq = w.equipmentId ? world.equipment[w.equipmentId] : undefined;
  return !eq || !eq.taskId;
}

/** Postój bez pracy zalicza się jako przerwa, gdy wypadł nie wcześniej niż tyle przed jej porą. */
export const IDLE_BREAK_WINDOW_S = 3600;

/**
 * Paleciak przy TIR-ze, który ma jeszcze robotę: rozładunek (palety na naczepie) albo załadunek
 * (TIR trasy pod dokiem, przed dokumentami). Przerwa czeka, aż skończy TIR-a – nie zostawia
 * naczepy w połowie, bo między dwiema paletami przez chwilę nie ma zadania (30.11).
 */
function busyAtTruck(world: WorldState, w: Worker): boolean {
  const eq = w.equipmentId ? world.equipment[w.equipmentId] : undefined;
  if (!eq) return false;
  if (eq.checkingAppointmentId) return true;
  if (eq.assignedAppointmentId) {
    const a = world.appointments[eq.assignedAppointmentId];
    return !!a && !!a.dockId && (world.locations[a.dockId]?.palletIds.length ?? 0) > 0;
  }
  if (eq.assignedRouteId) {
    const r = world.routes[eq.assignedRouteId];
    return !!r && r.status === 'released' && r.truck?.stage === 'docked' && !r.paperwork && !r.loadDone;
  }
  return false;
}

/**
 * Postój bez pracy jako przerwa: wózek stoi bez zadania od co najmniej kwadransa, a pora przerwy
 * jest za mniej niż IDLE_BREAK_WINDOW_S (albo już minęła) – człowiek odpoczął, przerwa zaliczona.
 * Kto nic nie robił przed przyjazdem TIR-a, nie idzie potem na przerwę w środku załadunku.
 */
function idleCountsAsBreak(w: Worker, due: number, now: number): boolean {
  return w.idleSince !== undefined && now - w.idleSince >= BREAK_SECONDS && now >= due - IDLE_BREAK_WINDOW_S;
}

/** Od kiedy wózek pracownika stoi bez zadania (tylko wózki – biurko ma własną kolejkę). */
function trackIdle(world: WorldState, w: Worker): void {
  const eq = w.equipmentId ? world.equipment[w.equipmentId] : undefined;
  if (w.state !== 'onDuty' || !eq || eq.taskId) w.idleSince = undefined;
  else w.idleSince ??= world.time;
}

/**
 * Przerwy. Gdy przychodzi pora, a w grupie jest miejsce, pracownik zgłasza przerwę (state 'break'):
 * wózek nie bierze już nowej pracy, bieżące zadanie kończy. Kwadrans liczy się od chwili, gdy
 * stanowisko jest wolne. Limit grupy sam rozkłada przerwy w czasie. Paleciak przy TIR-ze
 * z robotą czeka z przerwą do końca TIR-a; postój bez pracy przed porą przerwy ją zalicza.
 */
function tickBreaks(world: WorldState, workers: Worker[]): void {
  const now = world.time;
  const size = new Map<string, number>();
  const away = new Map<string, number>();
  for (const w of workers) {
    if (w.state === 'off') continue;
    const g = breakGroup(world, w);
    if (!g) continue;
    size.set(g, (size.get(g) ?? 0) + 1);
    if (w.state === 'break') away.set(g, (away.get(g) ?? 0) + 1);
  }
  for (const w of workers) {
    if (w.state === 'break') {
      if (w.breakUntil === undefined && stationIdle(world, w)) {
        w.breakUntil = now + BREAK_SECONDS;
        w.lastBreakAt = now;
      } else if (w.breakUntil !== undefined && now >= w.breakUntil) {
        w.state = 'onDuty';
        w.breakUntil = undefined;
        w.breaksTaken++;
      }
      continue;
    }
    trackIdle(world, w);
    if (w.state !== 'onDuty' || w.leaving || w.shiftStartedAt === undefined) continue;
    if (w.breaksTaken >= BREAK_AFTER_S.length) continue;
    const due = Math.max(w.shiftStartedAt + BREAK_AFTER_S[w.breaksTaken], (w.lastBreakAt ?? -Infinity) + MIN_BETWEEN_BREAKS_S);
    if (idleCountsAsBreak(w, due, now)) {
      w.breaksTaken++;
      w.lastBreakAt = now;
      w.idleSince = now; // na następną przerwę liczy się dopiero nowy kwadrans postoju
      continue;
    }
    if (now < due) continue;
    if (busyAtTruck(world, w)) continue;
    const g = breakGroup(world, w);
    if (g) {
      const limit = Math.max(1, Math.floor((size.get(g) ?? 0) * BREAK_SHARE));
      if ((away.get(g) ?? 0) >= limit) continue;
      away.set(g, (away.get(g) ?? 0) + 1);
    }
    w.state = 'break';
    w.breakUntil = undefined;
    if (stationIdle(world, w)) {
      w.breakUntil = now + BREAK_SECONDS;
      w.lastBreakAt = now;
    }
  }
}

/** Jeden krok ludzi (wywoływany przez system i w testach). */
export function tickStaff(world: WorldState, dt = 1): void {
  if (!world.crewRequired) return;
  refreshCandidates(world);
  const now = world.time;
  const current = shiftAt(now);
  const start = shiftStartAt(now);
  const workers = Object.values(world.workers).sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const w of workers) {
    if (w.state === 'off') {
      const arrived = w.arrivesAt === undefined || now >= w.arrivesAt;
      if (w.shift === current && arrived && w.shiftStartedAt !== start && !w.released) comeIn(w, start, now);
      continue;
    }
    // Koniec własnej zmiany (albo przeniesienie przyszło w trakcie – i tak dokańcza bieżącą).
    if (w.shiftStartedAt !== start) w.leaving = true;
    if (w.leaving && canHandOver(world, w)) goHome(world, w);
  }
  const present = Object.values(world.workers).sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const w of present) {
    applyPending(world, w);
    trackStation(world, w, dt);
  }
  tickBreaks(world, present);
  autoSeat(world, present);
}

// --- Komendy gracza ---

const PERMIT_NAME: Record<Permit, string> = { RT: 'reach truck', PT: 'paleciak', KP: 'wózek kompletacyjny', office: 'biuro' };

/** Wózek pracownika ma zadanie (albo jeszcze jedzie na postój) – zmiana stanowiska musi poczekać. */
function stationBusy(world: WorldState, w: Worker): boolean {
  return !canHandOver(world, w);
}

/** Wykonuje zmianę stanowiska (wszystko już sprawdzone i wolne). */
function place(world: WorldState, w: Worker, target: Id | 'office' | null): void {
  w.pendingStation = undefined;
  w.manual = true;
  if (target === null) {
    unseat(world, w);
    return;
  }
  if (target === 'office') {
    unseat(world, w);
    w.atDesk = true;
    return;
  }
  const eq = world.equipment[target];
  const prev = eq.operatorId && eq.operatorId !== w.id ? world.workers[eq.operatorId] : undefined;
  if (prev) {
    unseat(world, prev);
    prev.manual = false; // automat posadzi go gdzie indziej
  }
  seat(world, w, eq);
}

/** Zmiana stanowiska czekająca na koniec zadania: wykonaj, gdy oba wózki są wolne. */
function applyPending(world: WorldState, w: Worker): void {
  if (w.pendingStation === undefined) return;
  if (w.state === 'off' || w.leaving) {
    w.pendingStation = undefined;
    return;
  }
  if (stationBusy(world, w)) return;
  const target = w.pendingStation;
  if (target && target !== 'office') {
    const eq = world.equipment[target];
    if (!eq) {
      w.pendingStation = undefined;
      return;
    }
    const prev = eq.operatorId && eq.operatorId !== w.id ? world.workers[eq.operatorId] : undefined;
    if (prev && stationBusy(world, prev)) return;
  }
  place(world, w, target);
}

/**
 * Stanowisko pracownika: wskazany wózek, 'office' (biurko) albo null (zdjęcie ze stanowiska).
 * Gdy jego wózek (albo wózek docelowy) jest w trakcie zadania, zmiana czeka: wózek kończy
 * zadanie, wraca na postój i dopiero wtedy człowiek się przesiada. Do tego czasu jego wózek
 * nie bierze nowej pracy. Stanowiska ustawionego przez gracza automat nie rusza do końca zmiany.
 */
export function assignOperator(world: WorldState, workerId: Id, target: Id | 'office' | null): CommandResult {
  const w = world.workers[workerId];
  if (!w) return { ok: false, reason: `Nie ma pracownika ${workerId}.` };
  if (w.state === 'off') return { ok: false, reason: `${w.name} nie jest teraz w pracy.` };
  if (w.leaving) return { ok: false, reason: `${w.name} schodzi ze zmiany.` };
  if (target === 'office' && !w.permits.includes('office')) return { ok: false, reason: `${w.name} nie ma uprawnień do biura.` };
  if (target && target !== 'office') {
    const eq = world.equipment[target];
    if (!eq) return { ok: false, reason: `Nie ma wózka ${target}.` };
    const permit = PERMIT_FOR[eq.type];
    if (!w.permits.includes(permit)) return { ok: false, reason: `${w.name} nie ma uprawnień na ${PERMIT_NAME[permit]}.` };
  }
  w.pendingStation = target;
  w.manual = true;
  applyPending(world, w);
  return { ok: true };
}

/** Koniec ostatniej przepracowanej (albo bieżącej) zmiany pracownika. */
function lastShiftEnd(w: Worker): number {
  return w.shiftStartedAt === undefined ? -Infinity : w.shiftStartedAt + SHIFT_SECONDS;
}

/**
 * Przeniesienie na inną zmianę. Nowa zmiana zaczyna się od pierwszego jej początku po 11 h
 * odpoczynku od końca ostatniej przepracowanej zmiany. Kto jest teraz w pracy, dokańcza bieżącą.
 */
export function moveWorkerShift(world: WorldState, workerId: Id, shift: Shift): CommandResult {
  const w = world.workers[workerId];
  if (!w) return { ok: false, reason: `Nie ma pracownika ${workerId}.` };
  if (w.employment === 'agency') return { ok: false, reason: `${w.name} jest z agencji na jedną zmianę – zamów agencję na inną zmianę.` };
  if (w.state !== 'off') {
    if (w.shift === shift) {
      w.nextShift = undefined;
      w.nextShiftAt = undefined;
      return { ok: true };
    }
    w.nextShift = shift;
    w.nextShiftAt = nextShiftStart(shift, lastShiftEnd(w) + REST_SECONDS);
    return { ok: true };
  }
  if (w.shift === shift) return { ok: false, reason: `${w.name} już pracuje na tej zmianie.` };
  w.shift = shift;
  w.arrivesAt = nextShiftStart(shift, Math.max(world.time, lastShiftEnd(w) + REST_SECONDS));
  return { ok: true };
}

function staffRngFor(world: WorldState): Rng {
  return world.staffRngState === undefined ? staffRng(world) : new Rng(world.staffRngState);
}

/** Kiedy przyjdą ludzie z agencji zamówieni teraz na daną zmianę. */
export function agencyArrival(time: number, shift: Shift): number {
  return nextShiftStart(shift, time + AGENCY_LEAD_SECONDS);
}

/** Zamówienie ludzi z agencji (PT albo KP) na jedną zmianę: najbliższą, która zaczyna się co najmniej 2 h od teraz. */
export function orderAgency(world: WorldState, permit: Permit, shift: Shift, count: number): CommandResult {
  if (!AGENCY_PERMITS.includes(permit)) return { ok: false, reason: 'Agencja przysyła tylko ludzi na paleciaki i wózki kompletacyjne.' };
  if (!Number.isInteger(count) || count < 1 || count > AGENCY_MAX_ORDER) return { ok: false, reason: `Naraz od 1 do ${AGENCY_MAX_ORDER} osób.` };
  const rng = staffRngFor(world);
  const arrivesAt = agencyArrival(world.time, shift);
  for (let i = 0; i < count; i++) {
    const cap = 0.8 + rng.int(0, 25) / 100;
    const w = createWorker(world, rng, { main: permit, shift, employment: 'agency', daysWorked: 0, cap });
    w.arrivesAt = arrivesAt;
    w.oneShift = true;
  }
  world.staffRngState = rng.getState();
  return { ok: true };
}

/** Kiedy przyjdzie nowo zatrudniony: od jutra, na pierwszy początek wybranej zmiany. */
export function hireArrival(time: number, shift: Shift): number {
  const tomorrow = (Math.floor(time / SECONDS_PER_DAY) + 1) * SECONDS_PER_DAY;
  return nextShiftStart(shift, tomorrow);
}

/** Rynek pracy: kandydaci na dziś (odświeżani na początku każdego dnia). */
function refreshCandidates(world: WorldState): void {
  const day = readClock(world.time).day;
  if (world.candidatesDay === day && world.candidates) return;
  const rng = staffRngFor(world);
  world.candidates = generateCandidates(rng, day);
  world.candidatesDay = day;
  world.staffRngState = rng.getState();
}

/** Zatrudnienie kandydata na wybraną zmianę – przychodzi od jutra. */
export function hireCandidate(world: WorldState, candidateId: Id, shift: Shift): CommandResult {
  const c = world.candidates?.find((x) => x.id === candidateId);
  if (!c) return { ok: false, reason: 'Tego kandydata już nie ma na rynku pracy.' };
  const rng = staffRngFor(world);
  const w = createWorker(world, rng, {
    main: c.permits[0],
    permits: c.permits,
    name: c.name,
    shift,
    employment: 'own',
    daysWorked: c.daysWorked,
    cap: c.productivityCap,
  });
  w.arrivesAt = hireArrival(world.time, shift);
  world.staffRngState = rng.getState();
  world.candidates = world.candidates!.filter((x) => x.id !== candidateId);
  return { ok: true };
}

/**
 * Zwolnienie (własny) albo odesłanie / anulowanie (agencja): w pracy – kończy bieżącą zmianę
 * i odchodzi, poza pracą – od razu.
 */
export function dismissWorker(world: WorldState, workerId: Id): CommandResult {
  const w = world.workers[workerId];
  if (!w) return { ok: false, reason: `Nie ma pracownika ${workerId}.` };
  if (w.state === 'off') {
    unseat(world, w);
    delete world.workers[w.id];
    return { ok: true };
  }
  w.released = true; // dokańcza zmianę, przy zejściu znika (goHome)
  return { ok: true };
}

export function createStaffSystem(): System {
  return (world, ctx) => tickStaff(world, ctx.dt);
}
