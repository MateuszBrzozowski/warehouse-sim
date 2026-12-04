// Przejazd przez cudzą aleję (zygzak kompletującego) – zasady użytkownika z 4.12.2026.
//
// Kompletujący planuje najkrótszą drogę tak, jakby wszystkie aleje były wolne
// (astar.ts, `throughAisles`): z B-08 do B-10 jedzie od razu w dół, w stronę celu, i przez
// B-09 (ten sam kierunek co B-10 – wlot po tej samej stronie). Nie objeżdża strefy górą.
//
// Decyzja zapada na alei głównej tuż przed wlotem alei, przez którą plan prowadzi tylko
// przejazdem (wtedy, gdy kierowca ją widzi). Aleja jest pusta, gdy nikt w niej nie stoi, nie
// trzyma jej odcinków i nie czeka na wjazd – wtedy wjeżdża. Zajęta – liczy drogę od tego
// miejsca na nowo, bez zajętych alej. Jest już dalej w stronę celu, więc jedzie dalej w tę
// stronę i sprawdza następny wlot (B-11, B-13…); gdy wszystkie są zajęte, objeżdża strefę.
// Reszta planu (przystanki, praca) zostaje, tylko przesunięta w czasie.

import type { Equipment, MotionPhase, WorldState } from '../model/types';
import { aisleAt } from '../pathing/aisles';
import { findPath } from '../pathing/astar';
import { nodeAtPoint, type Graph } from '../pathing/graph';
import { buildDrive, shiftPhase } from '../movement/motion';
import { specFor } from '../movement/equipment';
import type { CellId, CellNet } from '../traffic/cells';
import { COMMIT_S, LOOKAHEAD_S } from '../traffic/traffic';
import { inOvertake } from './overtake';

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

/** Aleje zajęte dla wózka `self`: ktoś inny w niej stoi, trzyma jej odcinki albo czeka na wjazd. */
export function busyAisles(world: WorldState, net: CellNet, self: string): Set<string> {
  const busy = new Set<string>();
  const st = world.traffic;
  if (st) {
    const keyOf = new Map<CellId, string>();
    for (const [key, cells] of aisleCells(net)) for (const c of cells) keyOf.set(c, key);
    for (const [c, h] of Object.entries(st.holder)) {
      const key = keyOf.get(c);
      if (key && h !== self) busy.add(key);
    }
    for (const [id, r] of Object.entries(st.requests)) {
      if (id === self) continue;
      for (const c of r.cells) {
        const key = keyOf.get(c);
        if (key) busy.add(key);
      }
    }
  }
  for (const eq of Object.values(world.equipment)) {
    if (eq.id === self) continue;
    const key = aisleAt(world.layout, eq.x, eq.y)?.key;
    if (key) busy.add(key);
  }
  return busy;
}

const edgeKey = (graph: Graph, a: number, b: number) => graph.adjacency[a]?.find((e) => e.to === b)?.aisleKey;

/** Sprawdź wloty alei przejazdowych przed wózkiem. Zwraca true, gdy plan się zmienił. */
function checkMouths(world: WorldState, graph: Graph, net: CellNet, eq: Equipment): boolean {
  const phases = eq.motion?.phases;
  if (!phases) return false;
  const lo = world.time + COMMIT_S + LOOKAHEAD_S;
  const hi = lo + WINDOW_S;
  let busy: Set<string> | null = null;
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

    for (let i = 0; i + 1 < p.points.length; i++) {
      const q = p.points[i];
      if (q.t < lo || q.t > hi) continue;
      const node = nodeAtPoint(graph, q.x, q.y);
      const next = nodeAtPoint(graph, p.points[i + 1].x, p.points[i + 1].y);
      if (node === undefined || next === undefined || node === next) continue;
      // Wlot: z drogi bez alei na odcinek alei, która nie jest celem tej jazdy.
      const key = edgeKey(graph, node, next);
      if (!key || key === destAisle) continue;
      // Poprzedni punkt (pomijając obrót w miejscu): już w tej alei – to nie wlot, tylko jazda nią.
      let back = i - 1;
      while (back >= 0 && Math.hypot(p.points[back].x - q.x, p.points[back].y - q.y) < 1e-6) back--;
      const prev = back >= 0 ? nodeAtPoint(graph, p.points[back].x, p.points[back].y) : undefined;
      if (prev !== undefined && edgeKey(graph, prev, node) === key) continue;
      if (prev === undefined && aisleAt(world.layout, q.x, q.y)?.key === key) continue;

      busy ??= busyAisles(world, net, eq.id);
      if (!busy.has(key)) return false; // pusta – wjeżdża, jak w planie
      // Zajęta: droga od nowa, bez zajętych alej (poza aleją celu).
      const blocked = new Set([...busy].filter((b) => b !== destAisle));
      const path = findPath(graph, node, dest, (a, b) => blocked.has(edgeKey(graph, a, b) ?? ''), { throughAisles: true });
      if (!path) return false; // inaczej się nie da – czeka na wjazd
      const heading = back >= 0 ? Math.atan2(q.y - p.points[back].y, q.x - p.points[back].x) : p.heading;
      const nd = buildDrive(graph, path, q.t, p.loaded, p.forkTo, undefined, specFor(eq.type), heading);
      if (!nd) return false;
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

/** Krok: kompletujący przed wlotem alei przejazdowej sprawdzają, czy jest pusta; zajęta – inna droga. */
export function tryAisleShortcuts(world: WorldState, graph: Graph, net: CellNet, fleet: Equipment[]): void {
  for (const eq of fleet) {
    if (eq.type !== 'orderPicker' || !eq.motion || inOvertake(eq, world.time)) continue;
    checkMouths(world, graph, net, eq);
  }
}
