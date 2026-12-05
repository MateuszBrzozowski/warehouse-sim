// Kompletacja według alej (4.12.2026, „aleje zamiast podstref”, zasady w docs/DESIGN.md).
// Hala jest podzielona tak, jak leży towar – A (szybkie, przy wysyłkach), B (standardowe),
// C (chemia). Paleta sklepu powstaje w jednej strefie (osobne palety z A, B i C) i przechodzi
// przez jej aleje wężykiem. Kompletator ma listę alej (dowolnych) i bierze pracę tylko z nich.
// Paleta idzie na stanowisko przekazania (P&D) tylko przy zmianie kompletatora: kolejne aleje
// tego samego KP – jedzie z nią dalej sam. P&D stoi przy każdej alei poza pierwszą, po stronie
// wjazdu (worldgen/warehouse.ts); odstawia się na P&D alei, od której zaczyna się odcinek
// następnego, a gdy pełne – na najbliższe wolne po drodze.
//
// W alei jest najwyżej AISLE_PICKER_LIMIT przypisanych kompletatorów. Podstrefy (A1–A4, B1–B3, C)
// zostają jako gotowe grupy alej do przypisywania hurtem.
// Automat (debug i próby) co AUTO_PLAN_EVERY_S dzieli aleje każdej strefy na bloki sąsiednich alej
// o podobnej pracy i rozstawia ludzi: najszybsi na najcięższe bloki. Przenosi tylko wolnych.

import { manned, operatorOf } from '../systems/staff';
import type { Equipment, Id, Location, PickStop, Task, WorldState } from '../model/types';
import { PICK_CARTON_SECONDS, PICK_STOP_SECONDS } from '../movement/equipment';
import { DEFAULT_WAREHOUSE } from '../worldgen/config';
import { tempoOn } from '../worldgen/staff';

export interface PickSubzone {
  id: string;
  /** Strefa towaru (adresowa): A, B, C. */
  zone: string;
  /** Aleje od–do (włącznie). */
  from: number;
  to: number;
}

/** Grupy alej (dawne podstrefy) w kolejności wężyka – do przypisywania hurtem. */
export const PICK_SUBZONES: PickSubzone[] = [
  { id: 'A1', zone: 'A', from: 1, to: 5 },
  { id: 'A2', zone: 'A', from: 6, to: 10 },
  { id: 'A3', zone: 'A', from: 11, to: 15 },
  { id: 'A4', zone: 'A', from: 16, to: 20 },
  { id: 'B1', zone: 'B', from: 1, to: 7 },
  { id: 'B2', zone: 'B', from: 8, to: 13 },
  { id: 'B3', zone: 'B', from: 14, to: 20 },
  { id: 'C', zone: 'C', from: 1, to: 3 },
];
export const PICK_SUBZONE_IDS = PICK_SUBZONES.map((s) => s.id);

/** Najwięcej kompletatorów przypisanych do jednej alei (domyślny limit KP alei). */
export const AISLE_PICKER_LIMIT = 3;
/** Domyślny limit RT alei: uzupełnianie i pełna paleta – jeden reach truck naraz (2.12). */
export const AISLE_RT_LIMIT = 1;
/** Zakres selectów limitów alei w UI. */
export const AISLE_KP_MAX = 5;
export const AISLE_RT_MAX = 2;

/** Limit KP alei: ilu kompletatorów może ją mieć przypisaną. */
export const kpLimit = (world: WorldState, aisle: string): number => world.aisleLimits?.[aisle]?.kp ?? AISLE_PICKER_LIMIT;
/** Limit RT alei: ile reach trucków naraz z uzupełnianiem albo pełną paletą. */
export const rtLimit = (world: WorldState, aisle: string): number => world.aisleLimits?.[aisle]?.rt ?? AISLE_RT_LIMIT;
/** Ile wózków naraz może mieć pracę w alei: limit KP + limit RT (4.12, decyzja gracza – za dużo = korek na jego ryzyko). */
export const vehicleLimit = (world: WorldState, aisle: string): number => kpLimit(world, aisle) + rtLimit(world, aisle);

/** Strefa adresowa stanowisk P&D strefy towaru: "PA-06-001-0-1" = P&D alei A-06, miejsce 1. */
export const handoverZone = (zone: string): string => `P${zone}`;

/** Co ile sekund automat przegląda przydział (przenosi wolnych do bieżącego planu). */
export const ZONE_BALANCE_EVERY_S = 10;
/** Co ile sekund automat układa bloki alej od nowa. */
export const AUTO_PLAN_EVERY_S = 180;

/**
 * Szacunek czasu na jedną część palety poza przystankami: dojazd, przejazdy między alejami,
 * odstawienie (na P&D albo pole) i podjęcie z P&D (s). Do zastąpienia pomiarem.
 */
export const PICK_TASK_OVERHEAD_S = 150;
/** Przejazd między przystankami w alei (s, średnio). */
export const PICK_STOP_TRAVEL_S = 8;

// --- Aleje ---

/** Klucz alei: "A-07". */
export const aisleKey = (zone: string, aisle: number): string => `${zone}-${String(aisle).padStart(2, '0')}`;

/** Strefa i numer z klucza alei. */
export function parseAisle(key: string): { zone: string; aisle: number } {
  const [zone, n] = key.split('-');
  return { zone, aisle: Number(n) };
}

/** Wszystkie aleje kompletacji w kolejności grup (A-01…A-20, B-01…B-20, C-01…C-03). */
export const PICK_AISLES: string[] = PICK_SUBZONES.flatMap((s) => {
  const block = DEFAULT_WAREHOUSE.blocks.find((b) => b.zone === s.zone);
  const to = Math.min(s.to, block?.aisles ?? s.to);
  return Array.from({ length: Math.max(0, to - s.from + 1) }, (_, i) => aisleKey(s.zone, s.from + i));
});
const AISLE_ORDER = new Map(PICK_AISLES.map((k, i) => [k, i]));
export const PICK_ZONES = [...new Set(PICK_SUBZONES.map((s) => s.zone))];

// Grupa każdej alei i aleje każdej grupy – liczone raz (UI pyta o nie setki razy na migawkę;
// liczenie za każdym razem zacinało zakładkę „Wózki KP”, 4.12).
const AISLE_GROUP = new Map<string, string>();
const GROUP_AISLES = new Map<string, string[]>(PICK_SUBZONES.map((s) => [s.id, []]));
for (const k of PICK_AISLES) {
  const { zone, aisle } = parseAisle(k);
  const g = PICK_SUBZONES.find((s) => s.zone === zone && aisle >= s.from && aisle <= s.to);
  if (!g) continue;
  AISLE_GROUP.set(k, g.id);
  GROUP_AISLES.get(g.id)!.push(k);
}

/** Aleje grupy (dawnej podstrefy). Nie zmieniać zwróconej tablicy. */
export function groupAisles(groupId: string): string[] {
  return GROUP_AISLES.get(groupId) ?? [];
}

/** Grupa alei (do prognoz i tempa). */
export function groupOfAisle(key: string): string | null {
  return AISLE_GROUP.get(key) ?? null;
}

export function subzoneOf(zone: string, aisle: number): PickSubzone | undefined {
  return PICK_SUBZONES.find((s) => s.zone === zone && aisle >= s.from && aisle <= s.to);
}

/** Lista alej do czytania: "A-01…A-05, B-07". */
export function describeAisles(keys: string[]): string {
  const sorted = [...keys].sort(byAisleOrder);
  const out: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && parseAisle(sorted[j + 1]).zone === parseAisle(sorted[i]).zone && parseAisle(sorted[j + 1]).aisle === parseAisle(sorted[j]).aisle + 1) j++;
    out.push(j > i + 1 ? `${sorted[i]}…${sorted[j]}` : j === i + 1 ? `${sorted[i]}, ${sorted[j]}` : sorted[i]);
    i = j + 1;
  }
  return out.join(', ');
}

const byAisleOrder = (a: string, b: string) => (AISLE_ORDER.get(a) ?? 1e9) - (AISLE_ORDER.get(b) ?? 1e9) || (a < b ? -1 : a > b ? 1 : 0);

/** Aleja przystanku (lokacji kompletacyjnej). */
export function stopAisle(world: WorldState, stop: PickStop): string | null {
  const loc = world.locations[stop.locationId];
  return loc ? aisleKey(loc.zone, loc.aisle) : null;
}

/** Dzieli przystanki palety (w kolejności wężyka) na części według alej. */
export function splitLegs(world: WorldState, stops: PickStop[]): { aisle: string; picks: PickStop[] }[] {
  const legs: { aisle: string; picks: PickStop[] }[] = [];
  for (const s of stops) {
    const aisle = stopAisle(world, s) ?? '?';
    const last = legs[legs.length - 1];
    if (last && last.aisle === aisle) last.picks.push(s);
    else legs.push({ aisle, picks: [s] });
  }
  return legs;
}

/** Aleja zadania kompletacji (część palety). */
export function taskAisle(world: WorldState, task: Task): string | null {
  if (task.aisle) return task.aisle;
  const first = task.picks?.[0];
  return first ? stopAisle(world, first) : null;
}

// --- Stanowiska P&D ---

// Stanowiska P&D według alei, przy której stoją. Lokacje są stałe – liczymy raz.
const handoverCache = new WeakMap<Record<Id, Location>, Map<string, Location[]>>();
function handoversByAisle(world: WorldState): Map<string, Location[]> {
  let map = handoverCache.get(world.locations);
  if (!map) {
    map = new Map();
    for (const l of Object.values(world.locations)) {
      if (l.type !== 'handover') continue;
      const key = aisleKey(l.zone.slice(1), l.aisle);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(l);
    }
    for (const list of map.values()) list.sort((a, b) => (a.id < b.id ? -1 : 1));
    handoverCache.set(world.locations, map);
  }
  return map;
}

/** Stanowiska P&D przy alei (puste, gdy aleja nie ma P&D – aleja 1). */
export function handoversOf(world: WorldState, aisle: string): Location[] {
  return handoversByAisle(world).get(aisle) ?? [];
}

const freeSpot = (l: Location) => l.palletIds.length === 0 && !l.reservedByTaskId && !l.blocked;

/**
 * Wolne P&D dla palety, której następny odcinek zaczyna się w alei `next`: najpierw przy niej,
 * a gdy pełne – najbliższe wolne po drodze (aleje tej samej strefy między ostatnią aleją
 * odstawiającego `prev` a `next`, od najbliższej `next`).
 */
export function freeHandoverFor(world: WorldState, next: string, prev?: string | null): Location | null {
  const n = parseAisle(next);
  const p = prev ? parseAisle(prev) : null;
  const lowest = p && p.zone === n.zone ? p.aisle + 1 : n.aisle;
  for (let a = n.aisle; a >= lowest; a--) {
    const spot = handoversOf(world, aisleKey(n.zone, a)).find(freeSpot);
    if (spot) return spot;
  }
  return null;
}

// --- Praca ---

/** Szacowany czas (s) części palety: przystanki, kartony i stały narzut. */
export function legWorkSeconds(picks: PickStop[], started: boolean): number {
  const left = picks.filter((p) => !p.done);
  const cartons = left.reduce((s, p) => s + p.cartons, 0);
  return (started ? PICK_TASK_OVERHEAD_S / 2 : PICK_TASK_OVERHEAD_S) + left.length * (PICK_STOP_SECONDS + PICK_STOP_TRAVEL_S) + cartons * PICK_CARTON_SECONDS;
}

/** Praca czekająca w alejach (s): części palet do zrobienia, także dalsze części w łańcuchu. */
export function aisleWork(world: WorldState): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(PICK_AISLES.map((id) => [id, 0]));
  for (const t of Object.values(world.tasks)) {
    if (t.type !== 'pick' || t.status === 'done' || t.status === 'cancelled') continue;
    const a = taskAisle(world, t);
    if (a && a in out) out[a] += legWorkSeconds(t.picks ?? [], t.status === 'inProgress');
    for (const leg of t.legs ?? []) if (leg.aisle in out) out[leg.aisle] += legWorkSeconds(leg.picks, false);
  }
  return out;
}

// --- Przydział kompletatorów ---

/** Aleje kompletatora (w kolejności hali). */
export function aislesOf(eq: Equipment): string[] {
  return eq.pickAisles ?? [];
}

/** Grupy (dawne podstrefy), w których kompletator ma choć jedną aleję – do opisów i UI. */
export function groupsOf(eq: Equipment): string[] {
  const mine = new Set(aislesOf(eq).map((k) => AISLE_GROUP.get(k)));
  return PICK_SUBZONE_IDS.filter((g) => mine.has(g));
}

/** Czy kompletator ma wszystkie aleje grupy. */
export function hasGroup(eq: Equipment, groupId: string): boolean {
  const mine = aislesOf(eq);
  return groupAisles(groupId).every((k) => mine.includes(k));
}

/** Ustawia aleje kompletatora (porządkuje według hali). */
export function setAisles(eq: Equipment, aisles: string[]): void {
  if (aisles.length) eq.pickAisles = [...new Set(aisles)].sort(byAisleOrder);
  else delete eq.pickAisles;
}

/** Ilu kompletatorów z człowiekiem ma przypisaną aleję (bez `except`) – także na „jedno zadanie”. */
export function pickersInAisle(world: WorldState, aisle: string, except?: Id): number {
  let n = 0;
  for (const e of Object.values(world.equipment)) {
    if (e.id === except || e.type !== 'orderPicker' || !manned(world, e)) continue;
    if (aislesOf(e).includes(aisle) || e.oneTask?.aisle === aisle) n++;
  }
  return n;
}

/**
 * Kompletator bierze tylko części palet ze swoich alej; bez alej – nie kompletuje.
 * Na „jedno zadanie” – do startu tylko z tamtej alei.
 */
export function pickerFits(world: WorldState, eq: Equipment, task: Task): boolean {
  if (task.type !== 'pick') return true;
  const a = taskAisle(world, task);
  if (eq.oneTask) return a === eq.oneTask.aisle;
  return !!a && aislesOf(eq).includes(a);
}

/** Ile sekund (czasu gry) kompletator na „jedno zadanie” czeka na pracę, zanim zrezygnuje. */
export const ONE_TASK_WAIT_S = 15;

/**
 * „Jedno zadanie” (5.12, gracz): wolny kompletator jedzie wziąć jedną część palety w `aisle`, potem
 * wraca do swoich alej; reach truck – jedno uzupełnienie albo pełną paletę z tej alei, potem wraca
 * do swojej roboty (systems/replenishManual.ts). null odwołuje. U KP aleja liczy się do limitu KP,
 * dopóki zadania nie weźmie.
 */
export function setOneTask(world: WorldState, vehicleId: Id, aisle: string | null): { ok: true } | { ok: false; reason: string } {
  const eq = world.equipment[vehicleId];
  if (!eq) return { ok: false, reason: 'Nie ma takiego wózka.' };
  if (eq.type !== 'orderPicker' && eq.type !== 'reachTruck') return { ok: false, reason: 'Jedno zadanie w alei daje się wózkowi KP albo RT.' };
  if (aisle === null) {
    eq.oneTask = null;
    return { ok: true };
  }
  if (!AISLE_ORDER.has(aisle)) return { ok: false, reason: `Nie ma alei ${aisle}.` };
  if (!manned(world, eq)) return { ok: false, reason: `Na ${eq.id} nikt nie siedzi – posadź kogoś w zakładce „Ludzie”.` };
  if (eq.taskId) return { ok: false, reason: `${eq.id} ma zadanie – jedno zadanie daje się wolnemu wózkowi.` };
  if (eq.type === 'reachTruck') {
    if (eq.putawayAppointmentId) return { ok: false, reason: `${eq.id} rozlokowuje dostawę ${eq.putawayAppointmentId}.` };
    if (eq.replenishing && (eq.replenishAisles ?? []).includes(aisle)) return { ok: false, reason: `${eq.id} ma już aleję ${aisle}.` };
    eq.oneTask = { aisle, since: world.time };
    return { ok: true };
  }
  if (aislesOf(eq).includes(aisle)) return { ok: false, reason: `${eq.id} ma już aleję ${aisle}.` };
  if (pickersInAisle(world, aisle, eq.id) >= kpLimit(world, aisle)) return { ok: false, reason: `${aisle}: komplet KP (limit alei).` };
  eq.oneTask = { aisle, since: world.time };
  eq.pickAislesManual = true;
  return { ok: true };
}

/**
 * Ile kolejnych części palety (`task.legs`) kompletator zrobi od razu, bez odstawiania na P&D:
 * te, które są w jego alejach – po kolei, aż do pierwszej obcej. Paleta jedzie z nim dalej.
 */
export function legsToAbsorb(eq: Equipment, task: Task): number {
  const mine = aislesOf(eq);
  let n = 0;
  for (const leg of task.legs ?? []) {
    if (!mine.includes(leg.aisle)) break;
    n++;
  }
  return n;
}

/**
 * Gracz daje kompletatorowi aleje: `target` to aleja ("A-07") albo grupa ("A1" – wszystkie jej
 * aleje naraz). Kompletacja ręcznie: klik przełącza – gdy ma już wszystkie, zabiera je, inaczej
 * dokłada brakujące (aleja z kompletem przypisanych – odmowa). null zdejmuje ze wszystkich.
 * Bez kompletacji ręcznej: przypina do `target` (null – z powrotem automat).
 */
export function setPickZone(world: WorldState, vehicleId: Id, target: string | null): { ok: true } | { ok: false; reason: string } {
  const eq = world.equipment[vehicleId];
  if (!eq) return { ok: false, reason: 'Nie ma takiego wózka.' };
  if (eq.type !== 'orderPicker') return { ok: false, reason: 'Aleje kompletacji ma tylko wózek kompletacyjny.' };
  if (target === null) {
    setAisles(eq, []);
    eq.pickAislesManual = !!world.manual?.picking;
    return { ok: true };
  }
  const keys = PICK_SUBZONE_IDS.includes(target) ? groupAisles(target) : AISLE_ORDER.has(target) ? [target] : [];
  if (keys.length === 0) return { ok: false, reason: `Nie ma alei ani grupy ${target}.` };
  const mine = aislesOf(eq);
  if (world.manual?.picking && keys.every((k) => mine.includes(k))) {
    setAisles(eq, mine.filter((k) => !keys.includes(k)));
    eq.pickAislesManual = true;
    return { ok: true };
  }
  if (!manned(world, eq)) return { ok: false, reason: `Na ${eq.id} nikt nie siedzi – posadź kogoś w zakładce „Ludzie”.` };
  const add = keys.filter((k) => !mine.includes(k));
  const full = add.filter((k) => pickersInAisle(world, k, eq.id) >= kpLimit(world, k));
  if (full.length) return { ok: false, reason: `${describeAisles(full)}: komplet KP (limit alei).` };
  // Zmiana działa po bieżącej części palety (zadanie już wzięte kompletator dokończy).
  setAisles(eq, world.manual?.picking ? [...mine, ...add] : keys);
  eq.pickAislesManual = true;
  return { ok: true };
}

/**
 * Gracz ustawia limity alej (hurtem). Limitu KP nie da się zejść poniżej liczby już przypisanych –
 * takie aleje są pomijane i wymienione w `skipped`.
 */
export function setAisleLimits(world: WorldState, aisles: string[], limit: { kp?: number; rt?: number }): { ok: true; skipped: string[] } | { ok: false; reason: string } {
  const keys = aisles.filter((k) => AISLE_ORDER.has(k));
  if (keys.length === 0) return { ok: false, reason: 'Nie ma takich alej.' };
  if (limit.kp !== undefined && !(Number.isInteger(limit.kp) && limit.kp >= 0 && limit.kp <= AISLE_KP_MAX)) return { ok: false, reason: `Limit KP: od 0 do ${AISLE_KP_MAX}.` };
  if (limit.rt !== undefined && !(Number.isInteger(limit.rt) && limit.rt >= 0 && limit.rt <= AISLE_RT_MAX)) return { ok: false, reason: `Limit RT: od 0 do ${AISLE_RT_MAX}.` };
  const skipped: string[] = [];
  const all = (world.aisleLimits ??= {});
  for (const k of keys) {
    const cur = { ...all[k] };
    if (limit.kp !== undefined) {
      if (limit.kp < pickersInAisle(world, k)) {
        skipped.push(k);
        continue;
      }
      if (limit.kp === AISLE_PICKER_LIMIT) delete cur.kp;
      else cur.kp = limit.kp;
    }
    if (limit.rt !== undefined) {
      if (limit.rt === AISLE_RT_LIMIT) delete cur.rt;
      else cur.rt = limit.rt;
    }
    if (cur.kp === undefined && cur.rt === undefined) delete all[k];
    else all[k] = cur;
  }
  return { ok: true, skipped };
}

// --- Automat ---

interface AutoBlock {
  aisles: string[];
  work: number;
  /** Ilu kompletatorów automatu ma tu pracować. */
  need: number;
}

const autoPlans = new WeakMap<WorldState, { at: number; blocks: AutoBlock[] }>();

/** Dzieli `aisles` (kolejne, jednej strefy) na `count` bloków o podobnej pracy (każdy niepusty). */
export function splitBlocks(aisles: string[], work: Record<string, number>, count: number): string[][] {
  const blocks: string[][] = [];
  const total = aisles.reduce((s, k) => s + (work[k] ?? 0), 0);
  let acc = 0;
  let cur: string[] = [];
  for (let i = 0; i < aisles.length; i++) {
    cur.push(aisles[i]);
    acc += work[aisles[i]] ?? 0;
    const left = aisles.length - i - 1;
    const blocksLeft = count - blocks.length - 1;
    if (blocksLeft === 0) continue;
    const goal = total > 0 ? (total * (blocks.length + 1)) / count : ((blocks.length + 1) * aisles.length) / count;
    const reached = total > 0 ? acc >= goal - 1e-9 : i + 1 >= goal;
    if ((reached && left >= blocksLeft) || left === blocksLeft) {
      blocks.push(cur);
      cur = [];
    }
  }
  if (cur.length) blocks.push(cur);
  return blocks;
}

/**
 * Plan automatu: kompletatorzy na strefy proporcjonalnie do pracy, w strefie bloki sąsiednich alej
 * o podobnej pracy – tyle, żeby w bloku było najwyżej AISLE_PICKER_LIMIT ludzi.
 */
export function planAutoBlocks(work: Record<string, number>, count: number): AutoBlock[] {
  const zoneAisles = (z: string) => PICK_AISLES.filter((k) => parseAisle(k).zone === z);
  const zoneWork: Record<string, number> = {};
  for (const z of PICK_ZONES) zoneWork[z] = zoneAisles(z).reduce((s, k) => s + work[k], 0);
  const perZone: Record<string, number> = {};
  for (let n = 0; n < count; n++) {
    let best: string | null = null;
    let bestLoad = 0;
    for (const z of PICK_ZONES) {
      if ((perZone[z] ?? 0) >= zoneAisles(z).length * AISLE_PICKER_LIMIT) continue;
      const load = zoneWork[z] / ((perZone[z] ?? 0) + 1);
      if (load > bestLoad) {
        best = z;
        bestLoad = load;
      }
    }
    if (!best) break;
    perZone[best] = (perZone[best] ?? 0) + 1;
  }
  const out: AutoBlock[] = [];
  for (const z of PICK_ZONES) {
    const n = perZone[z] ?? 0;
    if (n === 0) continue;
    const aisles = zoneAisles(z);
    const parts = splitBlocks(aisles, work, Math.min(aisles.length, Math.ceil(n / AISLE_PICKER_LIMIT)));
    const blocks = parts.map((a) => ({ aisles: a, work: a.reduce((s, k) => s + work[k], 0), need: 1 }));
    for (let left = n - blocks.length; left > 0; left--) {
      const open = blocks.filter((b) => b.need < AISLE_PICKER_LIMIT);
      if (!open.length) break;
      open.sort((x, y) => y.work / (y.need + 1) - x.work / (x.need + 1))[0].need++;
    }
    out.push(...blocks);
  }
  return out;
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((k, i) => k === b[i]);

/**
 * Automat: kompletatorzy bez przypięcia gracza dostają bloki alej z planu (AUTO_PLAN_EVERY_S),
 * najszybsi na najcięższe. Przenosi tylko wolnych (bez zadania) – zajęty dokańcza paletę w starych
 * alejach. Kto się nie zmieści, czeka bez alej na postoju.
 */
export function balancePickZones(world: WorldState): void {
  const auto = Object.values(world.equipment)
    .filter((e) => e.type === 'orderPicker' && manned(world, e) && !e.pickAislesManual)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  if (auto.length === 0) return;
  let plan = autoPlans.get(world);
  if (!plan || world.time - plan.at >= AUTO_PLAN_EVERY_S) {
    const work = aisleWork(world);
    if (PICK_AISLES.every((k) => work[k] === 0)) return;
    plan = { at: world.time, blocks: planAutoBlocks(work, auto.length) };
    autoPlans.set(world, plan);
  }
  const blocks = plan.blocks;
  const filled = blocks.map(() => 0);
  const placed = new Set<Id>();
  // Kto już ma dokładnie ten blok, zostaje; zajęty – liczy się tam, gdzie zaczynają się jego aleje.
  for (const e of auto) {
    const mine = aislesOf(e);
    const i = blocks.findIndex((b) => sameList(b.aisles, mine));
    if (i >= 0 && filled[i] < blocks[i].need) {
      filled[i]++;
      placed.add(e.id);
    }
  }
  for (const e of auto) {
    if (placed.has(e.id) || !e.taskId) continue;
    const i = blocks.findIndex((b) => b.aisles.includes(aislesOf(e)[0]));
    if (i >= 0) filled[i]++;
    placed.add(e.id);
  }
  // Wolni bez miejsca: najszybsi do bloków z największą pracą na brakującego człowieka.
  const tempo = (e: Equipment) => {
    const w = operatorOf(world, e);
    return w ? tempoOn(w, 'KP') : 1;
  };
  const free = auto.filter((e) => !placed.has(e.id)).sort((a, b) => tempo(b) - tempo(a) || (a.id < b.id ? -1 : 1));
  for (const e of free) {
    let best = -1;
    for (let i = 0; i < blocks.length; i++) {
      if (filled[i] >= blocks[i].need) continue;
      if (best < 0 || blocks[i].work / (filled[i] + 1) > blocks[best].work / (filled[best] + 1)) best = i;
    }
    if (best < 0) {
      setAisles(e, []);
      continue;
    }
    setAisles(e, blocks[best].aisles);
    filled[best]++;
  }
}

/**
 * Rozdział `count` kompletatorów na grupy alej (prognoza): po kolei dokładamy jednego tam, gdzie na
 * jednego przypada najwięcej pracy (razem z przypiętymi – `manual`), najwyżej AISLE_PICKER_LIMIT
 * na aleję grupy.
 */
export function splitPickers(work: Record<string, number>, count: number, manual: Record<string, number>): Record<string, number> {
  const ids = PICK_SUBZONE_IDS.filter((id) => work[id] > 0);
  const room = (id: string) => Math.max(0, groupAisles(id).length * AISLE_PICKER_LIMIT - (manual[id] ?? 0));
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
