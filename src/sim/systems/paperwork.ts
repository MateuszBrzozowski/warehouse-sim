// Biuro dokumentów: po załadunku TIR trasy stoi pod dokiem, aż biuro zrobi dokumenty WZ
// (plomba, WZ na każdy sklep, CMR, podpis kierowcy). Od etapu 10a (biuro ręcznie) do tej samej
// kolejki trafiają też dokumenty PZ dostaw – jedno biuro, jedna kolejka. Robią je osoby w biurze
// (po jednych dokumentach na osobę) – w kolejce (world.paperworkQueue, pierwsze = obsługiwane
// teraz) stoją numery tras (TR-…) i awizacji (AW-…). Bez priorytetu dokumenty trafiają na koniec
// kolejki. Gracz może dać im:
// - „Następna” – stają zaraz za obsługiwanymi i za wcześniej oznaczonymi jako „Następna”,
// - „Pilne” – wskakują na początek; przerwane dokumenty stają na drugim miejscu i zachowują
//   pozostały czas (po wznowieniu idą od miejsca, w którym stanęły).
// Cut-off liczy się do odjazdu, więc kolejka i dokumenty wliczają się do spóźnienia.

import type { Id, Paperwork, Route, SimTime, WorldState } from '../model/types';
import { PAPERWORK_SECONDS } from './inbound';
import { officeDesks } from './staff';
import type { CommandResult } from './yard';

// 4.12 (z graczem): WZ drukuje WMS – trasa ok. 12 min zamiast 20 (biuro było wąskim gardłem fali porannej).
const BASE_SECONDS = 6 * 60;
const PER_STORE_SECONDS = 90;

/** Czas dokumentów trasy: stała część (CMR, plomba, podpis) i WZ na każdy sklep. */
export function paperworkSeconds(route: Route): number {
  return BASE_SECONDS + PER_STORE_SECONDS * route.stopOrder.length;
}

function queue(world: WorldState): Id[] {
  return (world.paperworkQueue ??= []);
}

/** Czyje dokumenty: trasy (WZ) albo dostawy (PZ). */
function holder(world: WorldState, id: Id): { paperwork?: Paperwork } | undefined {
  return world.routes[id] ?? world.appointments[id];
}

export type PaperworkPlace = 'urgent' | 'next' | 'end';

/** Dokumenty idą do kolejki biura – na koniec albo z priorytetem gracza. */
export function enqueuePaperwork(world: WorldState, id: Id, seconds: number, place: PaperworkPlace = 'end', desks = officeDesks(world)): void {
  const h = holder(world, id);
  if (!h || h.paperwork) return;
  h.paperwork = { remaining: seconds, total: seconds };
  queue(world).push(id);
  if (place !== 'end' && queue(world).indexOf(id) >= Math.max(1, desks)) prioritizePaperwork(world, id, place, desks);
}

/**
 * Gracz zleca dokumenty (biuro ręcznie, etap 10a): WZ trasy po załadunku albo PZ dostawy po
 * kontroli – od razu („Pilne”), jako następne albo na koniec kolejki.
 */
export function startPaperwork(world: WorldState, id: Id, place: PaperworkPlace): CommandResult {
  const r = world.routes[id];
  if (r) {
    if (r.paperwork) return { ok: false, reason: `Biuro ma już dokumenty trasy ${r.id}.` };
    if (!r.loadDone) return { ok: false, reason: `Trasa ${r.id} nie jest jeszcze załadowana.` };
    r.loadDone = false;
    enqueuePaperwork(world, id, paperworkSeconds(r), place);
    return { ok: true };
  }
  const a = world.appointments[id];
  if (!a) return { ok: false, reason: 'Nie ma takiego TIR-a.' };
  if (a.paperwork) return { ok: false, reason: `Biuro ma już dokumenty PZ dostawy ${a.id}.` };
  if (a.status !== 'checked' || a.departAt !== null) return { ok: false, reason: `Dostawa ${a.id} nie czeka na dokumenty PZ.` };
  enqueuePaperwork(world, id, PAPERWORK_SECONDS, place);
  return { ok: true };
}

/**
 * Jedna runda pracy biura: pierwsze `desks` pozycji z kolejki (po jednej na osobę) idą naraz.
 * Gdy któraś skończy, zwolnione biurko w tym samym kroku bierze następną z kolejki.
 * Działa na kopii czasów (eta) albo na dokumentach świata (tick); onDone dostaje indeks i chwilę końca (s od startu).
 */
function runDesks(remaining: number[], desks: number, dt: number, onDone: (i: number, at: number) => void): void {
  const order = remaining.map((_, i) => i);
  let time = dt;
  while (order.length > 0 && time > 0 && desks > 0) {
    const active = order.slice(0, desks);
    const step = Math.min(time, ...active.map((i) => remaining[i]));
    for (const i of active) remaining[i] -= step;
    time -= step;
    for (const i of active) {
      if (remaining[i] > 0) continue;
      order.splice(order.indexOf(i), 1);
      onDone(i, dt - time);
    }
  }
}

/** Biuro pracuje nad początkiem kolejki (tyle naraz, ile osób). Zwraca numery tras i awizacji z gotowymi dokumentami. */
export function tickPaperwork(world: WorldState, dt: number, desks = officeDesks(world)): Id[] {
  const q = queue(world);
  for (let i = q.length - 1; i >= 0; i--) if (!holder(world, q[i])?.paperwork) q.splice(i, 1);
  const papers = q.map((id) => holder(world, id)!.paperwork!);
  const remaining = papers.map((p) => p.remaining);
  const done: Id[] = [];
  runDesks(remaining, desks, dt, (i) => done.push(q[i]));
  papers.forEach((p, i) => (p.remaining = remaining[i]));
  world.paperworkQueue = q.filter((id) => !done.includes(id));
  // Dostawa: dokumenty PZ gotowe – znika z biura (trasa zostaje z paperwork do odjazdu, jak dawniej).
  for (const id of done) if (world.appointments[id]) world.appointments[id].paperwork = undefined;
  return done;
}

/** Priorytet gracza: „urgent” przerywa bieżące dokumenty, „next” staje zaraz za bieżącymi. */
export function prioritizePaperwork(world: WorldState, id: Id, level: 'urgent' | 'next', desks = officeDesks(world)): CommandResult {
  const busy = Math.max(1, desks); // tyle pozycji z początku kolejki jest właśnie obsługiwanych
  const q = queue(world);
  const at = q.indexOf(id);
  const paper = holder(world, id)?.paperwork;
  if (at < 0 || !paper) return { ok: false, reason: `${id} nie czeka na dokumenty.` };
  if (at < busy) return { ok: false, reason: `Biuro już robi dokumenty ${id}.` };
  q.splice(at, 1);
  if (level === 'urgent') {
    // Przerwana (ostatnia z obsługiwanych) staje zaraz za obsługiwanymi – przed oznaczonymi jako „Następna”.
    const interrupted = holder(world, q[busy - 1])?.paperwork;
    if (interrupted) interrupted.priority = 'next';
    paper.priority = undefined;
    q.unshift(id);
    return { ok: true };
  }
  let pos = busy;
  while (pos < q.length && holder(world, q[pos])?.paperwork?.priority === 'next') pos++;
  paper.priority = 'next';
  q.splice(pos, 0, id);
  return { ok: true };
}

/** Za ile sekund skończą się dokumenty każdej pozycji z kolejki (null = biuro stoi) – także dla UI. */
export function deskFinishTimes(remaining: readonly number[], desks: number): (number | null)[] {
  const left = [...remaining];
  const out: (number | null)[] = remaining.map(() => null);
  runDesks(left, desks, left.reduce((x, y) => x + y, 0), (i, t) => (out[i] = t));
  return out;
}

/** Kiedy skończą się dokumenty: symulacja biura na obecnej obsadzie; null = nie ma ich w kolejce albo biuro stoi. */
export function paperworkEta(world: WorldState, id: Id, desks = officeDesks(world)): SimTime | null {
  const q = (world.paperworkQueue ?? []).filter((x) => holder(world, x)?.paperwork);
  const at = q.indexOf(id);
  if (at < 0) return null;
  const done = deskFinishTimes(q.map((x) => holder(world, x)!.paperwork!.remaining), desks)[at];
  return done === null ? null : world.time + done;
}

/**
 * Gracz ustawia kolejkę biura ręcznie (strzałki): dokumenty `id` idą na miejsce `toIndex`
 * (0 = na samą górę). Wskoczenie między obsługiwane przerywa dokumenty, które wypadną poza
 * obsadę biura – zachowują pozostały czas i wracają, gdy przyjdzie ich kolej.
 */
export function movePaperwork(world: WorldState, id: Id, toIndex: number): CommandResult {
  const q = queue(world);
  const at = q.indexOf(id);
  const paper = holder(world, id)?.paperwork;
  if (at < 0 || !paper) return { ok: false, reason: `${id} nie czeka na dokumenty.` };
  if (!Number.isInteger(toIndex)) return { ok: false, reason: 'Złe miejsce w kolejce.' };
  const to = Math.max(0, Math.min(q.length - 1, toIndex));
  q.splice(at, 1);
  q.splice(to, 0, id);
  // Kolejność ustawiona ręcznie – oznaczenie „Następna” traci znaczenie dla tej pozycji.
  paper.priority = undefined;
  return { ok: true };
}
