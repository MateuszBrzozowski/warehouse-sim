// Liczenie kompletacji: ile pracy czeka w grupach alej (dawnych podstrefach), o której skończą trasy z obecnymi
// kompletatorami (KP), ilu KP potrzeba, żeby zdążyć przed cut-off, i co się stanie po puszczeniu
// kolejnej fali. Tylko szacunek – nic tu nie steruje wózkami, gracz decyduje.
//
// Zasady:
// - Praca części palety to szacunek z przystanków i kartonów (legWorkSeconds) razy tempo
//   podstrefy. Tempo gra mierzy sama: przy każdej skończonej części palety porównuje czas
//   rzeczywisty z szacunkiem (średnia wygładzona). Na start tempo = 1.
// - Zamówienia jeszcze bez zadań (fala czeka albo trasa nie ma doku) liczymy z linii zamówienia,
//   tak jak WMS rozplanowałby palety.
// - Trasy robione są po kolei według cut-off (priorytet kompletacji). Paleta przechodzi przez
//   podstrefy po kolei, więc koniec trasy wyznacza najwolniejsza podstrefa: ta, w której na
//   jednego KP przypada najwięcej pracy (licząc pracę tras z wcześniejszym cut-off). Do tego
//   „ogon”: ostatnia paleta po wyjściu z tej podstrefy przechodzi jeszcze przez dalsze podstrefy
//   swojej strefy – co najmniej jedna średnia część palety w każdej.
// - KP rozdzielamy na grupy alej (splitPickers): proporcjonalnie do pracy, najwyżej 3 na aleję
//   grupy; przypisani przez gracza liczą się po trochu w każdej grupie, w której mają aleje.
// - Wstrzymane trasy nie wchodzą do prognozy (nikt ich nie robi).
// - „Zdąży” = kompletacja skończona przed cut-off minus czas dokumentów trasy (pickDeadline).

import { manned } from '../systems/staff';
import type { Equipment, Id, Order, Route, Task, WorldState } from '../model/types';
import { planPickPallets } from './picking';
import { paperworkSeconds } from '../systems/paperwork';
import { aislesOf, groupOfAisle, legWorkSeconds, PICK_SUBZONE_IDS, PICK_SUBZONES, splitLegs, splitPickers } from './pickZones';

/** Górna granica liczby KP w szukaniu „potrzeba N” (flota ma 26). */
const FORECAST_MAX_PICKERS = PICK_SUBZONE_IDS.length * 4;

/**
 * Do kiedy kompletacja trasy musi się skończyć, żeby TIR wyjechał przed cut-off: cut-off minus
 * dokumenty w biurze (kolejki do biura i samego załadunku nie liczymy – to szacunek kompletacji).
 */
export function pickDeadline(route: Route): number {
  return route.cutoff - paperworkSeconds(route);
}

/** Waga nowego pomiaru w wygładzonym tempie podstrefy. */
const PACE_SMOOTHING = 0.2;
/** Granice jednego pomiaru (czas rzeczywisty / szacunek) – pojedyncza awaria czy korek nie przestawia tempa. */
const PACE_MIN = 0.3;
const PACE_MAX = 4;

type Work = Record<string, number>;
const emptyWork = (): Work => Object.fromEntries(PICK_SUBZONE_IDS.map((id) => [id, 0]));

/**
 * Tempo, zanim gra cokolwiek zmierzy: próby dobowe dają 1,1–2,3 (jazdy, czekanie w ruchu, P&D),
 * więc start z 1,0 obiecywał za wcześnie.
 */
const DEFAULT_PACE = 1.3;

/** Tempo podstrefy: ile razy dłużej niż szacunek trwa część palety (1 = zgodnie z szacunkiem). */
export function paceOf(world: WorldState, subzone: string): number {
  return world.pickPace?.[subzone] ?? DEFAULT_PACE;
}

/** Dalsze podstrefy tej samej strefy (kolejność wężyka) – przez nie przechodzi paleta po danej. */
const DOWNSTREAM: Record<string, string[]> = Object.fromEntries(
  PICK_SUBZONES.map((s, i) => [s.id, PICK_SUBZONES.slice(i + 1).filter((t) => t.zone === s.zone).map((t) => t.id)]),
);

/** Część palety rusza: zapamiętujemy start i szacunek, żeby potem zmierzyć tempo. */
export function markPickStart(world: WorldState, task: Task): void {
  if (task.type !== 'pick' || !task.picks) return;
  task.startedAt = world.time;
  task.estimateS = legWorkSeconds(task.picks, false);
}

/** Część palety skończona: pomiar tempa podstrefy. */
export function recordPickPace(world: WorldState, task: Task): void {
  const group = task.aisle ? groupOfAisle(task.aisle) : null;
  if (task.type !== 'pick' || !group || task.startedAt === undefined || !task.estimateS) return;
  const ratio = Math.min(PACE_MAX, Math.max(PACE_MIN, (world.time - task.startedAt) / task.estimateS));
  const pace = (world.pickPace ??= {});
  const old = pace[group];
  pace[group] = old === undefined ? ratio : old * (1 - PACE_SMOOTHING) + ratio * PACE_SMOOTHING;
}

// Zamówienia bez zadań: plan palet liczymy raz (linie i półki zmieniają się rzadko).
const unplannedCache = new WeakMap<Order, { key: string; work: Work; legs: Work }>();

/** Szacunek pracy zamówienia, które nie ma jeszcze zadań (bez tempa), i liczba części palet. */
function unplannedWork(world: WorldState, order: Order): { work: Work; legs: Work } {
  const lines = order.lines.map((l) => ({ skuId: l.skuId, cartons: l.allocated ?? l.cartons }));
  const key = lines.map((l) => l.cartons).join(',');
  const hit = unplannedCache.get(order);
  if (hit && hit.key === key) return hit;
  const work = emptyWork();
  const legs = emptyWork();
  for (const stops of planPickPallets(world, lines)) {
    for (const leg of splitLegs(world, stops)) {
      const g = groupOfAisle(leg.aisle);
      if (!g || !(g in work)) continue;
      work[g] += legWorkSeconds(leg.picks, false);
      legs[g]++;
    }
  }
  const out = { key, work, legs };
  unplannedCache.set(order, out);
  return out;
}

interface RouteLoad {
  route: Route;
  /** Praca w podstrefach (s, z tempem). */
  work: Work;
  /** Średnia część palety w podstrefie (s, z tempem) – do ogona po wąskim gardle. */
  leg: Work;
}

/** Praca trasy w podstrefach: zadania kompletacji i zamówienia jeszcze bez zadań. */
function routeLoad(world: WorldState, route: Route, tasksByOrder: Map<Id, Task[]>): RouteLoad {
  const work = emptyWork();
  const legs = emptyWork();
  const add = (aisle: string, seconds: number) => {
    const sub = groupOfAisle(aisle);
    if (!sub || !(sub in work)) return;
    work[sub] += seconds;
    legs[sub]++;
  };
  for (const orderId of route.orderIds) {
    const order = world.orders[orderId];
    if (!order) continue;
    if (order.status === 'new' || order.status === 'released') {
      const u = unplannedWork(world, order);
      for (const id of PICK_SUBZONE_IDS) {
        work[id] += u.work[id];
        legs[id] += u.legs[id];
      }
      continue;
    }
    for (const t of tasksByOrder.get(orderId) ?? []) {
      if (t.aisle) add(t.aisle, legWorkSeconds(t.picks ?? [], t.status === 'inProgress'));
      for (const l of t.legs ?? []) add(l.aisle, legWorkSeconds(l.picks, false));
    }
  }
  const leg = emptyWork();
  for (const id of PICK_SUBZONE_IDS) {
    work[id] *= paceOf(world, id);
    leg[id] = legs[id] > 0 ? work[id] / legs[id] : 0;
  }
  return { route, work, leg };
}

/**
 * Koniec każdej trasy przy danym rozdziale KP: trasy po kolei według cut-off, praca narasta;
 * koniec = teraz + najdłuższa (praca do tej trasy / KP) po podstrefach.
 *
 * Gdy KP jest mniej niż podstref z pracą, część podstref nie dostaje nikogo – ale automat
 * przerzuca kompletujących tam, gdzie zostaje praca, więc nie stoi ona w nieskończoność: liczymy
 * wtedy całą pracę rozłożoną na wszystkich KP (plus część palety w pustej podstrefie). Dawniej
 * taka trasa wychodziła „nigdy”, a „potrzeba KP” rosło do liczby podstref (start: 14–16 przy 8).
 * null = nie ma ani jednego KP.
 */
/** strict – nikt nie przerzuci KP (przydział gracza): podstrefa z pracą bez KP = trasa nie skończy (null). */
function finishTimes(now: number, loads: RouteLoad[], split: Record<string, number>, strict = false): Map<Id, number | null> {
  const cum = emptyWork();
  const out = new Map<Id, number | null>();
  const total = PICK_SUBZONE_IDS.reduce((s, id) => s + (split[id] ?? 0), 0);
  for (const { route, work, leg } of loads) {
    let longest = 0;
    let unstaffedLeg = -1;
    let all = 0;
    for (const id of PICK_SUBZONE_IDS) {
      cum[id] += work[id];
      all += cum[id];
      if (cum[id] <= 0) continue;
      const n = split[id] ?? 0;
      if (n === 0) unstaffedLeg = Math.max(unstaffedLeg, leg[id]);
      // Ostatnia część palety w tej podstrefie, potem po jednej części w każdej dalszej, gdzie trasa ma pracę.
      else longest = Math.max(longest, cum[id] / n + DOWNSTREAM[id].reduce((s, d) => s + leg[d], 0));
    }
    if (unstaffedLeg >= 0) {
      if (total === 0 || strict) {
        out.set(route.id, null);
        continue;
      }
      longest = Math.max(longest, all / total + unstaffedLeg);
    }
    out.set(route.id, now + longest);
  }
  return out;
}

function totalWork(loads: RouteLoad[]): Work {
  const sum = emptyWork();
  for (const l of loads) for (const id of PICK_SUBZONE_IDS) sum[id] += l.work[id];
  return sum;
}

/** Rozdział n KP (razem z przypiętymi) na podstrefy z pracą – jak automat. */
function splitFor(work: Work, n: number, manual: Record<string, number>): Record<string, number> {
  const pinned = Object.values(manual).reduce((s, v) => s + v, 0);
  const auto = splitPickers(work, Math.max(0, n - pinned), manual);
  const out: Record<string, number> = {};
  for (const id of PICK_SUBZONE_IDS) out[id] = (auto[id] ?? 0) + (manual[id] ?? 0);
  return out;
}

/**
 * Ilu KP potrzeba: najmniej, z którymi zdąży przed cut-off tyle tras, ile w ogóle da się
 * uratować (z kompletem KP w każdej podstrefie). Trasy, których nie uratuje nikt (np. po cut-off
 * albo za mało czasu), liczymy osobno – nie podbijają liczby potrzebnych.
 */
function neededPickers(now: number, loads: RouteLoad[], manual: Record<string, number>): { needed: number; lost: number } {
  if (loads.length === 0) return { needed: 0, lost: 0 };
  const work = totalWork(loads);
  const max = FORECAST_MAX_PICKERS;
  const onTime = (n: number) => {
    const times = finishTimes(now, loads, splitFor(work, n, manual));
    return loads.filter((l) => {
      const t = times.get(l.route.id);
      return t !== null && t !== undefined && t <= pickDeadline(l.route);
    }).length;
  };
  const best = onTime(max);
  for (let n = 0; n < max; n++) if (onTime(n) >= best) return { needed: n, lost: loads.length - best };
  return { needed: max, lost: loads.length - best };
}

export interface PickForecast {
  /** KP sprawne (bez awarii i serwisu) i wolne (bez zadania). */
  pickers: number;
  free: number;
  /** Ilu KP potrzeba, żeby zdążyły puszczone trasy, które da się jeszcze uratować. */
  needed: number;
  /** Puszczone trasy, które nie zdążą przed cut-off nawet z kompletem KP w podstrefach. */
  lost: number;
  /** Godzina, o której skończy się kompletacja puszczonych tras (null = brak KP w podstrefie z pracą). */
  finishAt: number | null;
  /** Praca czekająca w podstrefach (s, z tempem) i KP, których rozdział zakłada prognoza. */
  /** suggested – ilu KP dać tu przy najlepszym rozstawieniu `needed` KP (podpowiedź dla gracza, etap 10d). */
  subzones: Record<string, { work: number; pickers: number; pace: number; suggested: number }>;
  /** Puszczone trasy: przewidywany koniec kompletacji. */
  routes: Record<Id, { finishAt: number | null }>;
  /** Fale, które czekają: co, jeśli puścić je teraz (razem z tym, co już puszczone). */
  waves: Record<Id, { needed: number; lost: number; finishAt: number | null }>;
}

function activePickTasks(world: WorldState): Map<Id, Task[]> {
  const map = new Map<Id, Task[]>();
  for (const t of Object.values(world.tasks)) {
    if (t.type !== 'pick' || !t.orderId || t.status === 'done' || t.status === 'cancelled') continue;
    if (!map.has(t.orderId)) map.set(t.orderId, []);
    map.get(t.orderId)!.push(t);
  }
  return map;
}

const working = (e: Equipment) => e.type === 'orderPicker' && e.status !== 'broken' && e.status !== 'service';
const byCutoff = (a: RouteLoad, b: RouteLoad) => a.route.cutoff - b.route.cutoff || (a.route.id < b.route.id ? -1 : 1);

export function pickForecast(world: WorldState): PickForecast {
  const now = world.time;
  const pickers = Object.values(world.equipment).filter((e) => working(e) && manned(world, e));
  // Kompletacja ręcznie (etap 10d): prognoza z faktycznego przydziału gracza (bez automatu);
  // „potrzeba N KP” – przy najlepszym rozstawieniu.
  const byPlayer = !!world.manual?.picking;
  const manual: Record<string, number> = {};
  // Kompletator z alejami w kilku grupach liczy się po trochu w każdej (według liczby alej).
  for (const e of pickers) {
    if (!byPlayer && !e.pickAislesManual) continue;
    const aisles = aislesOf(e);
    for (const a of aisles) {
      const g = groupOfAisle(a);
      if (g) manual[g] = (manual[g] ?? 0) + 1 / aisles.length;
    }
  }
  const tasks = activePickTasks(world);
  // Trasy „na początek” robione są przed resztą.
  const order = (a: RouteLoad, b: RouteLoad) => (b.route.pickBumpedAt ?? -1) - (a.route.pickBumpedAt ?? -1) || byCutoff(a, b);

  const released: RouteLoad[] = Object.values(world.routes)
    .filter((r) => r.status === 'released' && !r.paused)
    .map((route) => routeLoad(world, route, tasks))
    .sort(order);
  const work = totalWork(released);
  const split = byPlayer ? manual : splitFor(work, pickers.length, manual);
  const plan = byPlayer ? {} : manual;
  const times = finishTimes(now, released, split, byPlayer);

  const routes: PickForecast['routes'] = {};
  let finishAt: number | null = now;
  for (const l of released) {
    const t = times.get(l.route.id) ?? null;
    routes[l.route.id] = { finishAt: t };
    finishAt = finishAt === null || t === null ? null : Math.max(finishAt, t);
  }

  const waves: PickForecast['waves'] = {};
  for (const wave of Object.values(world.waves)) {
    if (wave.status !== 'planned') continue;
    const extra = wave.routeIds
      .map((id) => world.routes[id])
      .filter((r): r is Route => !!r && r.status === 'planned')
      .map((route) => routeLoad(world, route, tasks));
    if (extra.length === 0) continue;
    const all = [...released, ...extra].sort(order);
    const withWave = finishTimes(now, all, byPlayer ? manual : splitFor(totalWork(all), pickers.length, manual), byPlayer);
    let last: number | null = now;
    for (const l of extra) {
      const t = withWave.get(l.route.id) ?? null;
      last = last === null || t === null ? null : Math.max(last, t);
    }
    waves[wave.id] = { ...neededPickers(now, all, plan), finishAt: last };
  }

  const need = neededPickers(now, released, plan);
  // Gracz nie ma automatu, który przerzuci KP: podstrefa z pracą bez nikogo zatyka P&D przed sobą
  // i staje cała strefa. Każda podstrefa z pracą – co najmniej 1 KP (w podpowiedzi i w „potrzeba”).
  const withWork = PICK_SUBZONE_IDS.filter((id) => work[id] > 0);
  if (byPlayer) need.needed = Math.max(need.needed, withWork.length);
  const suggested = splitFor(work, need.needed, plan);
  if (byPlayer) {
    for (const id of withWork) suggested[id] = Math.max(1, suggested[id] ?? 0);
    // Dołożone jedynki zabieramy z najbardziej obsadzonych, żeby suma została równa „potrzeba N”.
    let over = PICK_SUBZONE_IDS.reduce((s, id) => s + (suggested[id] ?? 0), 0) - need.needed;
    while (over > 0) {
      const top = PICK_SUBZONE_IDS.filter((id) => (suggested[id] ?? 0) > 1).sort((x, y) => work[x] / suggested[x] - work[y] / suggested[y])[0];
      if (!top) break;
      suggested[top]--;
      over--;
    }
  }
  const subzones: PickForecast['subzones'] = {};
  for (const id of PICK_SUBZONE_IDS) subzones[id] = { work: work[id], pickers: split[id] ?? 0, pace: paceOf(world, id), suggested: suggested[id] ?? 0 };

  return {
    pickers: pickers.length,
    free: pickers.filter((e) => !e.taskId).length,
    ...need,
    finishAt: released.length ? finishAt : null,
    subzones,
    routes,
    waves,
  };
}
