// Strefy i podstrefy kompletacji. Hala jest podzielona tak, jak leży towar – A (szybkie, przy
// wysyłkach), B (standardowe), C (chemia) – a strefy A i B dalej na podstrefy po kilka
// kolejnych alej (A1–A4, B1–B3). Paleta sklepu powstaje w jednej strefie (osobne palety
// z A, B i C) i przechodzi przez jej podstrefy po kolei (pick and pass): kompletator zbiera
// w swoich alejach i odstawia paletę na stanowisko przekazania (P&D) na wejściu do następnej
// podstrefy z przystankami tej palety; stamtąd zabiera ją kompletator tamtej podstrefy.
// Ostatni wiezie paletę na pole wysyłki.
//
// Kompletator ma podstrefę i jeździ tylko w niej – w podstrefie jest najwyżej
// MAX_PICKERS_PER_SUBZONE kompletatorów (od 3.12 – 4; przy limicie 3 wózków z pracą w alei czasem
// jeden poczeka na wjazd, ale koła korka nie będzie).
// Automat co ZONE_BALANCE_EVERY_S przenosi wolnych kompletatorów tam, gdzie czeka więcej
// pracy; gracz może przypiąć kompletatora do podstrefy na stałe.

import { manned } from '../systems/staff';
import type { Equipment, Id, Location, PickStop, Task, WorldState } from '../model/types';
import { PICK_CARTON_SECONDS, PICK_STOP_SECONDS } from '../movement/equipment';

export interface PickSubzone {
  id: string;
  /** Strefa towaru (adresowa): A, B, C. */
  zone: string;
  /** Aleje od–do (włącznie). */
  from: number;
  to: number;
}

/** Podstrefy w kolejności wężyka w każdej strefie. */
export const PICK_SUBZONES: PickSubzone[] = [
  // A po równo, po 5 alej (decyzja gracza 3.12.2026). Wężyk podstrefy z nieparzystą liczbą alej
  // kończy się po drugiej stronie, więc przekazanie A1→A2 i A3→A4 stoi przy alei głównej (od
  // strony pól wysyłek), a A2→A3 przy alei poprzecznej – P&D jest tam, gdzie kończy się wężyk.
  { id: 'A1', zone: 'A', from: 1, to: 5 },
  { id: 'A2', zone: 'A', from: 6, to: 10 },
  { id: 'A3', zone: 'A', from: 11, to: 15 },
  { id: 'A4', zone: 'A', from: 16, to: 20 },
  // Granice w B po alejach nieparzystych: przekazanie zawsze po prawej, przy alei poprzecznej
  // (po lewej na alei głównej wjeżdżają pasy bufora przyjęć).
  { id: 'B1', zone: 'B', from: 1, to: 7 },
  { id: 'B2', zone: 'B', from: 8, to: 13 },
  { id: 'B3', zone: 'B', from: 14, to: 20 },
  { id: 'C', zone: 'C', from: 1, to: 99 },
];
export const PICK_SUBZONE_IDS = PICK_SUBZONES.map((s) => s.id);

/**
 * Najwięcej kompletatorów w jednej podstrefie. 4 we wszystkich (3.12.2026, decyzja gracza): przy flocie
 * ×4 (26 KP) limit 3 × 8 podstref = 24 zostawiał dwóch bez pracy; ten sam limit wszędzie, bo inaczej
 * gracz nie zrozumie, czemu mała A ma 4, a duża B 3.
 */
export const MAX_PICKERS_PER_SUBZONE = 4;

/** Strefa adresowa stanowisk P&D strefy towaru: "PA-06-001-0-1" = P&D przed aleją A-06, czoło 1, miejsce 1. */
export const handoverZone = (zone: string): string => `P${zone}`;

/** Co ile sekund automat przegląda przydział podstref. */
export const ZONE_BALANCE_EVERY_S = 10;

/**
 * Szacunek czasu na jedną część palety poza przystankami: dojazd, przejazdy między alejami,
 * odstawienie (na P&D albo pole) i podjęcie z P&D (s). Do zastąpienia pomiarem.
 */
export const PICK_TASK_OVERHEAD_S = 150;
/** Przejazd między przystankami w podstrefie (s, średnio). */
export const PICK_STOP_TRAVEL_S = 8;

export function subzoneOf(zone: string, aisle: number): PickSubzone | undefined {
  return PICK_SUBZONES.find((s) => s.zone === zone && aisle >= s.from && aisle <= s.to);
}

/** Podstrefa przystanku (lokacji kompletacyjnej). */
export function stopSubzone(world: WorldState, stop: PickStop): string | null {
  const loc = world.locations[stop.locationId];
  return loc ? (subzoneOf(loc.zone, loc.aisle)?.id ?? null) : null;
}

/** Dzieli przystanki palety (w kolejności wężyka) na części według podstref. */
export function splitLegs(world: WorldState, stops: PickStop[]): { subzone: string; picks: PickStop[] }[] {
  const legs: { subzone: string; picks: PickStop[] }[] = [];
  for (const s of stops) {
    const sub = stopSubzone(world, s) ?? '?';
    const last = legs[legs.length - 1];
    if (last && last.subzone === sub) last.picks.push(s);
    else legs.push({ subzone: sub, picks: [s] });
  }
  return legs;
}

/** Podstrefa zadania kompletacji (część palety). */
export function taskSubzone(world: WorldState, task: Task): string | null {
  if (task.subzone) return task.subzone;
  const first = task.picks?.[0];
  return first ? stopSubzone(world, first) : null;
}

// Stanowiska P&D według podstrefy, na której wejściu stoją. Lokacje są stałe – liczymy raz.
const handoverCache = new WeakMap<Record<Id, Location>, Map<string, Location[]>>();
function handoversBySubzone(world: WorldState): Map<string, Location[]> {
  let map = handoverCache.get(world.locations);
  if (!map) {
    map = new Map();
    for (const l of Object.values(world.locations)) {
      if (l.type !== 'handover') continue;
      const sub = PICK_SUBZONES.find((s) => handoverZone(s.zone) === l.zone && s.from === l.aisle);
      if (!sub) continue;
      if (!map.has(sub.id)) map.set(sub.id, []);
      map.get(sub.id)!.push(l);
    }
    for (const list of map.values()) list.sort((a, b) => (a.id < b.id ? -1 : 1));
    handoverCache.set(world.locations, map);
  }
  return map;
}

/** Wolne stanowisko P&D na wejściu do podstrefy (bez palety, bez rezerwacji). */
export function freeHandoverFor(world: WorldState, subzone: string): Location | null {
  for (const l of handoversBySubzone(world).get(subzone) ?? []) {
    if (l.palletIds.length === 0 && !l.reservedByTaskId && !l.blocked) return l;
  }
  return null;
}

/** Szacowany czas (s) części palety: przystanki, kartony i stały narzut. */
export function legWorkSeconds(picks: PickStop[], started: boolean): number {
  const left = picks.filter((p) => !p.done);
  const cartons = left.reduce((s, p) => s + p.cartons, 0);
  return (started ? PICK_TASK_OVERHEAD_S / 2 : PICK_TASK_OVERHEAD_S) + left.length * (PICK_STOP_SECONDS + PICK_STOP_TRAVEL_S) + cartons * PICK_CARTON_SECONDS;
}

/** Praca czekająca w podstrefach (s): części palet do zrobienia, także dalsze części w łańcuchu. */
export function subzoneWork(world: WorldState): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(PICK_SUBZONE_IDS.map((id) => [id, 0]));
  for (const t of Object.values(world.tasks)) {
    if (t.type !== 'pick' || t.status === 'done' || t.status === 'cancelled') continue;
    const sub = taskSubzone(world, t);
    if (sub && sub in out) out[sub] += legWorkSeconds(t.picks ?? [], t.status === 'inProgress');
    for (const leg of t.legs ?? []) if (leg.subzone in out) out[leg.subzone] += legWorkSeconds(leg.picks, false);
  }
  return out;
}

/** Podstrefy kompletatora: kilka od gracza (2.12) albo jedna (automat, stary zapis). */
export function zonesOf(eq: Equipment): string[] {
  if (eq.pickZones?.length) return eq.pickZones;
  return eq.pickZone ? [eq.pickZone] : [];
}

/** Ustawia podstrefy kompletatora (`pickZone` = pierwsza, dla automatu i starego kodu). */
export function setZones(eq: Equipment, zones: string[]): void {
  eq.pickZone = zones[0] ?? null;
  if (zones.length > 1) eq.pickZones = [...zones];
  else delete eq.pickZones;
}

/** Kompletator bierze tylko części palet ze swoich podstref; bez podstrefy – nie kompletuje. */
export function pickerFits(world: WorldState, eq: Equipment, task: Task): boolean {
  if (task.type !== 'pick') return true;
  const sub = taskSubzone(world, task);
  return !!sub && zonesOf(eq).includes(sub);
}

/**
 * Ile kolejnych części palety (`task.legs`) kompletator zrobi od razu, bez odstawiania na P&D (2.12):
 * te, które są w jego podstrefach – po kolei, aż do pierwszej obcej. Paleta jedzie z nim dalej.
 */
export function legsToAbsorb(eq: Equipment, task: Task): number {
  const zones = zonesOf(eq);
  if (zones.length < 2) return 0;
  let n = 0;
  for (const leg of task.legs ?? []) {
    if (!zones.includes(leg.subzone)) break;
    n++;
  }
  return n;
}

/**
 * Automat: kompletatorzy bez przypięcia dostają podstrefy proporcjonalnie do czekającej pracy,
 * najwyżej MAX_PICKERS_PER_SUBZONE w podstrefie (razem z przypiętymi), każda podstrefa z pracą –
 * co najmniej jeden. Przenosi tylko wolnych (bez zadania). Kto się nie zmieści, czeka bez
 * podstrefy na postoju.
 */
export function balancePickZones(world: WorldState): void {
  const pickers = Object.values(world.equipment)
    // Wózek bez człowieka nie kompletuje – nie dostaje podstrefy w podziale.
    .filter((e) => e.type === 'orderPicker' && manned(world, e))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const auto = pickers.filter((e) => !e.pickZoneManual);
  if (auto.length === 0) return;
  const work = subzoneWork(world);
  const ids = PICK_SUBZONE_IDS.filter((id) => work[id] > 0);
  if (ids.length === 0) return;

  const manual: Record<string, number> = {};
  for (const e of pickers) if (e.pickZoneManual) for (const z of zonesOf(e)) manual[z] = (manual[z] ?? 0) + 1;
  const target = splitPickers(work, auto.length, manual);

  const count: Record<string, number> = {};
  for (const e of auto) if (e.pickZone) count[e.pickZone] = (count[e.pickZone] ?? 0) + 1;
  const surplus = (e: Equipment) => !e.taskId && (!e.pickZone || (count[e.pickZone] ?? 0) > (target[e.pickZone] ?? 0));
  for (const id of ids) {
    while ((count[id] ?? 0) < (target[id] ?? 0)) {
      const free = auto.find((e) => !e.pickZone && !e.taskId) ?? auto.find((e) => surplus(e) && e.pickZone !== id);
      if (!free) break;
      if (free.pickZone) count[free.pickZone]--;
      setZones(free, [id]);
      count[id] = (count[id] ?? 0) + 1;
    }
  }
}

/**
 * Rozdział `count` kompletatorów automatu na podstrefy z pracą: po kolei dokładamy jednego tam,
 * gdzie na jednego przypada najwięcej pracy (razem z przypiętymi – `manual`), najwyżej
 * MAX_PICKERS_PER_SUBZONE w podstrefie. Kto się nie zmieści, zostaje bez podstrefy.
 */
export function splitPickers(work: Record<string, number>, count: number, manual: Record<string, number>): Record<string, number> {
  const ids = PICK_SUBZONE_IDS.filter((id) => work[id] > 0);
  const room = (id: string) => Math.max(0, MAX_PICKERS_PER_SUBZONE - (manual[id] ?? 0));
  const target: Record<string, number> = {};
  for (let n = 0; n < count; n++) {
    let best: string | null = null;
    let bestLoad = 0;
    for (const id of ids) {
      if ((target[id] ?? 0) >= room(id)) continue;
      const load = work[id] / ((target[id] ?? 0) + (manual[id] ?? 0) + 1);
      if (load > bestLoad) {
        best = id;
        bestLoad = load;
      }
    }
    if (!best) break;
    target[best] = (target[best] ?? 0) + 1;
  }
  return target;
}

/**
 * Gracz przypina kompletatora do podstrefy (null = z powrotem automat). Kompletacja ręcznie (2.12):
 * klik przełącza – dodaje podstrefę do jego listy albo ją zabiera; null zdejmuje ze wszystkich.
 */
export function setPickZone(world: WorldState, vehicleId: Id, zone: string | null): { ok: true } | { ok: false; reason: string } {
  const eq = world.equipment[vehicleId];
  if (!eq) return { ok: false, reason: 'Nie ma takiego wózka.' };
  if (eq.type !== 'orderPicker') return { ok: false, reason: 'Podstrefę kompletacji ma tylko wózek kompletacyjny.' };
  // Kompletacja ręcznie (etap 10d): podstrefę daje tylko gracz; null = „Odwołaj” – na postój.
  // Zmiana działa po bieżącej części palety (zadanie już wzięte kompletator dokończy).
  if (world.manual?.picking) {
    if (zone === null) {
      setZones(eq, []);
      eq.pickZoneManual = true;
      return { ok: true };
    }
    if (!PICK_SUBZONE_IDS.includes(zone)) return { ok: false, reason: 'Nie ma takiej podstrefy.' };
    const mine = zonesOf(eq);
    if (mine.includes(zone)) {
      setZones(eq, mine.filter((z) => z !== zone));
      eq.pickZoneManual = true;
      return { ok: true };
    }
    if (!manned(world, eq)) return { ok: false, reason: `Na ${eq.id} nikt nie siedzi – posadź kogoś w zakładce „Ludzie”.` };
    const there = Object.values(world.equipment).filter((e) => e.id !== eq.id && e.type === 'orderPicker' && zonesOf(e).includes(zone) && manned(world, e)).length;
    if (there >= MAX_PICKERS_PER_SUBZONE) return { ok: false, reason: `W podstrefie ${zone} jest już ${MAX_PICKERS_PER_SUBZONE} kompletatorów.` };
    // Kolejność jak w hali (A1…A4, B1…B3, C) – czytelnie na przyciskach i w opisach.
    setZones(eq, PICK_SUBZONE_IDS.filter((z) => z === zone || mine.includes(z)));
    eq.pickZoneManual = true;
    return { ok: true };
  }
  if (zone === null) {
    eq.pickZoneManual = false;
    delete eq.pickZones;
    return { ok: true };
  }
  if (!PICK_SUBZONE_IDS.includes(zone)) return { ok: false, reason: 'Nie ma takiej podstrefy.' };
  const pinned = Object.values(world.equipment).filter((e) => e.id !== eq.id && e.pickZoneManual && e.pickZone === zone).length;
  if (pinned >= MAX_PICKERS_PER_SUBZONE) return { ok: false, reason: `W podstrefie ${zone} jest już ${MAX_PICKERS_PER_SUBZONE} przypiętych kompletatorów.` };
  setZones(eq, [zone]);
  eq.pickZoneManual = true;
  return { ok: true };
}
