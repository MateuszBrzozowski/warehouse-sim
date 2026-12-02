// Zadania przeniesienia palety: walidacja celu, utworzenie zadania i rezerwacja lokacji.
// Na razie zlecane ręcznie albo przez tryb demo; w etapach 5–6 będzie je tworzył WMS.

import type { ChangeTracker } from '../engine';
import type { EquipmentType, Id, Location, Pallet, PickStop, Sku, Task, TaskType, WorldState } from '../model/types';
import { specFor } from '../movement/equipment';
import { REACH_TRUCK } from '../movement/reachTruck';
import { HAZARD_ZONE } from '../worldgen/stock';
import { splitLegs } from '../wms/pickZones';

/**
 * Dlaczego paleta nie może trafić do tej lokacji (komunikat dla gracza) albo null, gdy może.
 * Czysta funkcja – UI używa jej do podświetlenia pasujących lokacji.
 */
/**
 * `replenish` – uzupełnienie półki (automat albo ręczne przeniesienie gracza): może jechać na
 * zajęte miejsce kompletacyjne swojego towaru, bo resztki ze starej palety przechodzą na nową,
 * a stara (także pusta) znika.
 */
export function moveTargetProblem(pallet: Pallet, sku: Sku | undefined, target: Location, replenish = false): string | null {
  if (target.id === pallet.locationId) return 'Paleta już tu stoi.';
  if (target.blocked) return 'Lokacja jest zablokowana.';
  const refill = replenish && refillsPickFace(pallet, target);
  if (!refill && target.palletIds.length >= (target.capacity ?? 1)) return 'Lokacja jest zajęta.';
  // Naczepa (wiele palet) nie jest rezerwowana w całości – miejsca liczy WMS (załadunek).
  if (target.reservedByTaskId && (target.capacity ?? 1) <= 1) return 'Lokacja jest zarezerwowana dla innego zadania.';
  if (pallet.heightCm > target.maxHeightCm) {
    return `Paleta za wysoka: ${pallet.heightCm} cm, a lokacja mieści do ${target.maxHeightCm} cm.`;
  }
  if (pallet.weightKg > target.maxWeightKg) {
    return `Paleta za ciężka: ${pallet.weightKg} kg, nośność ${target.maxWeightKg} kg.`;
  }
  if (target.beamHeightCm + REACH_TRUCK.placeClearanceCm > REACH_TRUCK.maxLiftCm) return 'Lokacja poza zasięgiem wideł.';
  const rack = target.type === 'pick' || target.type === 'reserve';
  if (sku && rack) {
    if (sku.hazardous && target.zone !== HAZARD_ZONE) return 'Chemię i aerozole składujemy tylko w strefie C.';
    if (!sku.hazardous && target.zone === HAZARD_ZONE) return 'W strefie C składujemy tylko chemię i aerozole.';
  }
  if (target.pickSku && target.pickSku.skuId !== pallet.skuId) return 'To lokacja kompletacyjna innego towaru.';
  return null;
}

/** Paleta jedzie na miejsce kompletacyjne swojego towaru (uzupełnienie półki). */
export function refillsPickFace(pallet: Pallet, target: Location): boolean {
  return target.type === 'pick' && !!pallet.skuId && target.pickSku?.skuId === pallet.skuId;
}

export function isActive(task: Task): boolean {
  return task.status !== 'done' && task.status !== 'cancelled';
}

export function palletInTask(world: WorldState, palletId: Id): boolean {
  // Paleta, na którą jedzie dobranie, też jest „w zadaniu” – nie wolno jej ruszyć ani załadować.
  return Object.values(world.tasks).some((t) => isActive(t) && (t.palletId === palletId || t.mergeIntoPalletId === palletId));
}

/** Palety w aktywnych zadaniach naraz (jedno przejście po zadaniach zamiast jednego na każdą paletę). */
export function palletsInActiveTasks(world: WorldState): Set<Id> {
  const out = new Set<Id>();
  for (const t of Object.values(world.tasks)) {
    if (!isActive(t)) continue;
    if (t.palletId) out.add(t.palletId);
    if (t.mergeIntoPalletId) out.add(t.mergeIntoPalletId);
  }
  return out;
}

export type CreateTaskResult = { ok: true; task: Task } | { ok: false; reason: string };

export interface TransportOptions {
  type?: TaskType; // domyślnie 'move'
  priority?: number; // domyślnie 0
  equipment?: EquipmentType; // domyślnie reach truck
  vehicleId?: Id; // konkretny wózek wskazany przez gracza
  appointmentId?: Id; // rozładunek: dostawa, z której jest paleta
  routeId?: Id; // załadunek: trasa, na której TIR-a jedzie paleta
  orderId?: Id; // pełna paleta: zamówienie sklepu, do którego jedzie
  putawayOf?: Id; // rozlokowanie: dostawa, z której jest paleta
  manualTarget?: boolean; // rozlokowanie: miejsce wskazał gracz
  noReserve?: boolean; // rozlokowanie: cel to tylko podgląd WMS – miejsce wskaże i zarezerwuje przy pobraniu
}

/** Zadanie przewiezienia palety do lokacji (przeniesienie, rozładunek, rozlokowanie). */
export function createMoveTask(
  world: WorldState,
  palletId: Id,
  toLocationId: Id,
  changes: ChangeTracker,
  options: TransportOptions = {},
): CreateTaskResult {
  const pallet = world.pallets[palletId];
  if (!pallet) return { ok: false, reason: 'Nie ma takiej palety.' };
  if (!pallet.locationId) return { ok: false, reason: 'Paleta jest właśnie w drodze.' };
  if (palletInTask(world, palletId)) return { ok: false, reason: 'Ta paleta ma już zlecone przeniesienie.' };
  const target = world.locations[toLocationId];
  if (!target) return { ok: false, reason: 'Nie ma takiej lokacji.' };
  // Ręczne przeniesienie gracza na półkę swojego towaru działa jak uzupełnienie automatu.
  const refill = options.type === 'replenish' || (options.type ?? 'move') === 'move';
  const problem = moveTargetProblem(pallet, pallet.skuId ? world.skus[pallet.skuId] : undefined, target, refill);
  if (problem) return { ok: false, reason: problem };
  const equipment = options.vehicleId ? world.equipment[options.vehicleId] : undefined;
  if (options.vehicleId && !equipment) return { ok: false, reason: 'Nie ma takiego wózka.' };
  if (equipment && equipment.type !== (options.equipment ?? 'reachTruck')) {
    return { ok: false, reason: `Wózek ${equipment.id} nie nadaje się do tego zadania.` };
  }
  const spec = specFor(options.equipment ?? 'reachTruck');
  if (target.beamHeightCm + spec.placeClearanceCm > spec.maxLiftCm) return { ok: false, reason: 'Ten wózek nie sięga tej lokacji.' };

  const id = `T-${String(world.nextTaskNo++).padStart(5, '0')}`;
  const task: Task = {
    id,
    type: options.type ?? 'move',
    priority: options.priority ?? 0,
    palletId,
    fromLocationId: pallet.locationId,
    toLocationId,
    requires: { equipment: options.equipment ?? 'reachTruck', skill: 'udt' },
    ...(options.vehicleId ? { preferredVehicleId: options.vehicleId } : {}),
    ...(options.appointmentId ? { appointmentId: options.appointmentId } : {}),
    ...(options.routeId ? { routeId: options.routeId } : {}),
    ...(options.orderId ? { orderId: options.orderId } : {}),
    ...(options.putawayOf ? { putawayOf: options.putawayOf } : {}),
    ...(options.manualTarget ? { manualTarget: true } : {}),
    assignedTo: null,
    createdAt: world.time,
    status: 'open',
  };
  world.tasks[id] = task;
  if (!options.noReserve && (target.capacity ?? 1) <= 1) target.reservedByTaskId = id;
  changes.location(target.id);
  return { ok: true, task };
}

/**
 * Zadanie kompletacji: wózek kompletacyjny bierze pustą paletę, objeżdża przystanki
 * (lokacje kompletacyjne) w podanej kolejności, zdejmuje kartony i odstawia paletę
 * wysyłkową na miejsce na polu odkładczym trasy. Paleta powstaje, gdy wózek rusza.
 */
export function createPickTask(
  world: WorldState,
  orderId: Id,
  picks: PickStop[],
  fieldSpotId: Id,
  changes: ChangeTracker,
  options: PickOptions = {},
): CreateTaskResult {
  if (!world.orders[orderId]) return { ok: false, reason: 'Nie ma takiego zamówienia.' };
  if (picks.length === 0) return { ok: false, reason: 'Kompletacja bez przystanków.' };
  if (picks.some((p) => !world.locations[p.locationId] || p.cartons <= 0)) return { ok: false, reason: 'Zły przystanek kompletacji.' };
  const target = world.locations[fieldSpotId];
  if (!target || target.type !== 'staging') return { ok: false, reason: 'To nie jest miejsce na polu odkładczym.' };
  const merge = options.mergeIntoPalletId;
  if (merge) {
    // Dobranie na stojącą paletę: miejsce jest zajęte właśnie przez nią (bez rezerwacji).
    if (!target.palletIds.includes(merge) || palletInTask(world, merge)) return { ok: false, reason: 'Tej palety nie da się teraz uzupełnić.' };
  } else if (target.blocked || target.palletIds.length > 0 || target.reservedByTaskId) return { ok: false, reason: 'Miejsce na polu jest zajęte.' };

  const id = `T-${String(world.nextTaskNo++).padStart(5, '0')}`;
  const task: Task = {
    id,
    type: 'pick',
    priority: options.priority ?? 0,
    orderId,
    picks: picks.map((p) => ({ ...p })),
    toLocationId: fieldSpotId,
    ...(merge ? { mergeIntoPalletId: merge } : {}),
    requires: { equipment: 'orderPicker' },
    assignedTo: null,
    createdAt: world.time,
    status: 'open',
  };
  world.tasks[id] = task;
  if (!merge) {
    target.reservedByTaskId = id;
    changes.location(target.id);
  }
  return { ok: true, task };
}

export interface PickOptions {
  priority?: number;
  /** Dobranie na paletę sklepu stojącą już na tym miejscu pola (zamiast nowej palety). */
  mergeIntoPalletId?: Id;
}

/** Zadania czekające na wykonawcę w kolejności obsługi: priorytet, potem najstarsze, potem numer. */
export function openTasks(world: WorldState): Task[] {
  return Object.values(world.tasks)
    .filter((t) => t.status === 'open')
    .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Anuluje zadanie i zdejmuje rezerwację celu (np. gdy nie ma dojazdu). */
export function cancelTask(world: WorldState, task: Task, changes: ChangeTracker): void {
  task.status = 'cancelled';
  const target = task.toLocationId ? world.locations[task.toLocationId] : undefined;
  if (target && target.reservedByTaskId === task.id) {
    target.reservedByTaskId = null;
    changes.location(target.id);
  }
  delete world.tasks[task.id];
}

/**
 * Kompletacja palety przez podstrefy (pick and pass): przystanki dzielimy na części według
 * podstref. Powstaje zadanie na pierwszą część; dalsze czekają w `legs` i stają się zadaniami,
 * gdy paleta stanie na P&D (createNextLeg). Miejsce na polu trasy jest zarezerwowane od razu
 * i przechodzi z części na część. Paleta z jedną częścią jedzie od razu na pole.
 */
export function createPickChain(
  world: WorldState,
  orderId: Id,
  stops: PickStop[],
  fieldSpotId: Id,
  changes: ChangeTracker,
  options: PickOptions = {},
): CreateTaskResult {
  const legs = splitLegs(world, stops);
  if (legs.length === 0) return { ok: false, reason: 'Kompletacja bez przystanków.' };
  const result = createPickTask(world, orderId, legs[0].picks, fieldSpotId, changes, options);
  if (!result.ok) return result;
  const task = result.task;
  task.subzone = legs[0].subzone;
  task.fieldSpotId = fieldSpotId;
  if (legs.length > 1) {
    task.legs = legs.slice(1);
    // Cel tej części (P&D na wejściu do następnej podstrefy) wybieramy przy starcie.
    delete task.toLocationId;
  }
  return result;
}

/** Paleta stanęła na P&D: zadanie na następną część (podjęcie z P&D, przystanki, dalej). */
export function createNextLeg(world: WorldState, done: Task, changes: ChangeTracker): Task | null {
  const [next, ...rest] = done.legs ?? [];
  if (!next || !done.palletId || !done.toLocationId) return null;
  const id = `T-${String(world.nextTaskNo++).padStart(5, '0')}`;
  const task: Task = {
    id,
    type: 'pick',
    priority: done.priority,
    orderId: done.orderId,
    palletId: done.palletId,
    fromLocationId: done.toLocationId,
    picks: next.picks.map((p) => ({ ...p })),
    subzone: next.subzone,
    ...(rest.length ? { legs: rest } : {}),
    ...(done.fieldSpotId ? { fieldSpotId: done.fieldSpotId } : {}),
    ...(done.mergeIntoPalletId ? { mergeIntoPalletId: done.mergeIntoPalletId } : {}),
    ...(done.topUp ? { topUp: true } : {}),
    ...(!rest.length && done.fieldSpotId ? { toLocationId: done.fieldSpotId } : {}),
    requires: { equipment: 'orderPicker' },
    assignedTo: null,
    createdAt: world.time,
    status: 'open',
  };
  world.tasks[id] = task;
  // Rezerwacja miejsca na polu przechodzi na nową część.
  const field = done.fieldSpotId ? world.locations[done.fieldSpotId] : undefined;
  if (field && !done.mergeIntoPalletId && (field.reservedByTaskId === done.id || field.reservedByTaskId === null)) {
    field.reservedByTaskId = id;
    changes.location(field.id);
  }
  return task;
}
