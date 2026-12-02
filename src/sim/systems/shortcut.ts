// Skrót przez pustą aleję (zygzak kompletującego).
//
// Plan trasy omija cudze wąskie aleje (kara w A*), bo przelot przez aleję, w której ktoś
// pracuje, robi korek. Ale kompletujący, który wyjeżdża z alei 15 i ma coś w 17, nie
// objeżdża całej strefy, jeśli aleja 16 jest pusta – po prostu nią przejeżdża.
//
// Zasada: decyzja zapada na alei głównej, tuż przed wlotem alei (wtedy, gdy kierowca ją
// widzi). Aleja jest pusta, gdy nikt w niej nie stoi, nie trzyma jej odcinków i nie czeka
// na wjazd. Jeśli przez nią jest wyraźnie bliżej niż według planu – jedzie nią całą do
// wylotu i dalej do celu. Liczymy metry, nie sekundy: w alei jedzie się wolniej, więc
// czasowo wychodzi mniej więcej na to samo, ale kierowca nie objeżdża całej strefy.
// Reszta planu (przystanki, praca) zostaje, tylko przesunięta w czasie.

import type { Equipment, MotionPhase, WorldState } from '../model/types';
import { aisleAt } from '../pathing/aisles';
import { findPath } from '../pathing/astar';
import { aisleExitPath, nodeAtPoint, type Graph } from '../pathing/graph';
import { buildDrive, shiftPhase } from '../movement/motion';
import { specFor } from '../movement/equipment';
import type { CellId, CellNet } from '../traffic/cells';
import { COMMIT_S, LOOKAHEAD_S } from '../traffic/traffic';
import { inOvertake } from './overtake';

/** Wlot alei widać z alei głównej z tej odległości (m, po torze). */
const MOUTH_REACH_M = 5;
/** Skrót musi być krótszy co najmniej o tyle metrów – inaczej jedziemy jak w planie. */
const MIN_GAIN_M = 10;
/** Okno decyzji: wloty, do których wózek dojedzie w ciągu tylu sekund od chwili, której plan już nie zmienimy. */
const WINDOW_S = 2;

const aisleCellsCache = new WeakMap<CellNet, Map<string, CellId[]>>();

function aisleCells(net: CellNet): Map<string, CellId[]> {
  let map = aisleCellsCache.get(net);
  if (!map) {
    map = new Map();
    for (const c of net.cells.values()) {
      if (!c.aisleKey) continue;
      const list = map.get(c.aisleKey) ?? [];
      list.push(c.id);
      map.set(c.aisleKey, list);
    }
    aisleCellsCache.set(net, map);
  }
  return map;
}

/** Aleja pusta dla wózka `self`: nikt inny w niej nie stoi, nie trzyma jej odcinków ani nie czeka na wjazd. */
function aisleEmpty(world: WorldState, net: CellNet, key: string, self: string): boolean {
  const cells = aisleCells(net).get(key) ?? [];
  const st = world.traffic;
  if (st) {
    for (const c of cells) {
      const h = st.holder[c];
      if (h !== undefined && h !== self) return false;
    }
    const set = new Set(cells);
    for (const [id, r] of Object.entries(st.requests)) {
      if (id !== self && r.cells.some((c) => set.has(c))) return false;
    }
  }
  for (const eq of Object.values(world.equipment)) {
    if (eq.id !== self && aisleAt(world.layout, eq.x, eq.y)?.key === key) return false;
  }
  return true;
}

/**
 * Wloty alei tuż przed węzłem (w zasięgu MOUTH_REACH_M po torach): aleja → droga od węzła
 * do pierwszego węzła w jej środku.
 */
function mouthsNear(graph: Graph, from: number): Map<string, number[]> {
  const found = new Map<string, number[]>();
  const dist = new Map<number, number>([[from, 0]]);
  const prev = new Map<number, number>();
  const open = [from];
  const pathTo = (n: number) => {
    const out = [n];
    while (out[0] !== from) out.unshift(prev.get(out[0])!);
    return out;
  };
  while (open.length) {
    const n = open.shift()!;
    const d = dist.get(n)!;
    for (const e of graph.adjacency[n]) {
      if (e.aisleKey) {
        if (!found.has(e.aisleKey)) found.set(e.aisleKey, [...pathTo(n), e.to]);
        continue;
      }
      const nd = d + e.length;
      if (nd > MOUTH_REACH_M || nd >= (dist.get(e.to) ?? Infinity)) continue;
      dist.set(e.to, nd);
      prev.set(e.to, n);
      open.push(e.to);
    }
  }
  return found;
}

function pathLength(graph: Graph, path: number[]): number {
  let s = 0;
  for (let i = 1; i < path.length; i++) s += Math.hypot(graph.nodes[path[i]].x - graph.nodes[path[i - 1]].x, graph.nodes[path[i]].y - graph.nodes[path[i - 1]].y);
  return s;
}

/** Trasa przez aleję: wjazd, cała aleja do wylotu, dalej najszybciej do celu. */
function throughAisle(graph: Graph, entry: number[], dest: number): number[] | null {
  const inside = entry[entry.length - 1];
  const exit = aisleExitPath(graph, inside);
  if (!exit) return null;
  const onward = findPath(graph, exit[exit.length - 1], dest);
  if (!onward) return null;
  return [...entry, ...exit.slice(1), ...onward.slice(1)];
}

/** Spróbuj skrótu dla jednego wózka. Zwraca true, gdy plan się zmienił. */
function tryShortcut(world: WorldState, graph: Graph, net: CellNet, eq: Equipment): boolean {
  const phases = eq.motion?.phases;
  if (!phases) return false;
  const lo = world.time + COMMIT_S + LOOKAHEAD_S;
  const hi = lo + WINDOW_S;
  for (let k = eq.motionIndex; k < phases.length; k++) {
    const p = phases[k];
    if (p.start > hi) break;
    if (p.kind !== 'drive' || !p.points || p.end < lo) continue;
    // Koniec tej jazdy: ostatnia faza jazdy w ciągu jazd i postojów (postój dzieli jazdę na części).
    let e = k;
    for (let j = k + 1; j < phases.length && (phases[j].kind === 'drive' || phases[j].kind === 'wait'); j++) if (phases[j].kind === 'drive') e = j;
    const last = phases[e].points?.[phases[e].points!.length - 1];
    const dest = last ? nodeAtPoint(graph, last.x, last.y) : undefined;
    if (dest === undefined) continue;
    const destAisle = aisleAt(world.layout, last!.x, last!.y)?.key;

    for (let i = 0; i < p.points.length; i++) {
      const q = p.points[i];
      if (q.t < lo || q.t > hi) continue;
      // Ten sam punkt jeszcze raz (obrót na zakręcie) – liczy się pierwszy dojazd.
      if (i > 0 && Math.hypot(q.x - p.points[i - 1].x, q.y - p.points[i - 1].y) < 1e-6) continue;
      const node = nodeAtPoint(graph, q.x, q.y);
      if (node === undefined || node === dest) continue;
      // Tylko na alei głównej: dojazd do q nie może być odcinkiem wąskiej alei.
      const from = i > 0 ? nodeAtPoint(graph, p.points[i - 1].x, p.points[i - 1].y) : undefined;
      const inAisle = from !== undefined ? !!graph.adjacency[from].find((x) => x.to === node)?.aisleKey : !!aisleAt(world.layout, q.x, q.y);
      if (inAisle) continue;

      // Droga według planu od q do celu.
      let planned = 0;
      let at = q;
      for (let j = k; j <= e; j++) {
        for (const r of phases[j].points ?? []) {
          if (r.t <= q.t && j === k) continue;
          planned += Math.hypot(r.x - at.x, r.y - at.y);
          at = r;
        }
      }

      let best: number[] | null = null;
      let bestLen = planned - MIN_GAIN_M;
      for (const [key, entry] of mouthsNear(graph, node)) {
        if (key === destAisle || !aisleEmpty(world, net, key, eq.id)) continue;
        const path = throughAisle(graph, entry, dest);
        if (!path) continue;
        const len = pathLength(graph, path);
        if (len < bestLen) {
          best = path;
          bestLen = len;
        }
      }
      if (!best) continue;

      let prev = i - 1;
      while (prev >= 0 && Math.hypot(p.points[prev].x - q.x, p.points[prev].y - q.y) < 1e-6) prev--;
      const heading = prev >= 0 ? Math.atan2(q.y - p.points[prev].y, q.x - p.points[prev].x) : p.heading;
      const nd = buildDrive(graph, best, q.t, p.loaded, p.forkTo, undefined, specFor(eq.type), heading);
      if (!nd) continue;
      nd.event = phases[e].event;
      nd.locationId = phases[e].locationId;
      const head: MotionPhase[] = phases.slice(0, k);
      if (i > 0) head.push({ ...p, end: q.t, points: p.points.slice(0, i + 1), event: undefined, locationId: undefined });
      const shift = nd.end - phases[e].end;
      eq.motion = { phases: [...head, nd, ...phases.slice(e + 1).map((x) => shiftPhase(x, shift))] };
      return true;
    }
  }
  return false;
}

/** Krok: kompletujący przed wlotem pustej alei sprawdzają, czy nie skrócić nią drogi. */
export function tryAisleShortcuts(world: WorldState, graph: Graph, net: CellNet, fleet: Equipment[]): void {
  for (const eq of fleet) {
    if (eq.type !== 'orderPicker' || !eq.motion || inOvertake(eq, world.time)) continue;
    tryShortcut(world, graph, net, eq);
  }
}
