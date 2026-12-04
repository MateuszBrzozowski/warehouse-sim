// Zajmowanie odcinków (przepisy ruchu w docs/DESIGN.md).
//
// Odcinek trzyma najwyżej jeden wózek. Wózek zgłasza grupę odcinków, które
// chce zająć naraz (zwykły odcinek sam, skrzyżowanie razem z odcinkiem za
// nim – „na skrzyżowaniu się nie stoi”). Grupa jest przyznawana w całości
// albo wcale. Pierwszeństwo ma wcześniejsze zgłoszenie; przy remisie
// jadący aleją główną przed wyjeżdżającym z alei roboczej. Zgłoszenie,
// którego nie da się teraz spełnić (część grupy zajęta), nie blokuje
// późniejszych – ale gdy się zwolni, wygrywa, bo jest najstarsze.

import type { Id } from '../model/types';
import type { CellId, CellNet, CellVisit } from './cells';

export interface CellRequest {
  cells: CellId[];
  /** Chwila pierwszego zgłoszenia (przy zmianie grupy zostaje). */
  since: number;
  /** Jedzie aleją główną (nie wyjeżdża z alei roboczej) – wygrywa remis. */
  main: boolean;
  /** Wjeżdża do pasa przelotowego WB albo z niego wyjeżdża przez skrzyżowanie – ustępuje jadącym prosto. */
  yields?: boolean;
}

export interface TrafficState {
  /** Kto trzyma odcinek. */
  holder: Record<CellId, Id>;
  /** Oczekujące zgłoszenia, po jednym na wózek. */
  requests: Record<Id, CellRequest>;
}

export function emptyTraffic(): TrafficState {
  return { holder: {}, requests: {} };
}

/** Zgłasza (albo odnawia) chęć zajęcia grupy odcinków. */
export function requestCells(state: TrafficState, vehicleId: Id, cells: CellId[], now: number, main: boolean, yields = false): void {
  const prev = state.requests[vehicleId];
  state.requests[vehicleId] = yields ? { cells, since: prev ? prev.since : now, main, yields } : { cells, since: prev ? prev.since : now, main };
}

export function cancelRequest(state: TrafficState, vehicleId: Id): void {
  delete state.requests[vehicleId];
}

export function isFree(state: TrafficState, cell: CellId, vehicleId: Id): boolean {
  const h = state.holder[cell];
  return h === undefined || h === vehicleId;
}

export function holds(state: TrafficState, vehicleId: Id, cell: CellId): boolean {
  return state.holder[cell] === vehicleId;
}

/** Zajmuje odcinki od razu (np. wózek stojący na starcie). Zwraca false, gdy któryś jest cudzy. */
export function seize(state: TrafficState, vehicleId: Id, cells: CellId[]): boolean {
  if (!cells.every((c) => isFree(state, c, vehicleId))) return false;
  for (const c of cells) state.holder[c] = vehicleId;
  return true;
}

/**
 * Przyznaje oczekujące grupy: najpierw jadący prosto (wjeżdżający do pasa WB i wyjeżdżający
 * z niego ustępują – 3.12, zasada użytkownika), potem od najstarszego zgłoszenia, przy remisie
 * aleja główna, potem numer wózka. Zwraca wózki, które dostały odcinki.
 */
export function resolve(state: TrafficState): Id[] {
  const order = Object.entries(state.requests).sort(
    ([va, a], [vb, b]) =>
      Number(!!a.yields) - Number(!!b.yields) || a.since - b.since || Number(b.main) - Number(a.main) || (va < vb ? -1 : va > vb ? 1 : 0),
  );
  const granted: Id[] = [];
  for (const [vehicleId, req] of order) {
    if (!req.cells.every((c) => isFree(state, c, vehicleId))) continue;
    for (const c of req.cells) state.holder[c] = vehicleId;
    delete state.requests[vehicleId];
    granted.push(vehicleId);
  }
  return granted;
}

export function release(state: TrafficState, vehicleId: Id, cell: CellId): void {
  if (state.holder[cell] === vehicleId) delete state.holder[cell];
}

/** Zwalnia wszystkie odcinki wózka poza podanymi. */
export function releaseAllExcept(state: TrafficState, vehicleId: Id, keep: Iterable<CellId>): void {
  const k = new Set(keep);
  for (const [cell, h] of Object.entries(state.holder)) if (h === vehicleId && !k.has(cell)) delete state.holder[cell];
}

export function heldBy(state: TrafficState, vehicleId: Id): CellId[] {
  return Object.entries(state.holder)
    .filter(([, h]) => h === vehicleId)
    .map(([c]) => c);
}

/**
 * Dzieli kolejne odcinki trasy na grupy zajmowane naraz: zwykły odcinek sam,
 * skrzyżowanie (i kolejne skrzyżowania tuż za nim) razem z pierwszym
 * zwykłym odcinkiem za nimi; tak samo odcinki zajmowane w trakcie obrotu w miejscu. Na końcu trasy grupa może kończyć się skrzyżowaniem.
 * Jeden tor w obie strony (pas przy doku przyjęć) jak szlak jednotorowy: cały przejazd
 * aż do miejsca pracy (albo do zjazdu z toru) to jedna grupa – kto wjeżdża, ma wolną
 * drogę do celu, więc dwa wózki nie spotkają się czołowo.
 * Zatoczka P&D (3.12.2026): wjazd, praca przy palecie i wyjazd aż do odcinka za skrzyżowaniem
 * to jedna grupa – pracujący trzyma skrzyżowanie przed zatoczką, więc następny czeka przed nim
 * (a nie w nim) i nikt nie zatrzyma wyjeżdżającego. Od strony pól wysyłek kratka zatoczki jest
 * sklejona z wylotem pola i bez tego KP z pola stawał w skrzyżowaniu, czekając na zatoczkę,
 * a ten w zatoczce – na skrzyżowanie.
 * Jazda pod prąd alei (4.12, KP wraca w swojej alei do pierwszego zbioru) jak szlak jednotorowy:
 * cała droga aż do miejsca pracy to jedna grupa.
 */
export function claimGroups(net: CellNet, visits: CellVisit[]): CellVisit[][] {
  const groups: CellVisit[][] = [];
  let pending: CellVisit[] = [];
  let inBay = false;
  for (const v of visits) {
    pending.push(v);
    const cell = net.cells.get(v.cell);
    if (cell?.bay) {
      inBay = true;
      continue;
    }
    if (inBay && cell?.kind !== 'lane') continue;
    inBay = false;
    if (cell?.kind !== 'junction' && !v.turn && !((cell?.single || v.against) && !v.stop)) {
      groups.push(pending);
      pending = [];
    }
  }
  if (pending.length) groups.push(pending);
  return groups;
}
