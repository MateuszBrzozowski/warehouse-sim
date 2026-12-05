// Wózki: przydział zadań, budowa planu ruchu i skutki faz (pobranie, odłożenie palety).
//
// Zadanie „przenieś paletę” to jeden plan:
//   jazda do gniazda źródła → skan → podniesienie wideł → pobranie → opuszczenie →
//   jazda do celu → skan → podniesienie → odłożenie → opuszczenie.
// Po odłożeniu palety wózek wyjeżdża z wąskiej alei i dopiero wtedy zgłasza koniec
// zadania – nigdy nie stoi bezczynnie w alei. Wózek bez zadania wraca na swój postój;
// nowe zadanie przerywa powrót w pół drogi.

import type { ChangeTracker, System } from '../engine';
import {
  PALLET_BASE_HEIGHT_CM,
  PALLET_BASE_WEIGHT_KG,
  type Equipment,
  type Id,
  type Location,
  type MotionPhase,
  type Pallet,
  type PickStop,
  type SimTime,
  type Task,
  type TaskType,
  type WorldState,
} from '../model/types';
import { ORDER_PICKER_SPEC, PALLET_TRUCK_SPEC, PICK_CARTON_SECONDS, PICK_STOP_SECONDS, specFor, type EquipmentSpec } from '../movement/equipment';
import { buildDrive, forkTravelSeconds, interruptDrive, sampleMotion, shiftPhase, stationaryPhase, truncatePlan } from '../movement/motion';
import { atHome, blockedCells, COMMIT_S, createTraffic, deadlocks } from '../traffic/traffic';
import { claimGroups } from '../traffic/claims';
import { avoidCells, bannedExit } from '../traffic/throughLanes';
import { crewReady, manualSeconds } from './staff';
import { cellsAt, cellsOnPhase, edgesOfCell, type CellId, type CellNet } from '../traffic/cells';
import { REACH_TRUCK } from '../movement/reachTruck';
import { inOvertake, tryOvertakes } from './overtake';
import { tryAisleShortcuts } from './shortcut';
import { againstAisleDrive } from './againstAisle';
import { findPath, type PathOptions } from '../pathing/astar';
import { aisleExitPath, nearestNode, nodeAtPoint, type Graph } from '../pathing/graph';
import { formatBayId } from '../worldgen/address';
import { cancelTask, createNextLeg, openTasks, refillsPickFace } from './tasks';
import type { CommandResult } from './yard';
import { doesTask, rolesFor } from '../wms/roles';
import { freeHandoverFor, legsToAbsorb, legWorkSeconds, ONE_TASK_WAIT_S, pickerFits, rtLimit, stopAisle, vehicleLimit, ZONE_BALANCE_EVERY_S } from '../wms/pickZones';
import { noticeIdlePickers, orderPickTasks, updatePickZones } from './pickManual';
import { heldByRoutePause } from './outbound';
import { markPickStart, recordPickPace } from '../wms/pickForecast';
import { choosePutawayLocation, pickFacesOf } from '../wms/putaway';
import { putawayAllows } from './putawayManual';
import { isReplenishWork, replenishAllows, replenishOrder } from './replenishManual';
import { cartonLoad } from '../wms/picking';
import { makeSscc } from '../worldgen/sscc';
import { palletHeightFor, palletWeightFor } from '../worldgen/skus';
import { unloadsAndChecks, unloaderMayUnload } from './inbound';

export function createReachTruck(id: string, x: number, y: number): Equipment {
  return {
    id,
    type: 'reachTruck',
    batteryPct: 100,
    speedMps: 3,
    liftSpeedMps: REACH_TRUCK.liftLoadedMps,
    maxLiftCm: REACH_TRUCK.maxLiftCm,
    status: 'available',
    x,
    y,
    heading: -Math.PI / 2,
    forkCm: REACH_TRUCK.travelForkCm,
    home: { x, y },
    motion: null,
    motionIndex: 0,
    taskId: null,
    carryingPalletId: null,
    tasksDone: 0,
  };
}

export function createPalletTruck(id: string, x: number, y: number): Equipment {
  return {
    ...createReachTruck(id, x, y),
    type: 'palletTruck',
    liftSpeedMps: PALLET_TRUCK_SPEC.liftLoadedMps,
    maxLiftCm: PALLET_TRUCK_SPEC.maxLiftCm,
    forkCm: PALLET_TRUCK_SPEC.travelForkCm,
  };
}

export function createOrderPicker(id: string, x: number, y: number): Equipment {
  return {
    ...createReachTruck(id, x, y),
    type: 'orderPicker',
    liftSpeedMps: ORDER_PICKER_SPEC.liftLoadedMps,
    maxLiftCm: ORDER_PICKER_SPEC.maxLiftCm,
    forkCm: ORDER_PICKER_SPEC.travelForkCm,
  };
}

/** Gracz ustala, czym zajmuje się reach truck albo paleciak. Bieżące zadanie wózek dokończy. */
export function setVehicleRoles(world: WorldState, vehicleId: Id, roles: TaskType[]): CommandResult {
  const eq = world.equipment[vehicleId];
  if (!eq) return { ok: false, reason: 'Nie ma takiego wózka.' };
  const all = rolesFor(eq.type);
  if (all.length === 0) return { ok: false, reason: 'Role nadaje się tylko reach truckom i paleciakom.' };
  eq.roles = all.every((r) => roles.includes(r)) ? undefined : roles.filter((r) => all.includes(r));
  // Paleciak bez rozładunku zostawia swojego TIR-a dostawy, bez załadunku – TIR-a trasy.
  if (eq.type === 'palletTruck' && !doesTask(eq, 'unload')) eq.assignedAppointmentId = null;
  if (eq.type === 'palletTruck' && !doesTask(eq, 'load')) eq.assignedRouteId = null;
  return { ok: true };
}

export function createVehicleSystem(graph: Graph): System {
  const traffic = createTraffic(graph);
  const lockedSince = new Map<Id, SimTime>();
  const toldIdle = new Map<Id, string>();
  return (world, ctx) => {
    const fleet = Object.values(world.equipment).sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const eq of fleet) completePhases(world, eq, ctx.changes);
    for (const eq of fleet) if (eq.type === 'orderPicker' && eq.taskId) rejoinLegs(world, graph, traffic.net, eq, ctx.changes);

    updatePickZones(world, ZONE_BALANCE_EVERY_S);
    assignTasks(world, graph, traffic.net, fleet, ctx.changes);
    if (world.time % ZONE_BALANCE_EVERY_S === 0) noticeIdlePickers(world, ctx.changes, toldIdle);

    // Kontrola przy rozładunku (2.12): paleciak stoi przy odstawionej palecie i ją sprawdza – nie wraca na postój
    // (trzyma odcinek pod sobą); po kontroli całej dostawy (checkMode zdjęty) wraca.
    // Schodzący ze zmiany (3.12) kończy sprawdzaną paletę i zjeżdża na postój – tam wózek przejmuje
    // następna zmiana. Wcześniej stał przy palecie: nowej palety nie weźmie, a wózka nikt nie przejmował.
    const staysAtPallet = (eq: Equipment) => !!eq.checkingAppointmentId && !!eq.checkMode && (!!eq.checkPalletId || crewReady(world, eq));
    for (const eq of fleet) if (!eq.taskId && !eq.motion && !atHome(eq) && !staysAtPallet(eq)) planReturn(world, graph, traffic.net, eq);
    tryAisleShortcuts(world, graph, traffic.net, fleet);
    traffic.step(world, fleet);
    applyLaneExits(world, graph, traffic.net, fleet);
    tryOvertakes(world, graph, traffic.net, fleet);
    resolveDeadlocks(world, graph, traffic.net, lockedSince);

    for (const eq of fleet) {
      if (eq.motion) {
        const s = sampleMotion(eq.motion, world.time);
        eq.x = s.x;
        eq.y = s.y;
        eq.heading = s.heading;
        eq.forkCm = s.forkCm;
      }
    }
  };
}

/**
 * Przydział: zadania w kolejności priorytetu, każde do najbliższego wolnego wózka
 * wymaganego typu. Zadania bez sprzętu (np. kontrola) obsługują inne podsystemy.
 */
function assignTasks(world: WorldState, graph: Graph, net: CellNet, fleet: Equipment[], changes: ChangeTracker): void {
  // Wolny = bez zadania i nie w wąskiej alei (powrót przerywamy tylko na alei głównej).
  // Wolny = bez zadania – także wózek, który właśnie skończył w alei (wyjedzie z niej do przodu).
  // W trakcie omijania nie przerywamy manewru nowym zadaniem.
  // Bez człowieka (albo gdy jest na przerwie lub schodzi ze zmiany) wózek nowej pracy nie bierze.
  const free = fleet.filter((eq) => !eq.taskId && !inOvertake(eq, world.time + COMMIT_S) && crewReady(world, eq));
  // Przyczyna postoju dotyczy tylko wolnych – reszcie (praca, przerwa, bez człowieka) ją czyścimy.
  for (const eq of fleet) if (eq.idleReason && !free.includes(eq)) eq.idleReason = null;
  if (free.length === 0) return;
  // Jak dyspozytor WMS: reach truck najpierw dostaje pracę w alei, do której nikt nie jedzie;
  // dopiero gdy takiej nie ma, staje w kolejce do zajętej alei (druga runda) – ale do jednej
  // alei jadą najwyżej dwa (jeden pracuje, drugi czeka). Trzeci poczeka na inną pracę.
  const busy = new Map<string, number>();
  // Wszystkie wózki z pracą w alei (bez względu na typ): kompletator liczy się w alejach,
  // w których ma jeszcze przystanki.
  const busyAll = new Map<string, number>();
  // Kto ma pracę w alei – do przyczyny postoju na karcie wózka („aleja A-03 pełna (KP-04, RT-02)”).
  const who = new Map<string, Id[]>();
  const mark = (t: Task) => {
    // Rozlokowanie bez limitu alei (2.12) – i nie zajmuje miejsca w limicie innym (3.12, gracz:
    // KP stały, bo aleję „zapełniły” reach trucki z rozlokowaniem, które i tak wjeżdżają bez pytania).
    if (t.type === 'putaway') return;
    if (t.requires.equipment === 'reachTruck') for (const k of new Set(taskAisles(world, t))) busy.set(k, (busy.get(k) ?? 0) + 1);
    for (const k of new Set(taskAisles(world, t, true))) {
      busyAll.set(k, (busyAll.get(k) ?? 0) + 1);
      if (t.assignedTo) who.set(k, [...(who.get(k) ?? []), t.assignedTo]);
    }
  };
  for (const t of Object.values(world.tasks)) if (t.status === 'inProgress') mark(t);
  const load = (t: Task) => (t.requires.equipment === 'reachTruck' ? Math.max(0, ...taskAisles(world, t).map((k) => busy.get(k) ?? 0)) : 0);
  const fullAisle = (t: Task) => taskAisles(world, t).find((k) => (busyAll.get(k) ?? 0) >= vehicleLimit(world, k));
  // Limit reach trucków w alei: uzupełnianie i pełna paleta – limit RT alei (domyślnie 1), przeniesienie – 2.
  const rtCap = (t: Task, k: string) => (isReplenishWork(t) ? rtLimit(world, k) : MAX_PER_AISLE);
  const rtFullAisle = (t: Task) => (t.requires.equipment === 'reachTruck' ? taskAisles(world, t).find((k) => (busy.get(k) ?? 0) >= rtCap(t, k)) : undefined);
  const fullReason = (t: Task) => {
    const k = fullAisle(t)!;
    return `aleja ${k} pełna (${(who.get(k) ?? []).join(', ')})`;
  };
  const rtReason = (t: Task) => {
    const k = rtFullAisle(t)!;
    const rts = (who.get(k) ?? []).filter((id) => world.equipment[id]?.type === 'reachTruck');
    return `w alei ${k} pracuje już ${rts.join(', ') || 'reach truck'}`;
  };
  // Zadania, które czekają na aleję albo P&D – z nich bierzemy przyczynę postoju wolnych wózków.
  const blocked: { task: Task; reason: string }[] = [];
  const tasks = openTasks(world);
  let ordered = [...tasks.filter((t) => load(t) === 0), ...tasks.filter((t) => load(t) > 0)];
  // Uzupełnianie ręcznie (etap 10c): uzupełnienia w kolejności kolejki WMS (z ręcznymi zmianami gracza).
  if (world.manual?.replenish && free.some((e) => e.type === 'reachTruck')) {
    const queue = replenishOrder(world).flatMap((id) => (world.tasks[id] ? [world.tasks[id]] : []));
    ordered = [...queue, ...ordered.filter((t) => !isReplenishWork(t))];
  }
  // Kompletacja ręcznie (etap 10d): trasy „na początek”, dobrania, potem według cut-off.
  ordered = orderPickTasks(world, ordered);
  for (const task of ordered) {
    // Rozlokowanie z podglądem WMS: miejsce wskazujemy dopiero przy pobraniu, więc zajętość alei sprawdzamy potem.
    const late = task.type === 'putaway' && !task.manualTarget;
    if (task.status !== 'open') continue;
    // Rozlokowanie (2.12, zasada użytkownika) nie ma limitu alei: ani reach trucków, ani wózków w ogóle.
    if (task.type !== 'putaway') {
      if (rtFullAisle(task)) {
        blocked.push({ task, reason: rtReason(task) });
        continue;
      }
      if (fullAisle(task)) {
        blocked.push({ task, reason: fullReason(task) });
        continue;
      }
    }
    if (heldByRoutePause(world, task)) continue;
    const type = task.requires.equipment;
    if (!type) continue;
    const pallet = task.palletId ? world.pallets[task.palletId] : undefined;
    // Kompletacja zaczyna się od P&D (dalsza część palety) albo pierwszego przystanku, przeniesienie – od palety.
    const source = task.picks
      ? world.locations[task.fromLocationId ?? task.picks[0].locationId]
      : pallet?.locationId
        ? world.locations[pallet.locationId]
        : undefined;

    const at = source ? accessOf(world, source) : null;
    let best: Equipment | null = null;
    let bestD = Infinity;
    for (const eq of free) {
      if (!canTake(world, eq, task)) continue;
      const d = at ? Math.hypot(eq.x - at.x, eq.y - at.y) : 0;
      if (d < bestD) {
        best = eq;
        bestD = d;
      }
    }
    if (!best) continue;
    if (late) {
      // Jak terminal na wózku: skan palety w buforze, WMS podaje lokację – najbliżej kompletacji w alei, gdzie jest miejsce na wózek.
      // Rezerwacja z poprzedniej próby (wózek nie ruszył) – zwalniamy, WMS wskaże od nowa.
      const prev = task.toLocationId ? world.locations[task.toLocationId] : undefined;
      if (prev && prev.reservedByTaskId === task.id) {
        prev.reservedByTaskId = null;
        changes.location(prev.id);
      }
      const target = pallet ? choosePutawayLocation(world, pallet) : null;
      if (!target) continue;
      task.toLocationId = target.id;
      target.reservedByTaskId = task.id;
      changes.location(target.id);
    }
    // Kompletator robi od razu kolejne części palety w swoich alejach – bez odstawiania na P&D.
    // Liczymy przed rezerwacją: P&D potrzebne dopiero przed pierwszą obcą aleją.
    const absorb = task.type === 'pick' && !task.toLocationId ? legsToAbsorb(best, task) : 0;
    const nextLeg = task.type === 'pick' && !task.toLocationId ? task.legs?.[absorb] : undefined;
    // Część palety, po której paleta jedzie dalej: wolne P&D następnej alei albo po drodze do niej.
    const handover = nextLeg ? freeHandoverFor(world, nextLeg.aisle, lastAisleBefore(world, task, absorb)) : null;
    if (task.type === 'pick' && !task.toLocationId && !handover && (nextLeg || !task.fieldSpotId)) {
      blocked.push({ task, reason: nextLeg ? `czeka na wolne P&D przy alei ${nextLeg.aisle}` : 'czeka na miejsce dla palety' });
      continue;
    }
    if (absorb > 0) absorbLegs(task, absorb);
    if (handover) {
      task.toLocationId = handover.id;
      handover.reservedByTaskId = task.id;
      changes.location(handover.id);
    }
    startTask(world, graph, net, best, task, changes);
    if (best.taskId) {
      best.idleReason = null;
      // „Jedno zadanie” wzięte – po nim wózek wraca do swoich alej (swojej roboty).
      if (best.oneTask && (task.type === 'pick' || isReplenishWork(task))) best.oneTask = null;
      free.splice(free.indexOf(best), 1);
      mark(task);
    }
    if (free.length === 0) return;
  }
  // Przyczyna postoju na karcie wózka (2.12): zamiast samego „Wolny” – dlaczego nie ma pracy.
  for (const eq of free) eq.idleReason = idleReasonOf(world, eq, blocked);
  giveUpOneTask(world, free, changes);
}

/** „Jedno zadanie”, którego kompletator nie wziął w ONE_TASK_WAIT_S: rezygnuje i mówi graczowi czemu. */
function giveUpOneTask(world: WorldState, free: Equipment[], changes: ChangeTracker): void {
  for (const eq of free) {
    const one = eq.oneTask;
    if (!one || world.time - one.since < ONE_TASK_WAIT_S) continue;
    const why = eq.idleReason && eq.idleReason !== 'brak pracy' ? eq.idleReason : `w ${one.aisle} nie ma teraz nic, co mógłby wziąć`;
    eq.oneTask = null;
    changes.notice(`${eq.id} nie wziął zadania w ${one.aisle} – ${why}. ${eq.type === 'reachTruck' ? 'Wraca do swojej roboty' : 'Wraca do swoich alej'}.`);
  }
}

/**
 * Dokleja `n` kolejnych części palety do zadania (2.12): przystanki dochodzą na koniec, a gdy
 * nie zostaje żadna dalsza część – paleta jedzie od razu na pole trasy (zarezerwowane dla zadania).
 */
function absorbLegs(task: Task, n: number): void {
  const legs = task.legs ?? [];
  task.picks = [...(task.picks ?? []), ...legs.slice(0, n).flatMap((l) => l.picks.map((p) => ({ ...p })))];
  const rest = legs.slice(n);
  if (rest.length) task.legs = rest;
  else {
    delete task.legs;
    if (task.fieldSpotId) task.toLocationId = task.fieldSpotId;
  }
}

/** Aleja, w której kompletator skończy przed odstawieniem: ostatnia z `absorb` doklejanych części albo ostatni przystanek. */
function lastAisleBefore(world: WorldState, task: Task, absorb: number): string | null {
  if (absorb > 0) return task.legs?.[absorb - 1]?.aisle ?? null;
  const last = task.picks?.[task.picks.length - 1];
  return last ? stopAisle(world, last) : null;
}

/** Czy wolny wózek może wziąć to zadanie (typ, role, przydziały gracza i automatu). */
function canTake(world: WorldState, eq: Equipment, task: Task): boolean {
  if (eq.type !== task.requires.equipment) return false;
  if (task.preferredVehicleId && eq.id !== task.preferredVehicleId) return false;
  // Operator paleciaka kontroluje palety dostawy (etap 10a) – nie jeździ; chyba że rozładowuje
  // tego samego TIR-a (2.12) – wtedy jeździ po palety, gdy nie sprawdza.
  if (eq.checkingAppointmentId && !(task.appointmentId && unloadsAndChecks(eq) && unloaderMayUnload(world, eq))) return false;
  // Role reach trucka są wyłączne; zadanie dla wskazanego wózka (gracz) je omija.
  // „Jedno zadanie” w alei też je omija (RT bez roli uzupełniania – decyzja gracza).
  if (!task.preferredVehicleId && !(eq.oneTask && isReplenishWork(task)) && !doesTask(eq, task.type)) return false;
  // Kompletator bierze tylko palety ze swojej strefy kompletacji.
  if (!pickerFits(world, eq, task)) return false;
  // Paleciak rozładowuje tylko TIR-a, do którego jest przypisany…
  if (task.appointmentId && eq.assignedAppointmentId !== task.appointmentId) return false;
  // …a ładuje tylko TIR-a trasy, do której jest przypisany.
  if (task.routeId && eq.assignedRouteId !== task.routeId) return false;
  // Rozlokowanie: tylko przydzielona dostawa (gracz albo automat z podziałem na dostawy).
  if (!putawayAllows(world, eq, task)) return false;
  // Uzupełnianie ręcznie: tylko wózki z rolą „uzupełniaj” (ze strefą) albo wskazany przez gracza.
  return replenishAllows(world, eq, task);
}

/** Dlaczego wolny wózek stoi: zablokowane zadanie, które mógłby wziąć, czekanie na palety dostawy albo brak pracy. */
function idleReasonOf(world: WorldState, eq: Equipment, blocked: { task: Task; reason: string }[]): string {
  const b = blocked.find((x) => canTake(world, eq, x.task));
  if (b) return b.reason;
  if (eq.putawayAppointmentId) {
    const a = world.appointments[eq.putawayAppointmentId];
    const pallets = a ? a.palletIds.map((id) => world.pallets[id]).filter((p) => !!p) : [];
    const onTrailer = pallets.filter((p) => p.locationId === a!.dockId).length;
    const unchecked = pallets.filter((p) => p.status === 'inbound' && p.locationId !== a!.dockId).length;
    if (unchecked > 0) return `czeka na kontrolę palet dostawy ${eq.putawayAppointmentId} (${unchecked} w buforze)`;
    if (onTrailer > 0) return `czeka na rozładunek dostawy ${eq.putawayAppointmentId} (${onTrailer} na naczepie)`;
    return `czeka na palety dostawy ${eq.putawayAppointmentId}`;
  }
  return 'brak pracy';
}

/** Ręczne owijanie palety wysyłkowej folią na polu (s). */
export const WRAP_SECONDS = 60;

/** Po tylu sekundach wzajemnego czekania (zakleszczenie) jeden z wózków jedzie objazdem. */
const DEADLOCK_AFTER_S = 3;
/** Wózek ruszający objazdem stoi jeszcze chwilę – w następnym kroku zajmie odcinki nowej trasy. */
const DETOUR_PAUSE_S = 1;

/**
 * Zakleszczenia (wózki czekają na siebie w kółko, np. czołowo w rzędzie bufora): gdy trwa
 * dłużej niż DEADLOCK_AFTER_S, wózek o najniższym numerze, dla którego jest objazd, przelicza
 * trasę z pominięciem zajętych odcinków. Gdy objazdu nie ma dla nikogo, czekają dalej.
 */
function resolveDeadlocks(world: WorldState, graph: Graph, net: CellNet, since: Map<Id, SimTime>): void {
  const st = world.traffic;
  if (!st) return;
  const now = world.time;
  const groups = deadlocks(st);
  const locked = new Set(groups.flat());
  for (const id of [...since.keys()]) if (!locked.has(id)) since.delete(id);
  for (const g of groups) {
    for (const id of g) if (!since.has(id)) since.set(id, now);
    if (g.some((id) => now - since.get(id)! < DEADLOCK_AFTER_S)) continue;
    const done = g.some((id) => world.equipment[id] && detour(world, graph, net, world.equipment[id], blockedCells(st, id)));
    if (done) for (const x of g) since.delete(x);
  }
}

/**
 * Objazd: wózek czekający przed zajętymi odcinkami jedzie do celu bieżącej jazdy inną drogą.
 * Plan dalej (praca u celu, kolejne jazdy) zostaje, tylko przesunięty w czasie.
 */
function detour(world: WorldState, graph: Graph, net: CellNet, eq: Equipment, blocked: CellId[]): boolean {
  if (!eq.motion || blocked.length === 0) return false;
  const now = world.time;
  const phases = eq.motion.phases;
  // Postój jest dokładany po sekundzie (traffic.holdAt), więc pod motionIndex leży zwykle kawałek
  // kończący się właśnie teraz – bierzemy ten, który trwa w chwili przesądzonej (3.12: bez tego
  // objazd przy kole czekania prawie nigdy nie ruszał i zakleszczenia w buforze WB stały na zawsze).
  let i = eq.motionIndex;
  while (phases[i]?.kind === 'wait' && phases[i].end < now + COMMIT_S && phases[i + 1]?.kind === 'wait') i++;
  const cur = phases[i];
  // Objazd zaczyna się po chwili przesądzonej – wózek musi do tego czasu stać.
  if (!cur || cur.kind !== 'wait' || cur.end < now + COMMIT_S) return false;
  let d = i;
  while (phases[d]?.kind === 'wait') d++;
  const drive = phases[d];
  if (!drive || drive.kind !== 'drive' || !drive.points?.length) return false;
  const last = drive.points[drive.points.length - 1];
  const dest = nodeAtPoint(graph, last.x, last.y);
  if (dest === undefined) return false;
  const banned = new Set(blocked.flatMap((c) => edgesOfCell(net, c)).map(([a, b]) => `${a}>${b}`));
  const from = routeFrom(graph, eq, now, dest, (a, b) => banned.has(`${a}>${b}`));
  if (!from) return false;
  const start = now + COMMIT_S + DETOUR_PAUSE_S;
  const nd = buildDrive(graph, from.path, start, drive.loaded, drive.forkFrom, from.start, specFor(eq.type), from.heading);
  if (!nd) return false;
  const visits = cellsOnPhase(net, nd);
  if (visits.some((v) => blocked.includes(v.cell))) return false;
  // Objazd, którego pierwsza grupa odcinków jest zajęta przez inny wózek, nic nie da – wózek stanąłby
  // w nowym kole i co kilka sekund brał objazd z powrotem (3.12, seed 11: dwa wózki czołowo w pasie WB,
  // a objazd zawsze brał ten o niższym numerze). Wtedy próbuje następny wózek z koła.
  const holder = world.traffic?.holder ?? {};
  if ((claimGroups(net, visits)[0] ?? []).some((v) => holder[v.cell] !== undefined && holder[v.cell] !== eq.id)) return false;
  nd.event = drive.event;
  nd.locationId = drive.locationId;
  const shift = nd.end - drive.end;
  eq.motion = { phases: [...phases.slice(0, i), { ...cur, end: start }, nd, ...phases.slice(d + 1).map((p) => shiftPhase(p, shift))] };
  return true;
}

/** Ile reach trucków naraz może mieć pracę w jednej wąskiej alei (jeden w środku, jeden w kolejce). */
const MAX_PER_AISLE = 2;
// Uzupełnianie i pełna paleta: limit RT alei (domyślnie 1, 2.12), a wszystkie wózki z pracą
// w alei naraz: limit KP + limit RT (4.12, limity alej gracza – `pickZones.ts`). Zadanie, które
// wjechałoby do pełnej alei, czeka w kolejce. Chroni przed korkiem w kółko: aleje robocze są
// jednokierunkowe, więc zapchane sąsiednie aleje z łącznikami tworzą zamknięte koło.

/**
 * Wąskie aleje regałów, do których zadanie wjedzie (źródło, cel, przystanki kompletacji).
 * `remaining`: tylko przystanki kompletacji, na których wózek jeszcze nie był.
 */
function taskAisles(world: WorldState, task: Task, remaining = false): string[] {
  const ids = task.picks ? task.picks.filter((p) => !remaining || !p.done).map((p) => p.locationId) : [];
  const pallet = task.palletId ? world.pallets[task.palletId] : undefined;
  if (task.fromLocationId) ids.push(task.fromLocationId);
  else if (pallet?.locationId) ids.push(pallet.locationId);
  if (task.toLocationId) ids.push(task.toLocationId);
  const keys: string[] = [];
  for (const id of ids) {
    const l = world.locations[id];
    if (l && (l.type === 'pick' || l.type === 'reserve')) keys.push(`${l.zone}-${String(l.aisle).padStart(2, '0')}`);
  }
  return keys;
}

/** Obsługuje fazy, które już się skończyły, i ich skutki w świecie. */
function completePhases(world: WorldState, eq: Equipment, changes: ChangeTracker): void {
  const motion = eq.motion;
  if (!motion) return;
  while (eq.motionIndex < motion.phases.length && motion.phases[eq.motionIndex].end <= world.time) {
    applyEvent(world, eq, motion.phases[eq.motionIndex], changes);
    eq.motionIndex++;
  }
  if (eq.motionIndex >= motion.phases.length) {
    const end = sampleMotion(motion, Infinity);
    eq.x = end.x;
    eq.y = end.y;
    eq.heading = end.heading;
    eq.forkCm = end.forkCm;
    eq.motion = null;
    eq.motionIndex = 0;
    eq.status = eq.taskId ? 'inUse' : 'available';
  }
}

function applyEvent(world: WorldState, eq: Equipment, phase: MotionPhase, changes: ChangeTracker): void {
  if (!phase.event) return;
  const task = eq.taskId ? world.tasks[eq.taskId] : undefined;
  if (!task) return;
  const pallet = task.palletId ? world.pallets[task.palletId] : undefined;

  if (phase.event === 'take' && pallet && pallet.locationId) {
    const source = world.locations[pallet.locationId];
    if (source) {
      source.palletIds = source.palletIds.filter((id) => id !== pallet.id);
      changes.location(source.id);
    }
    pallet.locationId = null;
    pallet.carriedBy = eq.id;
    eq.carryingPalletId = pallet.id;
    changes.pallet(pallet.id);
  } else if (phase.event === 'put' && pallet && task.toLocationId) {
    const target = world.locations[task.toLocationId];
    // Dobranie na stojącą paletę sklepu: kartony przechodzą na nią, paleta z wideł znika.
    const into = task.mergeIntoPalletId ? world.pallets[task.mergeIntoPalletId] : undefined;
    if (target.type === 'staging' && into && into.locationId === target.id) {
      mergeOnto(world, pallet, into, changes);
      eq.carryingPalletId = null;
      changes.location(target.id);
      return;
    }
    if ((task.type === 'replenish' || task.type === 'move') && refillsPickFace(pallet, target)) mergeLeftovers(world, target, pallet, changes);
    target.palletIds = [...target.palletIds, pallet.id];
    target.reservedByTaskId = null;
    pallet.locationId = target.id;
    pallet.carriedBy = null;
    // Odłożona na regał paleta jest na stanie (rozlokowanie zakończone), na polu – czeka na wysyłkę.
    if (target.type === 'reserve' || target.type === 'pick') pallet.status = 'stored';
    else if (target.type === 'staging') {
      pallet.status = 'outbound';
      if (task.orderId) pallet.orderId = task.orderId;
    }
    // Pełna paleta producenta na polu trasy: cała linia zamówienia zebrana.
    if (task.type === 'fullPallet' && task.orderId && pallet.skuId) {
      const line = world.orders[task.orderId]?.lines.find((l) => l.skuId === pallet.skuId);
      if (line) line.picked += pallet.lines.reduce((s, l) => s + l.cartons, 0);
    }
    eq.carryingPalletId = null;
    changes.location(target.id);
    changes.pallet(pallet.id);
  } else if (phase.event === 'pick' && pallet && task.picks && phase.stopIndex !== undefined) {
    pickCartons(world, task, task.picks[phase.stopIndex], pallet, changes);
  } else if (phase.event === 'done') {
    // Paleta na P&D: dalsza część palety dla kompletatora następnej podstrefy.
    if (task.type === 'pick' && task.legs?.length) createNextLeg(world, task, changes);
    recordPickPace(world, task);
    task.status = 'done';
    delete world.tasks[task.id];
    eq.taskId = null;
    eq.tasksDone++;
  }
}

/** Kartony z palety dobrania przechodzą na paletę sklepu na polu (ta sama partia – jedna linia). */
function mergeOnto(world: WorldState, from: Pallet, into: Pallet, changes: ChangeTracker): void {
  for (const l of from.lines) {
    const same = into.lines.find((x) => x.skuId === l.skuId && x.batch === l.batch);
    if (same) same.cartons += l.cartons;
    else into.lines.push({ ...l });
  }
  const load = cartonLoad(world, into.lines);
  into.heightCm = Math.round(PALLET_BASE_HEIGHT_CM + load.heightCm);
  into.weightKg = Math.round(PALLET_BASE_WEIGHT_KG + load.weightKg);
  delete world.pallets[from.id];
  changes.pallet(from.id);
  changes.pallet(into.id);
}

interface Departure {
  path: number[];
  start?: { x: number; y: number };
  heading: number;
}

/**
 * Trasa od miejsca, w którym wózek jest w chwili t, do węzła `to`. Gdy przerywa jazdę
 * w pół odcinka, jedzie dalej przed siebie; zawraca w miejscu tylko, gdy inaczej się nie da.
 */
function routeFrom(graph: Graph, eq: Equipment, t: SimTime, to: number, avoid?: (a: number, b: number) => boolean): Departure | null {
  const phases = eq.motion?.phases ?? [];
  const heading = eq.motion ? sampleMotion(eq.motion, t).heading : eq.heading;
  let i = eq.motionIndex;
  // Faza trwająca w chwili t; czekanie w pół pasa: ruszamy z miejsca postoju.
  while (phases[i] && phases[i].end <= t && phases[i + 1]) i++;
  while (phases[i]?.kind === 'wait' && phases[i + 1]) i++;
  const phase = phases[i];
  if (phase?.kind === 'drive' && phase.points) {
    const at = Math.max(t, phase.start);
    const cut = interruptDrive(phase, at);
    if (cut) {
      const here = nodeAtPoint(graph, cut.x, cut.y);
      if (here !== undefined) {
        const path = findPath(graph, here, to, avoid, pathOpts(eq));
        return path ? { path, heading } : null;
      }
      const ahead = nodeAtPoint(graph, cut.next.x, cut.next.y) ?? nearestNode(graph, cut.next.x, cut.next.y);
      const behindPoint = [...phase.points]
        .reverse()
        .find((p) => p.t <= at && Math.hypot(p.x - cut.x, p.y - cut.y) > 1e-6);
      const behind = behindPoint ? nodeAtPoint(graph, behindPoint.x, behindPoint.y) : undefined;
      const start = { x: cut.x, y: cut.y };
      // Zawracanie w pół drogi tylko wtedy, gdy przed siebie nie da się dojechać
      // (przepis: zawraca się na skrzyżowaniu, nie w środku drogi).
      for (const node of [ahead, behind]) {
        if (node === undefined) continue;
        const path = findPath(graph, node, to, avoid, pathOpts(eq));
        if (path) return { path, start, heading };
      }
      return null;
    }
  }
  const pos = eq.motion ? sampleMotion(eq.motion, t) : eq;
  const exact = nodeAtPoint(graph, pos.x, pos.y);
  // Poza węzłem (np. wózek postawiony ręcznie): najpierw dojazd do najbliższego węzła.
  const here = exact ?? nearestNode(graph, pos.x, pos.y);
  const path = findPath(graph, here, to, avoid, pathOpts(eq));
  if (!path) return null;
  return exact !== undefined ? { path, heading } : { path, heading, start: { x: pos.x, y: pos.y } };
}

/**
 * Trasa z miejsca wózka z zasadą wyjazdu z pasa przelotowego WB (traffic/throughLanes.ts): kto ma
 * kogoś za sobą albo czekającego na wjazd, wyjeżdża drugim wylotem. Gdy tamtędy nie ma drogi – zwykła trasa.
 */
function routeOut(world: WorldState, graph: Graph, net: CellNet, eq: Equipment, t: SimTime, to: number): Departure | null {
  const pos = eq.motion ? sampleMotion(eq.motion, t) : eq;
  const banned = bannedExit(world, net, eq, pos);
  const avoid = banned ? avoidCells(net, banned) : undefined;
  const out = junctionExit(graph, net, eq, t);
  if (out) {
    const rest = findPath(graph, out.nodes[out.nodes.length - 1], to, undefined, pathOpts(eq));
    if (rest) return { path: [...out.nodes, ...rest.slice(1)], start: out.start, heading: out.heading };
  }
  return (avoid && routeFrom(graph, eq, t, to, avoid)) || routeFrom(graph, eq, t, to);
}

/**
 * Nowy plan na skrzyżowaniu (5.12, zasada użytkownika): wózek najpierw z niego zjeżdża tak,
 * jak planował – starą trasą do pierwszego węzła za kratką tego skrzyżowania – i dopiero stamtąd
 * jedzie do nowego celu. Skrzyżowanie dostał na przejazd w starym kierunku; skręt z jego środka
 * w zajęty pas blokował wyjazd z tego pasa (wolny RT-09 dostał paletę z PZ-16 w połowie
 * skrzyżowania i stanął w nim, czekając na RT-06 w pasie; seed 5, „na czas”, 10:38).
 * Zwraca węzły starej trasy do zjazdu (i punkt startu, gdy wózek jest między węzłami) albo null,
 * gdy wózek nie jest na skrzyżowaniu.
 */
function junctionExit(graph: Graph, net: CellNet, eq: Equipment, t: SimTime): { nodes: number[]; start?: { x: number; y: number }; heading: number } | null {
  const phases = eq.motion?.phases ?? [];
  let i = eq.motionIndex;
  while (phases[i] && phases[i].end <= t && phases[i + 1]) i++;
  while (phases[i]?.kind === 'wait' && phases[i + 1]) i++;
  const phase = phases[i];
  if (phase?.kind !== 'drive' || !phase.points) return null;
  const at = Math.max(t, phase.start);
  const cut = interruptDrive(phase, at);
  if (!cut) return null;
  const heading = sampleMotion({ phases: [phase] }, at).heading;
  const junctions = (x: number, y: number, h: number) => cellsAt(net, x, y, h).filter((c) => net.cells.get(c)?.kind === 'junction');
  const current = new Set(junctions(cut.x, cut.y, heading));
  if (current.size === 0) return null;
  // Za tym skrzyżowaniem, na którym stoi – następny węzeł może już być kolejnym skrzyżowaniem
  // (na alei głównej prawie każdy węzeł nim jest); do niego wózek zgłosi się normalnie.
  const inJunction = (x: number, y: number, h: number) => junctions(x, y, h).some((c) => current.has(c));
  const here = nodeAtPoint(graph, cut.x, cut.y);
  const nodes: number[] = here !== undefined ? [here] : [];
  let prev = { x: cut.x, y: cut.y };
  for (const p of phase.points) {
    if (p.t <= at + 1e-9) continue;
    const node = nodeAtPoint(graph, p.x, p.y);
    const h = Math.atan2(p.y - prev.y, p.x - prev.x);
    prev = p;
    if (node === undefined) continue;
    if (nodes[nodes.length - 1] !== node) nodes.push(node);
    if (!inJunction(p.x, p.y, h)) return here !== undefined ? { nodes, heading } : { nodes, start: { x: cut.x, y: cut.y }, heading };
  }
  return null;
}

/**
 * Zasada wyjazdu z pasa WB także dla wózka, który już czeka na wyjazd: gdy za nim ktoś wjechał
 * albo ktoś czeka na wjazd z tej strony, którą chce wyjechać – zmienia stronę (objazd drugim wylotem).
 */
function applyLaneExits(world: WorldState, graph: Graph, net: CellNet, fleet: Equipment[]): void {
  for (const eq of fleet) {
    if (!eq.motion) continue;
    const phases = eq.motion.phases;
    const cur = phases[eq.motionIndex];
    if (cur?.kind !== 'wait') continue;
    const banned = bannedExit(world, net, eq, eq);
    if (!banned || banned.length === 0) continue;
    let d = eq.motionIndex;
    while (phases[d]?.kind === 'wait') d++;
    const drive = phases[d];
    if (drive?.kind !== 'drive') continue;
    const set = new Set(banned);
    if (!cellsOnPhase(net, drive).some((v) => set.has(v.cell))) continue;
    detour(world, graph, net, eq, banned);
  }
}

/** Gdzie staje wózek, żeby obsłużyć lokację: przed gniazdem albo w punkcie dojazdu (naczepa). */
export interface AccessPoint {
  x: number;
  y: number;
  heading: number;
}

export function accessOf(world: WorldState, loc: Location): AccessPoint | null {
  if (loc.access) return loc.access;
  const bay = world.layout.bays[formatBayId(loc)];
  if (!bay) return null;
  // Przodem do regału: lewy rząd leży nad aleją (mniejsze y), prawy pod nią.
  return { x: bay.accessX, y: bay.accessY, heading: bay.side === 'left' ? -Math.PI / 2 : Math.PI / 2 };
}

/**
 * Gdzie wózek naprawdę staje: węzeł postoju na torze (na drodze dwukierunkowej –
 * na pasie po stronie lokacji, nie na osi drogi), z kierunkiem do lokacji.
 */
function standOf(graph: Graph, at: AccessPoint | null): AccessPoint | null {
  if (!at) return null;
  const node = nodeAtPoint(graph, at.x, at.y);
  if (node === undefined) return at;
  const n = graph.nodes[node];
  return { x: n.x, y: n.y, heading: at.heading };
}

/** Opcje trasy wózka: kompletujący jeździ też przez cudze aleje (sprawdza je przed wlotem – shortcut.ts). */
export function pathOpts(eq: Equipment): PathOptions | undefined {
  return eq.type === 'orderPicker' ? { throughAisles: true } : undefined;
}

/** Czas przejazdu trasą (s) albo Infinity, gdy dojazdu nie ma. */
function pathSeconds(graph: Graph, from: number | undefined, to: number | undefined, opts?: PathOptions): number {
  if (from === undefined || to === undefined) return 0;
  const path = findPath(graph, from, to, undefined, opts);
  if (!path) return Infinity;
  let s = 0;
  for (let i = 1; i < path.length; i++) {
    const e = graph.adjacency[path[i - 1]].find((q) => q.to === path[i]);
    if (e) s += e.length / e.speedMps;
  }
  return s;
}

/**
 * Postój przy lokacji z bliższej strony (P&D ma dwa dojazdy: z końcówki alei k i alei k-1,
 * zasady 4.12): ta strona, przez którą droga od `from` do lokacji i od niej do `next` jest krótsza.
 * Podejmujący z przystankami w alei k wybierze więc alei k, wyjeżdżający z k-1 – alei k-1.
 */
function standNear(world: WorldState, graph: Graph, eq: Equipment, loc: Location, from?: number, next?: number): AccessPoint | null {
  const main = standOf(graph, accessOf(world, loc));
  if (!loc.accessAlt || !main) return main;
  const alt = standOf(graph, loc.accessAlt);
  if (!alt) return main;
  const cost = (at: AccessPoint) => {
    const node = nodeAtPoint(graph, at.x, at.y);
    if (node === undefined) return Infinity;
    return pathSeconds(graph, from, node, pathOpts(eq)) + pathSeconds(graph, node, next, pathOpts(eq));
  };
  return cost(alt) < cost(main) ? alt : main;
}

/** Węzeł, z którego wózek rusza w chwili t (do wyboru strony P&D). */
function nodeOfVehicle(graph: Graph, eq: Equipment, t: SimTime): number {
  const pos = eq.motion ? sampleMotion(eq.motion, t) : eq;
  return nodeAtPoint(graph, pos.x, pos.y) ?? nearestNode(graph, pos.x, pos.y);
}

function startTask(world: WorldState, graph: Graph, net: CellNet, eq: Equipment, task: Task, changes: ChangeTracker): void {
  if (task.type === 'pick') {
    startPickTask(world, graph, net, eq, task, changes);
    return;
  }
  const pallet = task.palletId ? world.pallets[task.palletId] : undefined;
  const source = pallet?.locationId ? world.locations[pallet.locationId] : undefined;
  const target = task.toLocationId ? world.locations[task.toLocationId] : undefined;
  const startNode = nodeOfVehicle(graph, eq, world.time + COMMIT_S);
  const atSource = source ? standNear(world, graph, eq, source, startNode) : null;
  const sourceStop = atSource ? nodeAtPoint(graph, atSource.x, atSource.y) : undefined;
  const atTarget = target ? standNear(world, graph, eq, target, sourceStop) : null;
  const targetStop = atTarget ? nodeAtPoint(graph, atTarget.x, atTarget.y) : undefined;
  if (!pallet || !source || !target || !atSource || !atTarget || sourceStop === undefined || targetStop === undefined) {
    cancelTask(world, task, changes);
    return;
  }

  // Nowy plan od chwili przesądzonej; do niej wózek jedzie dotychczasowym.
  const now = world.time + COMMIT_S;
  const from = routeOut(world, graph, net, eq, now, sourceStop);
  const toTarget = findPath(graph, sourceStop, targetStop, undefined, pathOpts(eq));
  if (!from || !toTarget) {
    cancelTask(world, task, changes);
    return;
  }

  const spec = specFor(eq.type);
  const travel = spec.travelForkCm;
  const phases: MotionPhase[] = [];
  let t = now;
  const push = (p: MotionPhase | null) => {
    if (!p) return;
    phases.push(p);
    t = p.end;
  };
  const fork = (fromCm: number, toCm: number, loaded: boolean) => forkTravelSeconds(fromCm, toCm, loaded, spec);

  // --- po paletę ---
  // Nowe zadanie tuż po odłożeniu palety: widły są jeszcze w górze (opuszczanie należało do
  // poprzedniego planu). Najpierw opuszczenie na miejscu, potem jazda – inaczej wózek jechałby
  // przez halę z widłami w górze i przez całą jazdę trzymał strefę bezpieczeństwa wokół miejsca
  // startu (aleja, którą właśnie opuścił, stała zablokowana dla innych).
  const here = eq.motion ? sampleMotion(eq.motion, now) : { x: eq.x, y: eq.y, heading: eq.heading, forkCm: eq.forkCm };
  if (here.forkCm > travel + 1) push(stationaryPhase('lower', t, fork(here.forkCm, travel, false), here, here.forkCm, travel, false));
  push(buildDrive(graph, from.path, t, false, phases.length ? travel : here.forkCm, from.start, spec, from.heading));
  const forkStart = phases.length ? travel : eq.forkCm;
  push(stationaryPhase('scan', t, manualSeconds(world, eq, spec.scanSeconds), atSource, forkStart, forkStart, false, { locationId: source.id }));
  const takeAt = Math.min(source.beamHeightCm + 5, spec.maxLiftCm); // widły pod paletą
  push(stationaryPhase('lift', t, fork(forkStart, takeAt, false), atSource, forkStart, takeAt, false, { locationId: source.id }));
  push(stationaryPhase('forks', t, spec.forksSeconds, atSource, takeAt, takeAt, false, { locationId: source.id, event: 'take' }));
  push(stationaryPhase('lower', t, fork(takeAt, travel, true), atSource, takeAt, travel, true, { locationId: source.id }));

  // --- do celu ---
  push(buildDrive(graph, toTarget, t, true, travel, undefined, spec, atSource.heading));
  push(stationaryPhase('scan', t, manualSeconds(world, eq, spec.scanSeconds), atTarget, travel, travel, true, { locationId: target.id }));
  const putAt = Math.min(target.beamHeightCm + spec.placeClearanceCm, spec.maxLiftCm);
  push(stationaryPhase('lift', t, fork(travel, putAt, true), atTarget, travel, putAt, true, { locationId: target.id }));
  push(stationaryPhase('forks', t, spec.forksSeconds, atTarget, putAt, putAt, true, { locationId: target.id, event: 'put' }));
  push(stationaryPhase('lower', t, fork(putAt, travel, false), atTarget, putAt, travel, false, { locationId: target.id }));

  // --- wyjazd z wąskiej alei; koniec zadania dopiero na alei głównej ---
  // Koniec zadania zaraz po odłożeniu palety. Dalej to już zwykły powrót (wyjazd z alei
  // do przodu i w stronę stanowiska), który przerwie pierwsze nowe zadanie.
  phases[phases.length - 1].event = 'done';
  pushReturnTail(graph, net, eq, targetStop, phases, push, spec, travel);

  adoptPlan(eq, phases, now);
  eq.taskId = task.id;
  eq.status = 'inUse';
  task.assignedTo = eq.id;
  task.status = 'inProgress';
}

/**
 * Kompletacja: pusta paleta na widłach od startu, potem przystanki w kolejności ścieżki
 * (jazda, skan, zdjęcie kartonów), na końcu odstawienie palety na pole odkładcze trasy.
 * Kilka przystanków w jednej alei to jeden wjazd – rezerwacja alei liczy pobyt od wjazdu do wyjazdu.
 */
function startPickTask(world: WorldState, graph: Graph, net: CellNet, eq: Equipment, task: Task, changes: ChangeTracker): void {
  const picks = task.picks ?? [];
  const target = task.toLocationId ? world.locations[task.toLocationId] : undefined;
  // Paleta już na widłach (doklejone części w trakcie – `rejoinLegs`): dalej tylko przystanki, na których jeszcze nie był.
  const waiting = task.palletId ? world.pallets[task.palletId] : undefined;
  const carried = !!waiting && waiting.carriedBy === eq.id;
  const stops = picks
    .map((p, index) => {
      const loc = world.locations[p.locationId];
      const at = loc ? standOf(graph, accessOf(world, loc)) : null;
      return { loc, at, node: at ? nodeAtPoint(graph, at.x, at.y) : undefined, index };
    })
    .filter((s) => !carried || !picks[s.index].done);
  const lastStop = stops.length ? stops[stops.length - 1].node : undefined;
  const atTarget = target ? standNear(world, graph, eq, target, lastStop) : null;
  const targetStop = atTarget ? nodeAtPoint(graph, atTarget.x, atTarget.y) : undefined;
  if (!target || !atTarget || targetStop === undefined || stops.length === 0 || stops.some((s) => !s.at || s.node === undefined)) {
    cancelTask(world, task, changes);
    return;
  }
  const now = world.time + COMMIT_S;
  // Dalsza część palety: najpierw po paletę na P&D.
  const source = !carried && task.fromLocationId ? world.locations[task.fromLocationId] : undefined;
  let atSource = source ? standNear(world, graph, eq, source, nodeOfVehicle(graph, eq, now), stops[0].node) : null;
  let sourceStop = atSource ? nodeAtPoint(graph, atSource.x, atSource.y) : undefined;
  if (source && (!waiting || waiting.locationId !== source.id || !atSource || sourceStop === undefined)) {
    cancelTask(world, task, changes);
    return;
  }
  const spec = specFor(eq.type);
  const travel = spec.travelForkCm;
  // Skończył na końcu alei, a zadanie zaczyna się w tej samej alei: pod prąd, gdy aleja pusta (againstAisle.ts).
  let back: MotionPhase | null = null;
  if (source) {
    for (const at of [standOf(graph, accessOf(world, source)), source.accessAlt ? standOf(graph, source.accessAlt) : null]) {
      const node = at ? nodeAtPoint(graph, at.x, at.y) : undefined;
      if (!at || node === undefined) continue;
      back = againstAisleDrive(world, graph, net, eq, now, node, false, travel, spec);
      if (back) {
        atSource = at;
        sourceStop = node;
        break;
      }
    }
  } else back = againstAisleDrive(world, graph, net, eq, now, stops[0].node!, true, travel, spec);
  const from = back ? null : routeOut(world, graph, net, eq, now, source ? sourceStop! : stops[0].node!);
  const toFirst = source ? findPath(graph, sourceStop!, stops[0].node!, undefined, pathOpts(eq)) : null;
  if (source && !toFirst) {
    cancelTask(world, task, changes);
    return;
  }
  const legs: number[][] = [];
  for (let i = 1; i < stops.length; i++) {
    const leg = stops[i].node === stops[i - 1].node ? [stops[i].node!] : findPath(graph, stops[i - 1].node!, stops[i].node!, undefined, pathOpts(eq));
    if (!leg) break;
    legs.push(leg);
  }
  const toTarget = findPath(graph, stops[stops.length - 1].node!, targetStop, undefined, pathOpts(eq));
  if ((!from && !back) || legs.length !== stops.length - 1 || !toTarget) {
    cancelTask(world, task, changes);
    return;
  }

  // Pierwsza część: pusta paleta wysyłkowa na widłach. Dalsza – paleta czeka na P&D.
  if (!source && !carried) {
    const pallet: Pallet = {
      id: makeSscc(world.nextSsccNo++),
      skuId: null,
      lines: [],
      heightCm: PALLET_BASE_HEIGHT_CM,
      weightKg: PALLET_BASE_WEIGHT_KG,
      status: 'picking',
      locationId: null,
      carriedBy: eq.id,
    };
    world.pallets[pallet.id] = pallet;
    changes.pallet(pallet.id);
    task.palletId = pallet.id;
    eq.carryingPalletId = pallet.id;
  }
  const order = task.orderId ? world.orders[task.orderId] : undefined;
  if (order && (order.status === 'new' || order.status === 'released')) order.status = 'picking';

  const phases: MotionPhase[] = [];
  let t = now;
  const push = (p: MotionPhase | null) => {
    if (!p) return;
    phases.push(p);
    t = p.end;
  };

  if (source) {
    push(back ?? buildDrive(graph, from!.path, t, false, travel, from!.start, spec, from!.heading));
    push(stationaryPhase('scan', t, manualSeconds(world, eq, spec.scanSeconds), atSource!, travel, travel, false, { locationId: source.id }));
    push(stationaryPhase('forks', t, spec.forksSeconds, atSource!, travel, travel, false, { locationId: source.id, event: 'take' }));
    push(buildDrive(graph, toFirst!, t, true, travel, undefined, spec, atSource!.heading));
  } else {
    push(back ?? buildDrive(graph, from!.path, t, true, travel, from!.start, spec, from!.heading));
  }
  stops.forEach((s, i) => {
    if (i > 0 && legs[i - 1].length > 1) push(buildDrive(graph, legs[i - 1], t, true, travel, undefined, spec, stops[i - 1].at!.heading));
    push(stationaryPhase('scan', t, manualSeconds(world, eq, spec.scanSeconds), s.at!, travel, travel, true, { locationId: s.loc.id }));
    // Ręczne zdejmowanie kartonów – w tempie człowieka na wózku.
    const seconds = manualSeconds(world, eq, PICK_STOP_SECONDS + picks[s.index].cartons * PICK_CARTON_SECONDS);
    push(stationaryPhase('pick', t, seconds, s.at!, travel, travel, true, { locationId: s.loc.id, event: 'pick', stopIndex: s.index }));
  });
  const last = stops[stops.length - 1].at!;
  push(buildDrive(graph, toTarget, t, true, travel, undefined, spec, last.heading));
  push(stationaryPhase('scan', t, manualSeconds(world, eq, spec.scanSeconds), atTarget, travel, travel, true, { locationId: target.id }));
  push(stationaryPhase('forks', t, spec.forksSeconds, atTarget, travel, travel, true, { locationId: target.id, event: 'put' }));
  // Wysunięcie spod palety – osobna faza, żeby koniec zadania nie nadpisał odłożenia.
  push(stationaryPhase('lower', t, 2, atTarget, travel, travel, false, { locationId: target.id }));
  // Na polu wysyłek kompletator owija paletę folią (ręcznie), zanim odjedzie – dopiero wtedy paleta jest gotowa do załadunku.
  // Dobranie na stojącą paletę: najpierw przełożenie kartonów, potem owinięcie od nowa.
  const restack = task.mergeIntoPalletId && target.type === 'staging' ? picks.reduce((n, p) => n + p.cartons, 0) * PICK_CARTON_SECONDS : 0;
  if (target.type === 'staging') push(stationaryPhase('wrap', t, manualSeconds(world, eq, WRAP_SECONDS + restack), atTarget, travel, travel, false, { locationId: target.id }));
  // Koniec zadania zaraz po odłożeniu palety. Dalej to już zwykły powrót (wyjazd z alei
  // do przodu i w stronę stanowiska), który przerwie pierwsze nowe zadanie.
  phases[phases.length - 1].event = 'done';
  pushReturnTail(graph, net, eq, targetStop, phases, push, spec, travel);

  adoptPlan(eq, phases, now);
  eq.taskId = task.id;
  eq.status = 'inUse';
  task.assignedTo = eq.id;
  task.status = 'inProgress';
  if (!carried) markPickStart(world, task);
}

/**
 * KP po swojej części palety: gdy następna część jest teraz w jego alejach (gracz dołożył aleję
 * w trakcie), zamiast odstawiać na P&D dokleja ją i jedzie z paletą dalej – aż do pierwszej obcej. Sprawdzane do chwili odstawienia palety.
 */
function rejoinLegs(world: WorldState, graph: Graph, net: CellNet, eq: Equipment, changes: ChangeTracker): void {
  const task = eq.taskId ? world.tasks[eq.taskId] : undefined;
  if (!task || task.type !== 'pick' || !task.legs?.length || !task.picks?.every((p) => p.done)) return;
  if (!task.palletId || eq.carryingPalletId !== task.palletId) return;
  const absorb = legsToAbsorb(eq, task);
  if (absorb === 0) return;
  // Odstawienie już przesądzone (widły w ruchu) – zostaje stare P&D.
  const put = eq.motion?.phases.find((p) => p.event === 'put');
  if (!put || put.start <= world.time + COMMIT_S) return;
  const nextLeg = task.legs[absorb];
  const handover = nextLeg ? freeHandoverFor(world, nextLeg.aisle, lastAisleBefore(world, task, absorb)) : null;
  if (nextLeg ? !handover : !task.fieldSpotId) return;

  const old = task.toLocationId ? world.locations[task.toLocationId] : undefined;
  if (old && old.reservedByTaskId === task.id) {
    old.reservedByTaskId = null;
    changes.location(old.id);
  }
  delete task.toLocationId;
  const before = task.picks.length;
  absorbLegs(task, absorb);
  if (handover) {
    task.toLocationId = handover.id;
    handover.reservedByTaskId = task.id;
    changes.location(handover.id);
  }
  task.estimateS = (task.estimateS ?? 0) + legWorkSeconds(task.picks.slice(before), false);
  startPickTask(world, graph, net, eq, task, changes);
}

/**
 * Zdjęcie kartonów z lokacji kompletacyjnej na paletę wysyłkową: od najkrótszej daty (FEFO).
 * Gdy kartonów jest za mało, wózek bierze, co jest, a resztę zapisujemy w zamówieniu jako brak do dobrania.
 */
function pickCartons(world: WorldState, task: Task, stop: PickStop, out: Pallet, changes: ChangeTracker): void {
  const loc = world.locations[stop.locationId];
  const sku = world.skus[stop.skuId];
  let need = stop.cartons;
  let taken = 0;
  // Towar może mieć 2–3 sąsiednie miejsca w gnieździe: kompletator bierze z nich wszystkich,
  // stojąc w jednym miejscu, najpierw z palety z najstarszą datą (FEFO).
  const faces = loc ? pickFacesOf(world, stop.skuId).filter((f) => f.zone === loc.zone && f.aisle === loc.aisle && f.column === loc.column) : [];
  const ids = (faces.length ? faces : loc ? [loc] : []).flatMap((f) => f.palletIds);
  const oldest = (id: Id) => world.pallets[id]?.lines.reduce((m, l) => (l.bestBefore < m ? l.bestBefore : m), '9999-12-31') ?? '9999-12-31';
  const byDate = ids.sort((a, b) => (oldest(a) < oldest(b) ? -1 : oldest(a) > oldest(b) ? 1 : 0));
  for (const id of byDate) {
    const stock = world.pallets[id];
    if (!stock || need === 0) continue;
    const lines = stock.lines
      .filter((l) => l.skuId === stop.skuId && l.cartons > 0)
      .sort((a, b) => (a.bestBefore < b.bestBefore ? -1 : a.bestBefore > b.bestBefore ? 1 : 0));
    for (const line of lines) {
      if (need === 0) break;
      const n = Math.min(need, line.cartons);
      line.cartons -= n;
      need -= n;
      taken += n;
      const same = out.lines.find((l) => l.skuId === line.skuId && l.batch === line.batch);
      if (same) same.cartons += n;
      else out.lines.push({ skuId: line.skuId, cartons: n, batch: line.batch, bestBefore: line.bestBefore });
    }
    stock.lines = stock.lines.filter((l) => l.cartons > 0);
    const left = stock.lines.reduce((s, l) => s + l.cartons, 0);
    if (sku) {
      stock.heightCm = left > 0 ? palletHeightFor(sku, left) : PALLET_BASE_HEIGHT_CM;
      stock.weightKg = palletWeightFor(sku, left);
    }
    changes.pallet(stock.id);
  }
  for (const f of faces.length ? faces : loc ? [loc] : []) changes.location(f.id);
  const load = cartonLoad(world, out.lines);
  out.heightCm = Math.round(PALLET_BASE_HEIGHT_CM + load.heightCm);
  out.weightKg = Math.round(PALLET_BASE_WEIGHT_KG + load.weightKg);
  changes.pallet(out.id);

  stop.done = true;
  const order = task.orderId ? world.orders[task.orderId] : undefined;
  const line = order?.lines.find((l) => l.skuId === stop.skuId);
  if (line) {
    line.picked += taken;
    line.short += stop.cartons - taken;
  }
}

/**
 * Uzupełnienie: resztki kartonów ze starej palety na półce przechodzą na nową paletę
 * (najstarsza partia zostaje z przodu – FEFO), a pusty nośnik znika z półki.
 */
function mergeLeftovers(world: WorldState, target: Location, fresh: Pallet, changes: ChangeTracker): void {
  for (const id of target.palletIds) {
    const old = world.pallets[id];
    if (old) fresh.lines = [...old.lines.filter((l) => l.cartons > 0), ...fresh.lines];
    delete world.pallets[id];
    changes.pallet(id);
  }
  target.palletIds = [];
  const sku = fresh.skuId ? world.skus[fresh.skuId] : undefined;
  if (sku) {
    const total = fresh.lines.reduce((s, l) => s + l.cartons, 0);
    fresh.heightCm = Math.min(palletHeightFor(sku, total), target.maxHeightCm);
    fresh.weightKg = palletWeightFor(sku, total);
  }
}

/**
 * Wyjazd z wąskiej alei po skończonym zadaniu: `exit` do wylotu alei (tam zadanie się
 * kończy). Gdy wylot jest skrzyżowaniem (aleje po obu stronach alei głównej), `onward`
 * prowadzi dalej w stronę stanowiska – to już zwykły powrót, więc wózek od razu może
 * dostać kolejne zadanie i nie staje na skrzyżowaniu. Na gęsto obudowanej alei głównej
 * każdy węzeł leży na granicy kratki, więc nie szukamy miejsca postoju „za skrzyżowaniem”.
 */
function safeExit(graph: Graph, net: CellNet, eq: Equipment, from: number): { exit: number[]; onward: number[] | null } | null {
  const exit = aisleExitPath(graph, from);
  if (!exit) return null;
  const onJunction = (n: number, prev: number) => {
    const p = graph.nodes[n];
    const q = graph.nodes[prev];
    return cellsAt(net, p.x, p.y, Math.atan2(p.y - q.y, p.x - q.x)).some((c) => net.cells.get(c)?.kind === 'junction');
  };
  const mouth = exit[exit.length - 1];
  if (exit.length < 2 || !onJunction(mouth, exit[exit.length - 2])) return { exit, onward: null };
  const home = nodeAtPoint(graph, eq.home.x, eq.home.y) ?? nearestNode(graph, eq.home.x, eq.home.y);
  const onward = findPath(graph, mouth, home, undefined, pathOpts(eq));
  return { exit, onward: onward && onward.length > 1 ? onward : null };
}

/** Po zadaniu w alei: wyjazd z niej i dalej w stronę stanowiska (bez zdarzeń – to powrót). */
function pushReturnTail(
  graph: Graph,
  net: CellNet,
  eq: Equipment,
  from: number,
  phases: MotionPhase[],
  push: (p: MotionPhase | null) => void,
  spec: EquipmentSpec,
  travel: number,
): void {
  const exit = safeExit(graph, net, eq, from);
  if (!exit) return;
  const t = () => phases[phases.length - 1].end;
  push(buildDrive(graph, exit.exit, t(), false, travel, undefined, spec, sampleMotion({ phases }, Infinity).heading));
  if (exit.onward) push(buildDrive(graph, exit.onward, t(), false, travel, undefined, spec, sampleMotion({ phases }, Infinity).heading));
}

/**
 * Nowy plan od chwili `at` (przesądzonej): do niej wózek jedzie dotychczasowym planem,
 * a stojący bez planu stoi. Indeks bieżącej fazy się nie zmienia.
 */
function adoptPlan(eq: Equipment, phases: MotionPhase[], at: SimTime): void {
  if (eq.motion) {
    eq.motion = { phases: [...truncatePlan(eq.motion.phases, at), ...phases] };
  } else {
    eq.motion = { phases };
    eq.motionIndex = 0;
  }
}

function planReturn(world: WorldState, graph: Graph, net: CellNet, eq: Equipment): void {
  // Stanowisko poza węzłem (wózek postawiony ręcznie) – wraca do najbliższego węzła.
  const home = nodeAtPoint(graph, eq.home.x, eq.home.y) ?? nearestNode(graph, eq.home.x, eq.home.y);
  const at = world.time + COMMIT_S;
  const from = routeOut(world, graph, net, eq, at, home);
  if (!from) return;
  const drive = buildDrive(graph, from.path, at, false, eq.forkCm, from.start, specFor(eq.type), from.heading);
  if (!drive) return;
  adoptPlan(eq, [drive], at);
}
