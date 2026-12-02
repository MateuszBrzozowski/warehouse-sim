// Kompletacja w rękach gracza (etap 10d): gracz daje kompletatorom podstrefy (wms/pickZones.ts,
// setPickZone), automat ich nie przerzuca. WMS układa kolejkę podstrefy: trasy, które gracz dał
// „na początek”, potem dobrania, potem reszta według cut-off. Kompletator, który skończył
// robotę w podstrefie, zgłasza „brak pracy” – gracz go przerzuca.
// Automat (bez flagi world.manual.picking) zostaje do prób i testów.

import type { ChangeTracker } from '../engine';
import type { Equipment, Id, Task, WorldState } from '../model/types';
import { balancePickZones, taskSubzone, zonesOf } from '../wms/pickZones';
import { heldByRoutePause } from './outbound';
import { crewReady, manned } from './staff';
import type { CommandResult } from './yard';

/** Trasa zadania kompletacji (przez zamówienie). */
function routeOf(world: WorldState, t: Task) {
  const order = t.orderId ? world.orders[t.orderId] : undefined;
  return order ? world.routes[order.routeId] : undefined;
}

/**
 * Kolejka kompletacji: trasy „na początek” (ostatnio dane najpierw), potem dobrania, potem
 * według priorytetu (cut-off) i wieku. Kompletator bierze tylko swoją podstrefę, więc jedna
 * kolejność dla wszystkich jest kolejką każdej podstrefy.
 */
export function comparePickTasks(world: WorldState, a: Task, b: Task): number {
  const ba = routeOf(world, a)?.pickBumpedAt ?? -1;
  const bb = routeOf(world, b)?.pickBumpedAt ?? -1;
  if (ba !== bb) return bb - ba;
  const ta = a.topUp ? 1 : 0;
  const tb = b.topUp ? 1 : 0;
  if (ta !== tb) return tb - ta;
  if (a.priority !== b.priority) return b.priority - a.priority;
  // Zaczęte palety przed nowymi (2.12): część z P&D wygrywa z nową paletą; między P&D – dłużej czekająca.
  const pa = a.fromLocationId ? 1 : 0;
  const pb = b.fromLocationId ? 1 : 0;
  if (pa !== pb) return pb - pa;
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Kolejność zadań dla przydziału: kompletacje według kolejki gracza, reszta bez zmian. */
export function orderPickTasks(world: WorldState, tasks: Task[]): Task[] {
  if (!world.manual?.picking) return tasks;
  const picks = tasks.filter((t) => t.type === 'pick').sort((a, b) => comparePickTasks(world, a, b));
  return [...tasks.filter((t) => t.type !== 'pick'), ...picks];
}

/** Co krok wózków: automat podstref (bez flagi). W grze gracza podstrefy daje tylko gracz – także na starcie. */
export function updatePickZones(world: WorldState, everyS: number): void {
  if (world.time % everyS !== 0) return;
  if (!world.manual?.picking) balancePickZones(world);
}

/** Czy w podstrefie czeka praca, którą kompletator może wziąć. */
export function subzoneHasWork(world: WorldState, subzone: string): boolean {
  return Object.values(world.tasks).some(
    (t) => t.type === 'pick' && t.status === 'open' && !heldByRoutePause(world, t) && taskSubzone(world, t) === subzone,
  );
}

/** Kompletator stoi bez pracy: ma podstrefę, nie ma zadania, a w podstrefie nic nie czeka. */
export function pickerIdle(world: WorldState, eq: Equipment): boolean {
  return eq.type === 'orderPicker' && !!eq.pickZone && !eq.taskId && manned(world, eq) && !zonesOf(eq).some((z) => subzoneHasWork(world, z));
}

/** Komunikat „brak pracy w A2” (raz, aż kompletator znowu coś weźmie albo dostanie inną podstrefę). */
export function noticeIdlePickers(world: WorldState, changes: ChangeTracker, told: Map<Id, string>): void {
  if (!world.manual?.picking) return;
  for (const eq of Object.values(world.equipment)) {
    if (eq.type !== 'orderPicker') continue;
    const idle = pickerIdle(world, eq) && crewReady(world, eq);
    if (!idle) {
      told.delete(eq.id);
      continue;
    }
    const zones = zonesOf(eq).join(', ');
    if (told.get(eq.id) === zones) continue;
    told.set(eq.id, zones);
    changes.notice(`${eq.id}: brak pracy w ${zones}. Przerzuć go w zakładce „Wózki KP”.`);
  }
}

/** „Na początek”: palety trasy przeskakują kolejkę we wszystkich podstrefach. */
export function bumpRoutePick(world: WorldState, routeId: Id): CommandResult {
  const route = world.routes[routeId];
  if (!route) return { ok: false, reason: 'Nie ma takiej trasy.' };
  if (route.status !== 'released') return { ok: false, reason: `Trasa ${route.id} nie jest w kompletacji.` };
  route.pickBumpedAt = world.time;
  route.paused = undefined;
  return { ok: true };
}
