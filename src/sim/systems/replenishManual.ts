// Uzupełnianie w rękach gracza (etap 10c): WMS sam wykrywa, co trzeba uzupełnić (progi, fale,
// dobrania) i układa kolejkę (wms/replenishQueue.ts), a gracz decyduje, kto wozi: reach truck
// z rolą „uzupełniaj” (strefy A, B, C – dowolny zestaw) bierze kolejne pozycje z kolejki.
// Gracz może pozycję dać na początek, wstrzymać albo dać konkretnemu wózkowi jako następną.
// Automat (bez flagi world.manual.replenish) zostaje do prób i testów.

import type { ChangeTracker } from '../engine';
import type { Equipment, Id, Task, WorldState } from '../model/types';
import { replenishQueue } from '../wms/replenishQueue';
import { doesTask } from '../wms/roles';
import { backToReplenishing } from './putawayManual';
import { manned } from './staff';
import type { CommandResult } from './yard';

export const REPLENISH_ZONES = ['A', 'B', 'C'];

/** Czy reach truck z rolą „uzupełniaj” obsługuje strefę (gracz zaznacza dowolny zestaw A, B, C). */
export function coversZone(eq: Equipment, zone: string | null): boolean {
  return !!eq.replenishing && !!zone && (eq.replenishZones ?? []).includes(zone);
}

export const isReplenishWork = (t: { type: string }) => t.type === 'replenish' || t.type === 'fullPallet';

/** Strefa pozycji: rezerwa, z której jedzie paleta. */
function zoneOf(world: WorldState, t: Task): string | null {
  const from = t.fromLocationId ?? (t.palletId ? world.pallets[t.palletId]?.locationId : null);
  return from ? (world.locations[from]?.zone ?? null) : null;
}

/** Czy reach truck może wziąć to zadanie przy uzupełnianiu ręcznym (wołane w przydziale zadań). */
export function replenishAllows(world: WorldState, eq: Equipment, task: Task): boolean {
  if (!world.manual?.replenish || eq.type !== 'reachTruck') return true;
  if (isReplenishWork(task)) {
    if (task.held) return false;
    if (task.preferredVehicleId) return true; // „Zrób teraz” – wskazany wózek, także bez roli
    return coversZone(eq, zoneOf(world, task));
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
  const covered = (zone: string | null) => workers.some((e) => coversZone(e, zone));
  // Pilne, których nikt nie weźmie: żaden wózek z rolą nie obsługuje ich strefy (i nikt nie dostał ich „teraz”).
  const urgent = replenishQueue(world).filter((i) => i.kind === 'urgent' && i.status === 'open' && !i.held && !i.preferredVehicleId && !covered(i.zone));
  const now = new Set(urgent.map((i) => i.taskId));
  for (const id of [...told]) if (!now.has(id)) told.delete(id);
  for (const i of urgent) {
    if (told.has(i.taskId)) continue;
    told.add(i.taskId);
    const who = workers.length === 0 ? 'Nikt nie uzupełnia' : `Nikt nie uzupełnia strefy ${i.zone}`;
    changes.notice(`Pilne uzupełnienie ${i.toLocationId ?? ''}${i.routeId ? ` – czeka trasa ${i.routeId}` : ''}. ${who}: daj reach truckowi „uzupełniaj” w zakładce „Wózki RT”.`);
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
 * „Uzupełniaj”: strefy, które wózek obsługuje (dowolny zestaw A, B, C); pusta lista = „Zwolnij”.
 * Rola zabiera wózek z rozlokowania dostawy – bieżącą paletę dokończy.
 */
export function setReplenishing(world: WorldState, vehicleId: Id, zones: string[]): CommandResult {
  const eq = reachTruck(world, vehicleId);
  if ('ok' in eq) return eq;
  const bad = zones.find((z) => !REPLENISH_ZONES.includes(z));
  if (bad) return { ok: false, reason: `Nie ma strefy ${bad}.` };
  if (zones.length === 0) {
    // „Odwołaj” w trakcie rozlokowania wózka pożyczonego z uzupełniania – wraca do swoich stref;
    // drugie „Odwołaj” (albo wózek bez zapamiętanych stref) – zjeżdża na postój.
    if (eq.putawayAppointmentId) {
      eq.putawayAppointmentId = null;
      if (backToReplenishing(eq)) return { ok: true };
    }
    eq.replenishing = false;
    eq.replenishZones = [];
    eq.replenishZonesSaved = [];
    return { ok: true };
  }
  if (!manned(world, eq)) return { ok: false, reason: `Na ${eq.id} nikt nie siedzi – posadź kogoś w zakładce „Ludzie”.` };
  // Polecenie gracza jest ważniejsze od roli z karty floty.
  if (!doesTask(eq, 'replenish')) eq.roles = [...(eq.roles ?? []), 'replenish'];
  eq.putawayAppointmentId = null;
  eq.replenishZonesSaved = [];
  eq.replenishing = true;
  eq.replenishZones = REPLENISH_ZONES.filter((z) => zones.includes(z));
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
