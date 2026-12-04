// Rozlokowanie w rękach gracza (etap 10b): gracz przydziela reach truck do dostawy
// („rozlokuj PZ-01”), WMS wskazuje miejsce każdej palecie. Gracz może wskazać miejsce
// pojedynczej palecie sam („nie sugeruj się WMS-em”).
//
// Przydział trwa do ostatniej palety dostawy: wózek bez sprawdzonej palety czeka na stanowisku.
// Automat rozlokowania (bez flagi world.manual.putaway) zostaje do prób i testów.

import type { ChangeTracker } from '../engine';
import type { Equipment, Id, InboundAppointment, WorldState } from '../model/types';
import { describeAisles } from '../wms/pickZones';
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
      changes.notice(`${e.id} rozlokował dostawę ${a?.id ?? ''} – ${back ? `wraca do uzupełniania (${back})` : 'wolny, czeka na polecenie'}.`);
    }
  }
}

/**
 * Wózek pożyczony z uzupełniania wraca do swojej roboty (po rozlokowaniu albo „Odwołaj”).
 * Zwraca opis roboty, do której wrócił, albo null, gdy nie było do czego wracać.
 */
export function backToReplenishing(e: Equipment): string | null {
  const saved = e.replenishSaved;
  e.replenishSaved = null;
  if (!saved || (saved.work.length === 0 && saved.aisles.length === 0)) return null;
  e.replenishing = saved.work.length > 0;
  e.replenishWork = saved.work;
  e.replenishAisles = saved.aisles;
  return saved.aisles.length ? describeAisles(saved.aisles) : 'cała hala';
}

/**
 * Automat rozlokowania (2.12, zasady z użytkownikiem): reach trucki z rolą rozlokowania dzielą się
 * po równo między dostawy z paletami do rozlokowania, według kolejności przyjazdu.
 * 1 dostawa – wszystkie, 2 – po 3, 3 – po 2, 4 – 2+2+1+1, 6 – po jednym (przy 6 RT); dalsze dostawy
 * czekają, a najpóźniejsze czekają najdłużej. Wózek przechodzi do innej dostawy tylko wtedy, gdy nie
 * wiezie palety (skończył bieżącą) – nikt nie zostawia roboty w połowie. Uzupełnianie ma pierwszeństwo:
 * przydzielony wózek z rolą uzupełniania bierze pilne uzupełnienia przed paletami swojej dostawy.
 */
export function balancePutawayTrucks(world: WorldState): void {
  if (world.manual?.putaway) return;
  const pool = Object.values(world.equipment)
    .filter((e) => e.type === 'reachTruck' && manned(world, e) && doesTask(e, 'putaway'))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  if (pool.length === 0) return;
  const arrived = (a: InboundAppointment) => a.arrivedAt ?? a.eta;
  const deliveries = Object.values(world.appointments)
    .filter((a) => a.status !== 'atDock' && hasPalletsToPutAway(world, a))
    .sort((a, b) => arrived(a) - arrived(b) || (a.id < b.id ? -1 : 1));
  // Cel: równy podział między pierwsze dostawy (tyle, ile jest wózków); nadwyżka – najwcześniejszym.
  const n = Math.min(deliveries.length, pool.length);
  const target = new Map<Id, number>();
  deliveries.slice(0, n).forEach((a, i) => target.set(a.id, Math.floor(pool.length / n) + (i < pool.length % n ? 1 : 0)));
  const count = new Map<Id, number>();
  for (const e of pool) if (e.putawayAppointmentId) count.set(e.putawayAppointmentId, (count.get(e.putawayAppointmentId) ?? 0) + 1);
  // Dostawa, która ma więcej niż cel (albo jest poza podziałem), oddaje wolne wózki.
  const over = (id: Id | null | undefined) => !id || (count.get(id) ?? 0) > (target.get(id) ?? 0);
  for (const e of pool) {
    if (e.taskId || !over(e.putawayAppointmentId)) continue;
    // Gdzie najbardziej brakuje (cel − przydzieleni), przy remisie – kto przyjechał wcześniej.
    let best: Id | null = null;
    let bestGap = 0;
    for (const a of deliveries.slice(0, n)) {
      const gap = (target.get(a.id) ?? 0) - (count.get(a.id) ?? 0);
      if (gap > bestGap) {
        best = a.id;
        bestGap = gap;
      }
    }
    if (!best) continue;
    if (e.putawayAppointmentId) count.set(e.putawayAppointmentId, (count.get(e.putawayAppointmentId) ?? 0) - 1);
    e.putawayAppointmentId = best;
    count.set(best, (count.get(best) ?? 0) + 1);
  }
}

/** Czy reach truck może wziąć to zadanie (rozlokowanie ręczne albo automat z podziałem na dostawy). */
export function putawayAllows(world: WorldState, eq: Equipment, task: { type: string; putawayOf?: Id; preferredVehicleId?: Id }): boolean {
  if (eq.type !== 'reachTruck' || task.preferredVehicleId) return true;
  // Automat: paletę dostawy wozi tylko wózek do niej przydzielony; inna praca (uzupełnianie) bez zmian.
  if (!world.manual?.putaway) return task.type !== 'putaway' || eq.putawayAppointmentId === task.putawayOf;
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
  if (!eq.replenishSaved && (eq.replenishing || (eq.replenishAisles ?? []).length > 0))
    eq.replenishSaved = { work: [...(eq.replenishWork ?? [])], aisles: [...(eq.replenishAisles ?? [])] };
  eq.replenishing = false;
  eq.replenishWork = [];
  eq.replenishAisles = [];
  return { ok: true };
}

/** „Zwolnij”: wózek odkłada paletę, którą wiezie, i czeka na polecenie. */
export function stopPutaway(world: WorldState, vehicleId: Id): CommandResult {
  const eq = world.equipment[vehicleId];
  if (!eq) return { ok: false, reason: 'Nie ma takiego wózka.' };
  eq.putawayAppointmentId = null;
  backToReplenishing(eq); // pożyczony z uzupełniania – wraca do swojej roboty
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
