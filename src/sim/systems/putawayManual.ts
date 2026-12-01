// Rozlokowanie w rękach gracza (etap 10b): gracz przydziela reach truck do dostawy
// („rozlokuj PZ-01”), WMS wskazuje miejsce każdej palecie. Gracz może wskazać miejsce
// pojedynczej palecie sam („nie sugeruj się WMS-em”).
//
// Przydział trwa do ostatniej palety dostawy: wózek bez sprawdzonej palety czeka na stanowisku.
// Automat rozlokowania (bez flagi world.manual.putaway) zostaje do prób i testów.

import type { ChangeTracker } from '../engine';
import type { Equipment, Id, InboundAppointment, WorldState } from '../model/types';
import { doesTask } from '../wms/roles';
import { manned } from './staff';
import { cancelTask, createMoveTask, isActive } from './tasks';
import type { CommandResult } from './yard';

/** Czy dostawa ma jeszcze palety do rozlokowania: na naczepie, w buforze albo TIR dopiero przy rampie. */
export function hasPalletsToPutAway(world: Pick<WorldState, 'pallets' | 'locations'>, a: InboundAppointment): boolean {
  if (a.status === 'atDock') return true;
  if (a.status !== 'unloading' && a.status !== 'checked' && a.status !== 'closed') return false;
  return a.palletIds.some((id) => {
    const p = world.pallets[id];
    if (!p?.locationId) return false;
    const type = world.locations[p.locationId]?.type;
    return type === 'buffer' || p.locationId === a.dockId;
  });
}

/** Reach trucki przydzielone przez gracza do rozlokowania dostawy, po kolei. */
export function putawayTrucksOf(world: WorldState, appointmentId: Id): Equipment[] {
  return Object.values(world.equipment)
    .filter((e) => e.putawayAppointmentId === appointmentId)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * Co krok: wózek, którego dostawa jest rozlokowana (albo znikła), staje wolny i gra daje znać;
 * wózek, z którego zszedł człowiek, oddaje przydział (jak paleciak).
 */
export function releasePutawayTrucks(world: WorldState, changes: ChangeTracker): void {
  for (const e of Object.values(world.equipment)) {
    if (!e.putawayAppointmentId) continue;
    const a = world.appointments[e.putawayAppointmentId];
    if (!e.taskId && !manned(world, e)) {
      e.putawayAppointmentId = null;
      continue;
    }
    if (a && hasPalletsToPutAway(world, a)) continue;
    e.putawayAppointmentId = null;
    const back = backToReplenishing(e);
    if (world.manual?.putaway) {
      changes.notice(`${e.id} rozlokował dostawę ${a?.id ?? ''} – ${back ? `wraca do uzupełniania ${back.join(', ')}` : 'wolny, czeka na polecenie'}.`);
    }
  }
}

/**
 * Wózek pożyczony z uzupełniania wraca do swoich stref (po rozlokowaniu albo „Odwołaj”).
 * Zwraca strefy, do których wrócił, albo null, gdy nie było do czego wracać.
 */
export function backToReplenishing(e: Equipment): string[] | null {
  const saved = e.replenishZonesSaved ?? [];
  e.replenishZonesSaved = [];
  if (saved.length === 0) return null;
  e.replenishing = true;
  e.replenishZones = saved;
  return saved;
}

/** Czy reach truck może wziąć to zadanie przy rozlokowaniu ręcznym (wołane w przydziale zadań). */
export function putawayAllows(world: WorldState, eq: Equipment, task: { type: string; putawayOf?: Id; preferredVehicleId?: Id }): boolean {
  if (!world.manual?.putaway || eq.type !== 'reachTruck' || task.preferredVehicleId) return true;
  // Rozlokowanie tylko z dostawy, do której przydzielił go gracz…
  if (task.type === 'putaway') return !!eq.putawayAppointmentId && eq.putawayAppointmentId === task.putawayOf;
  // …a przydzielony nie bierze innej pracy automatu (przydział gracza jest nienaruszalny).
  return !eq.putawayAppointmentId;
}

// --- komendy gracza ---

/** „Rozlokuj”: reach truck rozlokowuje dostawę do ostatniej palety (zabrany z innej dostawy – tamtą zostawia). */
export function startPutaway(world: WorldState, appointmentId: Id, vehicleId: Id): CommandResult {
  const a = world.appointments[appointmentId];
  if (!a) return { ok: false, reason: 'Nie ma takiej awizacji.' };
  if (!hasPalletsToPutAway(world, a)) return { ok: false, reason: `Dostawa ${a.id} nie ma palet do rozlokowania.` };
  const eq = world.equipment[vehicleId];
  if (!eq) return { ok: false, reason: 'Nie ma takiego wózka.' };
  if (eq.type !== 'reachTruck') return { ok: false, reason: `${eq.id} to nie reach truck – rozlokowanie robi wózek wysokiego składowania.` };
  if (!manned(world, eq)) return { ok: false, reason: `Na ${eq.id} nikt nie siedzi – posadź kogoś w zakładce „Ludzie”.` };
  // Polecenie gracza jest ważniejsze od roli z karty floty.
  if (!doesTask(eq, 'putaway')) eq.roles = [...(eq.roles ?? []), 'putaway'];
  eq.putawayAppointmentId = a.id;
  // Jedna robota naraz: rozlokowanie zabiera z uzupełniania, ale wózek zapamiętuje strefy i po
  // dostawie do nich wraca (pożyczony z innej dostawy – zostaje to, co zapamiętał wcześniej).
  if (eq.replenishing && (eq.replenishZones ?? []).length > 0) eq.replenishZonesSaved = [...eq.replenishZones!];
  eq.replenishing = false;
  eq.replenishZones = [];
  return { ok: true };
}

/** „Zwolnij”: wózek odkłada paletę, którą wiezie, i czeka na polecenie. */
export function stopPutaway(world: WorldState, vehicleId: Id): CommandResult {
  const eq = world.equipment[vehicleId];
  if (!eq) return { ok: false, reason: 'Nie ma takiego wózka.' };
  eq.putawayAppointmentId = null;
  backToReplenishing(eq); // pożyczony z uzupełniania – wraca do swoich stref
  return { ok: true };
}

/**
 * Gracz wskazuje miejsce jednej palecie z bufora (zamiast propozycji WMS). Działa, dopóki wózek
 * nie wziął palety. Twarde zasady (wysokość, waga, chemia w C) sprawdza createMoveTask.
 */
export function retargetPutaway(world: WorldState, palletId: Id, toLocationId: Id, changes: ChangeTracker): CommandResult {
  const pallet = world.pallets[palletId];
  if (!pallet) return { ok: false, reason: 'Nie ma takiej palety.' };
  const old = Object.values(world.tasks).find((t) => isActive(t) && t.type === 'putaway' && t.palletId === palletId);
  if (!old) return { ok: false, reason: 'Ta paleta nie czeka na rozlokowanie.' };
  if (old.status !== 'open') return { ok: false, reason: 'Wózek już wiezie tę paletę.' };
  const target = world.locations[toLocationId];
  if (!target || target.type !== 'reserve') return { ok: false, reason: 'Paletę z przyjęcia odstawia się do rezerwy (poziomy 1–5).' };
  const appointmentId = old.putawayOf;
  cancelTask(world, old, changes);
  const result = createMoveTask(world, palletId, toLocationId, changes, { type: 'putaway', priority: 1, putawayOf: appointmentId, manualTarget: true });
  if (!result.ok) return result; // WMS w następnym kroku wskaże miejsce od nowa
  const name = pallet.skuId ? (world.skus[pallet.skuId]?.name ?? palletId) : palletId;
  const waiting = appointmentId && putawayTrucksOf(world, appointmentId).length === 0;
  changes.notice(`${name}: pojedzie na ${toLocationId}${waiting ? ` – czeka na reach trucka (przydziel go przy dostawie ${appointmentId})` : ''}.`);
  return { ok: true };
}
