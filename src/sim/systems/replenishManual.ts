// Uzupełnianie w rękach gracza (etap 10c, od 4.12 według alej): WMS sam wykrywa, co trzeba
// uzupełnić (progi, fale, dobrania) i układa kolejkę (wms/replenishQueue.ts), a gracz decyduje,
// kto wozi: reach truck z robotą (uzupełnianie i/lub pełne palety) i alejami bierze kolejne
// pozycje z kolejki ze swoich alej (bez alej – z całej hali).
// Gracz może pozycję dać na początek, wstrzymać albo dać konkretnemu wózkowi jako następną.
// Automat (bez flagi world.manual.replenish) zostaje do prób i testów.

import type { ChangeTracker } from '../engine';
import type { Equipment, Id, ReplenishWork, Task, WorldState } from '../model/types';
import { replenishAisle, replenishQueue } from '../wms/replenishQueue';
import { doesTask } from '../wms/roles';
import { backToReplenishing } from './putawayManual';
import { manned } from './staff';
import type { CommandResult } from './yard';

export const REPLENISH_WORK: ReplenishWork[] = ['replenish', 'fullPallet'];

/** Czy reach truck z robotą obsługuje pozycję: ma jej rodzaj pracy i aleję (bez alej – całą halę). */
export function coversWork(eq: Equipment, type: string, aisle: string | null): boolean {
  if (!eq.replenishing || !(eq.replenishWork ?? []).includes(type as ReplenishWork)) return false;
  const mine = eq.replenishAisles ?? [];
  return mine.length === 0 || (!!aisle && mine.includes(aisle));
}

export const isReplenishWork = (t: { type: string }) => t.type === 'replenish' || t.type === 'fullPallet';

/** Czy reach truck może wziąć to zadanie przy uzupełnianiu ręcznym (wołane w przydziale zadań). */
export function replenishAllows(world: WorldState, eq: Equipment, task: Task): boolean {
  if (eq.type !== 'reachTruck') return true;
  // „Jedno zadanie” (5.12): do startu tylko uzupełnienie albo pełna paleta z tamtej alei (albo polecenie gracza).
  if (eq.oneTask) {
    if (task.preferredVehicleId === eq.id) return true;
    return isReplenishWork(task) && !task.held && replenishAisle(world, task) === eq.oneTask.aisle;
  }
  if (!world.manual?.replenish) return true;
  if (isReplenishWork(task)) {
    if (task.held) return false;
    if (task.preferredVehicleId) return true; // „Zrób teraz” – wskazany wózek, także bez roli
    return coversWork(eq, task.type, replenishAisle(world, task));
  }
  // Wózek z rolą „uzupełniaj” nie bierze innej pracy automatu (polecenia gracza – tak).
  return !eq.replenishing || !!task.preferredVehicleId;
}

/** Kolejność zadań uzupełnień dla przydziału: jak kolejka WMS (bez tych w drodze). */
export function replenishOrder(world: WorldState): Id[] {
  return replenishQueue(world)
    .filter((i) => i.status === 'open')
    .map((i) => i.taskId);
}

/**
 * Pilne uzupełnienie, a nikt nie uzupełnia – komunikat dla gracza (raz na pozycję). Wołane co
 * przegląd WMS (systems/replenishment.ts).
 */
export function noticeUnservedUrgent(world: WorldState, changes: ChangeTracker, told: Set<Id>): void {
  if (!world.manual?.replenish) return;
  const workers = Object.values(world.equipment).filter((e) => e.replenishing && manned(world, e));
  const covered = (type: string, aisle: string | null) => workers.some((e) => coversWork(e, type, aisle));
  // Pilne, których nikt nie weźmie: żaden wózek z robotą nie obsługuje ich alei (i nikt nie dostał ich „teraz”).
  const urgent = replenishQueue(world).filter((i) => i.kind === 'urgent' && i.status === 'open' && !i.held && !i.preferredVehicleId && !covered(i.type, i.aisle));
  const now = new Set(urgent.map((i) => i.taskId));
  for (const id of [...told]) if (!now.has(id)) told.delete(id);
  for (const i of urgent) {
    if (told.has(i.taskId)) continue;
    told.add(i.taskId);
    const who = workers.length === 0 ? 'Nikt nie uzupełnia' : `Nikt nie uzupełnia alei ${i.aisle ?? '?'}`;
    changes.notice(`Pilne uzupełnienie ${i.toLocationId ?? ''}${i.routeId ? ` – czeka trasa ${i.routeId}` : ''}. ${who}: przypisz reach truck w tablecie, zakładka „Wózki RT”.`);
  }
}

// --- komendy gracza ---

function reachTruck(world: WorldState, vehicleId: Id): Equipment | CommandResult {
  const eq = world.equipment[vehicleId];
  if (!eq) return { ok: false, reason: 'Nie ma takiego wózka.' };
  if (eq.type !== 'reachTruck') return { ok: false, reason: `${eq.id} to nie reach truck.` };
  return eq;
}

/**
 * Robota RT od gracza: rodzaje pracy i aleje (pusta lista alej = cała hala). Bez rodzaju pracy
 * wózek nie bierze nic z kolejki (aleje zostają). Oba puste = „Odwołaj”: wózek pożyczony do
 * rozlokowania wraca do swojej roboty, inny dokańcza paletę i zjeżdża na postój.
 * W trakcie rozlokowania zmiana trafia do roboty, do której wózek wróci – rozlokowania nie przerywa.
 */
export function setReplenishing(world: WorldState, vehicleId: Id, aisles: string[], work: ReplenishWork[]): CommandResult {
  const eq = reachTruck(world, vehicleId);
  if ('ok' in eq) return eq;
  const bad = work.find((x) => !REPLENISH_WORK.includes(x));
  if (bad) return { ok: false, reason: `Nie ma takiej pracy: ${bad}.` };
  const w = REPLENISH_WORK.filter((x) => work.includes(x));
  const a = [...new Set(aisles)];
  if (w.length === 0 && a.length === 0) {
    if (eq.putawayAppointmentId) {
      eq.putawayAppointmentId = null;
      if (backToReplenishing(eq)) return { ok: true };
    }
    eq.replenishing = false;
    eq.replenishWork = [];
    eq.replenishAisles = [];
    eq.replenishSaved = null;
    return { ok: true };
  }
  if (!manned(world, eq)) return { ok: false, reason: `Na ${eq.id} nikt nie siedzi – posadź kogoś w zakładce „Ludzie”.` };
  // Polecenie gracza jest ważniejsze od roli z karty floty.
  if (w.length > 0 && !doesTask(eq, 'replenish')) eq.roles = [...(eq.roles ?? []), 'replenish'];
  if (eq.putawayAppointmentId) {
    eq.replenishSaved = { work: w, aisles: a };
    return { ok: true };
  }
  eq.replenishSaved = null;
  eq.replenishing = w.length > 0;
  eq.replenishWork = w;
  eq.replenishAisles = a;
  return { ok: true };
}

function openReplenish(world: WorldState, taskId: Id): Task | CommandResult {
  const t = world.tasks[taskId];
  if (!t || !isReplenishWork(t)) return { ok: false, reason: 'Nie ma takiego uzupełnienia.' };
  if (t.status !== 'open') return { ok: false, reason: 'To uzupełnienie już jedzie.' };
  return t;
}

/** „Zrób teraz: RT-xx”: wskazany wózek bierze tę pozycję jako następną (po bieżącym zadaniu). */
export function replenishNow(world: WorldState, taskId: Id, vehicleId: Id): CommandResult {
  const t = openReplenish(world, taskId);
  if ('ok' in t) return t;
  const eq = reachTruck(world, vehicleId);
  if ('ok' in eq) return eq;
  if (!manned(world, eq)) return { ok: false, reason: `Na ${eq.id} nikt nie siedzi – posadź kogoś w zakładce „Ludzie”.` };
  t.preferredVehicleId = eq.id;
  t.bumpedAt = world.time;
  t.held = false;
  return { ok: true };
}

/** „Na początek”: pozycja idzie na samą górę kolejki (przed pilne). */
export function bumpReplenish(world: WorldState, taskId: Id): CommandResult {
  const t = openReplenish(world, taskId);
  if ('ok' in t) return t;
  t.bumpedAt = world.time;
  t.held = false;
  return { ok: true };
}

/** „Wstrzymaj” / „Wznów”: wstrzymanej pozycji nikt nie weźmie. */
export function holdReplenish(world: WorldState, taskId: Id, held: boolean): CommandResult {
  const t = openReplenish(world, taskId);
  if ('ok' in t) return t;
  t.held = held;
  if (held) {
    delete t.preferredVehicleId;
    delete t.bumpedAt;
  }
  return { ok: true };
}
