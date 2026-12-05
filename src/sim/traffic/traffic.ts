// Ruch wózków na odcinkach – jak bloki na kolei (przepisy ruchu w docs/DESIGN.md).
//
// Trasa wózka to ciąg grup odcinków (claims.ts: zwykły odcinek sam; kratki
// skrzyżowania razem z odcinkiem za nimi). Zasada: wózek wjeżdża do grupy tylko
// wtedy, gdy ma też grupę za nią – zawsze jeden wolny odcinek przed sobą; obie
// zajmuje jednym zgłoszeniem, w całości albo wcale. Co krok:
//  1. zwalnia odcinki, z których już zjechał (albo których nowa trasa nie używa),
//  2. zgłasza kolejne pary grup, do których wjedzie w ciągu LOOKAHEAD_S,
//  3. gdy nie dostał, staje przed grupą, do której nie może wjechać (postój w planie,
//     chwila ≥ teraz) i w następnym kroku zgłasza się znowu ze stażem pierwszego
//     zgłoszenia.
// Stojący (praca, postój) trzyma swoje odcinki i ten przed sobą. Reach truck pracujący
// na wysokości trzyma też odcinki alei w promieniu strefy bezpieczeństwa. Wózek
// zaparkowany na swoim stanowisku nie trzyma niczego.

import type { Equipment, MotionPhase, WorldState } from '../model/types';
import { insertWait, retimeWait, sampleMotion } from '../movement/motion';
import { aisleAt } from '../pathing/aisles';
import type { Graph } from '../pathing/graph';
import { buildCells, cellsAt, cellsNear, cellsOnPhase, type CellId, type CellNet, type CellVisit } from './cells';
import { cancelRequest, claimGroups, emptyTraffic, releaseAllExcept, requestCells, resolve, type TrafficState } from './claims';
import { yieldsAtMouth } from './throughLanes';

/**
 * Plan do tej chwili po bieżącym kroku jest już przesądzony: UI rysuje do czasu
 * symulacji plus ułamek następnego kroku, więc decyzje (postój, nowa trasa) zapadają
 * najwcześniej tyle po „teraz” – inaczej obraz by się cofał.
 */
export const COMMIT_S = 1;
/** Na ile sekund za chwilą przesądzoną wózek musi mieć zajęte odcinki (krok + zapas). */
export const LOOKAHEAD_S = 1.5;
/** Jak daleko w plan patrzymy, wyliczając odcinki. */
const HORIZON_S = 60;
/** Długość postoju przed niedostępnym odcinkiem; w kolejnym kroku sprawdzamy znowu. */
const WAIT_S = 1;
/** Strefa bezpieczeństwa wokół reach trucka pracującego na wysokości (m od środka, wzdłuż alei). */
export const SAFETY_ZONE_M = 6.5;
/** Widły wyżej niż to (cm) = reach truck pracuje na wysokości. */
export const HIGH_FORK_CM = 50;
/** Ile rund przyznawania na krok (wózek może dostać kilka grup po kolei). */
const ROUNDS = 6;

export function atHome(eq: Equipment): boolean {
  return Math.hypot(eq.x - eq.home.x, eq.y - eq.home.y) < 0.01;
}

/** Faza, w której reach truck pracuje na wysokości (strefa bezpieczeństwa). */
export function isHighWork(eq: Equipment, p: MotionPhase): boolean {
  if (eq.type !== 'reachTruck') return false;
  return p.kind === 'lift' || p.kind === 'forks' || p.kind === 'lower' || Math.max(p.forkFrom, p.forkTo) > HIGH_FORK_CM;
}

// Pamięć odcinków faz: przesunięta w czasie faza (po wstawieniu postoju) ma te same
// odcinki, więc trzymamy je względem początku fazy, pod kluczem z kształtu fazy.
const visitCache = new WeakMap<CellNet, Map<string, CellVisit[]>>();
const CACHE_LIMIT = 20000;

function phaseKey(p: MotionPhase): string {
  const r = (v: number) => Math.round(v * 1000);
  let key = `${p.kind}|${r(p.x)},${r(p.y)},${r(p.heading)}|${r(p.end - p.start)}`;
  if (p.points) for (const q of p.points) key += `;${r(q.x)},${r(q.y)},${r(q.t - p.start)}`;
  return key;
}

function phaseVisits(net: CellNet, p: MotionPhase): CellVisit[] {
  let cache = visitCache.get(net);
  if (!cache) visitCache.set(net, (cache = new Map()));
  const key = phaseKey(p);
  let rel = cache.get(key);
  if (!rel) {
    rel = cellsOnPhase(net, p).map((v) => ({ ...v, enter: v.enter - p.start, exit: v.exit - p.start }));
    if (cache.size > CACHE_LIMIT) cache.clear();
    cache.set(key, rel);
  }
  const abs = rel.map((v) => (p.against ? { ...v, enter: v.enter + p.start, exit: v.exit + p.start, against: true } : { ...v, enter: v.enter + p.start, exit: v.exit + p.start }));
  if (!p.overtakeCells) return abs;
  // Omijanie: cały manewr (lewy pas i miejsce powrotu na własnym pasie) to jedna grupa –
  // zajmowana w całości albo wcale, a miejsce powrotu trzymane do końca manewru.
  return [...abs.map((v) => ({ ...v, turn: true })), ...p.overtakeCells.map((cell) => ({ cell, enter: p.start, exit: p.end, turn: true }))];
}

export interface Group {
  cells: CellId[];
  /** Chwila wjazdu do grupy (pierwszego jej odcinka). */
  enter: number;
  /** Grupa strefy bezpieczeństwa (nie odcinek trasy). */
  zone: boolean;
  /** Kratki skrzyżowania – wspólne z ruchem poprzecznym, nie trzyma się ich na zapas. */
  crossing?: boolean;
}

/** Grupy odcinków planu od teraz w kolejności jazdy; strefa bezpieczeństwa osobno. */
export function planGroups(net: CellNet, eq: Equipment, now: number): { route: Group[]; zone: Group[] } {
  const phases = eq.motion?.phases ?? [];
  const visits: CellVisit[] = [];
  const last = new Map<CellId, CellVisit>();
  const zone = new Map<CellId, CellVisit>();
  for (let i = eq.motionIndex; i < phases.length; i++) {
    const p = phases[i];
    if (p.start > now + HORIZON_S) break;
    if (p.end < now) continue;
    for (const v of phaseVisits(net, p)) {
      if (v.exit < now) continue;
      const prev = last.get(v.cell);
      // Ten sam odcinek bez przerwy (granica faz) – jedna wizyta.
      if (prev && v.enter <= prev.exit + 1e-6) {
        prev.exit = Math.max(prev.exit, v.exit);
        if (v.stop) prev.stop = true;
      } else {
        const nv = { ...v };
        visits.push(nv);
        last.set(v.cell, nv);
      }
    }
    if (isHighWork(eq, p)) {
      for (const cell of cellsNear(net, p.x, p.y, SAFETY_ZONE_M)) {
        if (!net.cells.get(cell)?.aisleKey) continue;
        const z = zone.get(cell);
        if (z) z.exit = Math.max(z.exit, p.end);
        else zone.set(cell, { cell, enter: p.start, exit: p.end });
      }
    }
  }
  const route = claimGroups(net, visits).map((g) => ({
    cells: [...new Set(g.map((v) => v.cell))],
    enter: Math.min(...g.map((v) => v.enter)),
    zone: false,
    crossing: g.some((v) => v.turn || net.cells.get(v.cell)?.kind === 'junction'),
  }));
  const own = new Set(visits.map((v) => v.cell));
  const zoneGroups = [...zone.values()].filter((z) => !own.has(z.cell)).map((z) => ({ cells: [z.cell], enter: z.enter, zone: true }));
  return { route, zone: zoneGroups };
}

/** Postój w planie w chwili `at` (≥ chwili przesądzonej); trwający już postój wydłużamy. */
function holdAt(eq: Equipment, at: number, why: { aisleKey?: string; waitFor?: string }): void {
  const phases = eq.motion!.phases;
  let idx = phases.findIndex((p, i) => i >= eq.motionIndex && at < p.end);
  if (idx < 0) return;
  // Postój, który kończy się dokładnie w `at`, wydłużamy zamiast doklejać za nim nowy (4.12):
  // inaczej długie czekanie to tysiące jednosekundowych postojów i każdy krok przegląda je wszystkie.
  const prev = phases[idx - 1];
  if (idx - 1 >= eq.motionIndex && prev?.kind === 'wait' && Math.abs(prev.end - at) < 1e-6) idx--;
  const p = phases[idx];
  if (p.kind === 'wait' && p.start <= at) {
    const longer = retimeWait(phases, idx, Math.max(p.end, at + WAIT_S));
    longer[idx] = { ...longer[idx], aisleKey: why.aisleKey, waitFor: why.waitFor };
    eq.motion = { phases: longer };
    return;
  }
  eq.motion = { phases: insertWait(phases, at, WAIT_S, why) };
}

interface Pending {
  eq: Equipment;
  /** Kolejne zgłoszenia: odcinki do zajęcia i chwila, przed którą trzeba stanąć, gdy się nie uda. */
  asks: { cells: CellId[]; stopAt: number; zone: boolean }[];
  next: number;
}

export interface Traffic {
  net: CellNet;
  step: (world: WorldState, fleet: Equipment[]) => void;
}

/** Ruch na odcinkach – jeden krok dla całej floty (kolejność floty ustalona, np. po numerze). */
export function createTraffic(graph: Graph): Traffic {
  const net = buildCells(graph);
  const step = (world: WorldState, fleet: Equipment[]) => {
    const st: TrafficState = (world.traffic ??= emptyTraffic());

    const now = world.time;
    const commit = now + COMMIT_S;
    const mine = (id: string, c: CellId) => st.holder[c] === id;
    const pending: Pending[] = [];

    // 1. Zwolnienie odcinków za wózkami i lista zgłoszeń.
    for (const eq of fleet) {
      if (!eq.motion) {
        cancelRequest(st, eq.id);
        if (atHome(eq)) {
          releaseAllExcept(st, eq.id, []);
          continue;
        }
        // Stoi poza stanowiskiem bez planu – trzyma, co jest pod nim (i co wolne).
        const cells = cellsAt(net, eq.x, eq.y, eq.heading);
        releaseAllExcept(st, eq.id, cells);
        for (const c of cells) if (st.holder[c] === undefined) st.holder[c] = eq.id;
        continue;
      }
      const { route, zone } = planGroups(net, eq, now);
      // Grupa, w której wózek teraz jest (ostatnia, do której już wjechał).
      let cur = 0;
      while (cur + 1 < route.length && route[cur + 1].enter <= now) cur++;
      const keep: CellId[] = [];
      const asks: Pending['asks'] = [];
      // Odcinek pod wózkiem jest zawsze jego – także gdy plan już się skończył albo zaczyna obrotem.
      const here = sampleMotion(eq.motion, now);
      for (const c of cellsAt(net, here.x, here.y, here.heading)) {
        if (st.holder[c] === undefined) st.holder[c] = eq.id;
        if (mine(eq.id, c)) keep.push(c);
      }
      for (let j = 0; j < cur; j++) keep.push(...route[j].cells.filter((c) => mine(eq.id, c)));
      // Pas przy doku przyjęć (5.12, zasada użytkownika): reach truck w pasie trzyma wszystko,
      // co zajął od skrzyżowania do palety, aż z pasa wyjedzie – oddaje tylko skrzyżowanie.
      // W pasie jest więc najwyżej jeden RT, a następny czeka przed skrzyżowaniem (kto pierwszy,
      // ten pierwszy). Bez tego RT po wjeździe oddawał drogę za sobą, drugi RT ustawiał się
      // za nim na skrzyżowaniu i ten w pasie nie miał którędy wyjechać (seed 5, „na czas”, 10:38).
      if (eq.type === 'reachTruck') {
        const track = dockLaneTrack(net, cellsAt(net, here.x, here.y, here.heading));
        if (track !== undefined) for (const [c, h] of Object.entries(st.holder)) if (h === eq.id && dockLaneTrack(net, [c]) === track) keep.push(c);
      }
      // Wjazd do grupy k tylko razem z grupą k+1 – jedno zgłoszenie, w całości albo wcale
      // (jak ustawienie drogi przebiegu na kolei). Kto nie dostał, oddaje to, czego jeszcze
      // nie przejechał – żeby dwa wózki nie trzymały nawzajem tego, czego potrzebuje drugi.
      let held = true;
      for (let k = cur; k < route.length; k++) {
        if (k > cur && route[k].enter > commit + LOOKAHEAD_S) break;
        // Bufor za grupą to następna grupa – chyba że to skrzyżowanie:
        // tych nie trzyma się na zapas (zablokowałoby to ruch poprzeczny i z naprzeciwka),
        // tylko wjeżdża w nie w całości, razem z odcinkiem za nimi.
        const next = route[k + 1];
        const pair = [...route[k].cells, ...(next && !next.crossing ? next.cells : [])];
        if (held && pair.every((c) => mine(eq.id, c))) {
          keep.push(...pair);
          continue;
        }
        held = false;
        // Grupy, do których wózek wjedzie przed chwilą przesądzoną, są już jego – zostają.
        if (route[k].enter <= commit) keep.push(...route[k].cells.filter((c) => mine(eq.id, c)));
        // Zgłoszenia idą po kolei: kolejne dopiero po przyznaniu poprzedniego.
        asks.push({ cells: pair, stopAt: Math.max(commit, route[k].enter), zone: false });
      }
      // Strefa bezpieczeństwa: trzeba ją mieć przed podniesieniem wideł. Przed pracą trzyma
      // ją tylko ten, kto ma też drogę do miejsca pracy – inaczej czekający na wjazd do alei
      // blokowałby strefą wózek, który wjechał przed nim (koło czekania).
      for (const z of zone) {
        if (z.cells.every((c) => mine(eq.id, c)) && (held || z.enter <= now)) keep.push(...z.cells);
        else if (z.enter <= commit + LOOKAHEAD_S && !zoneYields(world, st, eq, z)) asks.push({ cells: z.cells, stopAt: Math.max(commit, z.enter), zone: true });
      }
      releaseAllExcept(st, eq.id, keep);
      if (asks.length === 0) cancelRequest(st, eq.id);
      else pending.push({ eq, asks, next: 0 });
    }

    // 2. Przyznawanie: najstarsze zgłoszenie pierwsze; kto dostał, zgłasza następne.
    for (let round = 0; round < ROUNDS; round++) {
      for (const p of pending) {
        if (p.next < p.asks.length) {
          const cells = p.asks[p.next].cells;
          requestCells(st, p.eq.id, cells, now, !aisleAt(world.layout, p.eq.x, p.eq.y), yieldsAtMouth(net, cells));
        }
      }
      const granted = new Set(resolve(st));
      if (granted.size === 0) break;
      for (const p of pending) if (granted.has(p.eq.id)) p.next++;
    }

    // 3. Kto nie dostał, staje przed miejscem, do którego nie może wjechać.
    for (const p of pending) {
      if (p.next >= p.asks.length) {
        cancelRequest(st, p.eq.id);
        continue;
      }
      const a = p.asks[p.next];
      const inAisle = aisleAt(world.layout, p.eq.x, p.eq.y)?.key;
      const target = a.cells.map((c) => net.cells.get(c)?.aisleKey).find((k) => k && k !== inAisle);
      const blocker = a.cells.map((c) => st.holder[c]).find((h) => h !== undefined && h !== p.eq.id);
      holdAt(p.eq, a.stopAt, { aisleKey: a.zone ? undefined : target, waitFor: blocker });
    }
  };
  return { net, step };
}

const dockLanes = new WeakMap<CellNet, Set<number>>();

/**
 * Tor ślepego pasa przy doku (jeden tor w obie strony, skrzyżowanie tylko na jednym końcu –
 * przyjęcia i wysyłki), na którego odcinku leży któraś z kratek; inaczej undefined. Zatoczki P&D,
 * końcówki alej i przelotowe pasy WB się nie liczą.
 */
export function dockLaneTrack(net: CellNet, cells: CellId[]): number | undefined {
  let set = dockLanes.get(net);
  if (!set) {
    set = new Set();
    for (const t of net.graph.tracks) {
      if (t.twin === undefined || t.twin < t.id || t.bay || t.aisleEnd) continue;
      const segs = net.segs[t.id];
      const ends = [segs[0], segs[segs.length - 1]].filter((s) => net.cells.get(s?.cell)?.kind === 'junction').length;
      if (ends === 1 && segs.every((s) => !net.cells.get(s.cell)?.aisleKey)) set.add(t.id);
    }
    dockLanes.set(net, set);
  }
  for (const c of cells) {
    const cell = net.cells.get(c);
    if (cell?.kind === 'lane' && cell.single && cell.track !== undefined && set.has(cell.track)) return cell.track;
  }
  return undefined;
}

/**
 * Strefa bezpieczeństwa nie czeka na wózek, który w niej stoi (pracuje albo sam
 * czeka) – inaczej dwa wózki czekałyby na siebie nawzajem. Nowi do strefy nie wjadą.
 * Czekamy tylko na przejeżdżającego.
 */
function zoneYields(world: WorldState, st: TrafficState, eq: Equipment, g: Group): boolean {
  return g.cells.some((c) => {
    const h = st.holder[c];
    if (h === undefined || h === eq.id) return false;
    const other = world.equipment[h];
    const phase = other?.motion?.phases[other.motionIndex];
    return !phase || phase.kind !== 'drive' || phase.start > world.time;
  });
}

/** Na kogo czeka wózek: właściciele odcinków z jego oczekującego zgłoszenia. */
export function waitsFor(st: TrafficState, vehicleId: string): string[] {
  const req = st.requests[vehicleId];
  if (!req) return [];
  const out = new Set<string>();
  for (const c of req.cells) {
    const h = st.holder[c];
    if (h !== undefined && h !== vehicleId) out.add(h);
  }
  return [...out];
}

/** Odcinki ze zgłoszenia wózka, które trzyma ktoś inny. */
export function blockedCells(st: TrafficState, vehicleId: string): CellId[] {
  const req = st.requests[vehicleId];
  if (!req) return [];
  return req.cells.filter((c) => st.holder[c] !== undefined && st.holder[c] !== vehicleId);
}

/**
 * Zakleszczenia: grupy wózków, które czekają na siebie w kółko (silnie spójne
 * składowe grafu „kto na kogo czeka” z co najmniej dwoma wózkami). Kolejność
 * stała: grupy i wózki w grupach po numerze.
 */
export function deadlocks(st: TrafficState): string[][] {
  const ids = Object.keys(st.requests).sort();
  const edges = new Map(ids.map((id) => [id, waitsFor(st, id)]));
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const out: string[][] = [];
  const visit = (v: string) => {
    idx.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    on.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!idx.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        on.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1) out.push(comp.sort());
    }
  };
  for (const id of ids) if (!idx.has(id)) visit(id);
  return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
