// A* po grafie alei. Koszt = czas przejazdu (długość / prędkość pasa),
// więc wózek woli dłuższy objazd aleją główną niż wleczenie się wąską aleją.

import type { Graph } from './graph';

/** Kopiec binarny na parach (priorytet, węzeł). */
class MinHeap {
  private items: [number, number][] = [];

  get size(): number {
    return this.items.length;
  }

  push(priority: number, value: number): void {
    const a = this.items;
    a.push([priority, value]);
    let i = a.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (a[parent][0] <= a[i][0]) break;
      [a[parent], a[i]] = [a[i], a[parent]];
      i = parent;
    }
  }

  pop(): number {
    const a = this.items;
    const top = a[0][1];
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Przelot przez cudzą wąską aleję liczymy drożej, niż trwa naprawdę: wózek wjeżdża do alei,
 * gdy ma w niej pracę (trasa w niej się zaczyna albo kończy), ale nie używa jej jako skrótu –
 * przelot przez aleję robi korki.
 */
export const AISLE_ROUTE_PENALTY = 2.5;

/**
 * Pasy jednotorowe (pole odkładcze, bufor WB, pas przy doku PZ; bez zatoczek P&D i końcówek alej przy P&D – te są zwykłym przejazdem alei): krawędź → pas (id toru o mniejszym
 * numerze z pary bliźniaków) i węzły leżące wewnątrz pasu (poza wylotami na inne drogi).
 */
interface SingleLanes {
  edgeLane: Map<string, number>;
  /** Węzeł wewnątrz pasu jednotorowego → pas. */
  inside: Map<number, number>;
}
const singleLanesCache = new WeakMap<Graph, SingleLanes>();

function singleLanes(graph: Graph): SingleLanes {
  let s = singleLanesCache.get(graph);
  if (s) return s;
  s = { edgeLane: new Map(), inside: new Map() };
  for (const t of graph.tracks) {
    // Zatoczki P&D mają własne zasady (grupa wjazd–praca–wyjazd, claims.ts), a miejsce palety leży
    // na węźle styku z aleją – reguła „dojazd, nie przejazd” odcinała do nich dojazd z bliższego toru.
    if (t.twin === undefined || t.bay || t.aisleEnd) continue;
    const lane = Math.min(t.id, t.twin);
    // Odcinek między dwoma węzłami innych dróg (przecięcie dwukierunkowej alei między jej pasami,
    // np. WB-05 ↔ WZ-05 przez aleję przeładunkową) to skrzyżowanie, nie wjazd w pas. Bez tego PT
    // wyjeżdżający z WB-05 nie mógł przeciąć alei i skręcić w górę do WZ-04 – objeżdżał bufor (5.12, gracz).
    const onRoad = (n: number) => graph.adjacency[n].some((e) => !e.single);
    for (let i = 1; i < t.nodes.length; i++) {
      if (onRoad(t.nodes[i - 1]) && onRoad(t.nodes[i])) continue;
      s.edgeLane.set(`${t.nodes[i - 1]}:${t.nodes[i]}`, lane);
    }
    for (const n of t.nodes) if (graph.adjacency[n].every((e) => e.single)) s.inside.set(n, lane);
  }
  singleLanesCache.set(graph, s);
  return s;
}

/**
 * Najszybsza trasa jako lista id węzłów (z początkiem i końcem) albo null, gdy nie ma dojazdu.
 * `avoid(a, b)` = krawędź a → b wyłączona (objazd zajętego odcinka).
 */
export interface PathOptions {
  /**
   * Kompletujący (4.12, zasada użytkownika): cudze aleje bez kary – plan jedzie najkrótszą drogą
   * także przez nie, a przed wlotem kierowca sprawdza, czy aleja jest pusta (systems/shortcut.ts).
   * Koszt to metry, nie sekundy: z B-15 do B-17 przez B-16, choć dołem aleją główną byłoby
   * o kilka sekund szybciej – kierowca jedzie w stronę celu.
   */
  throughAisles?: boolean;
  /** Aleja, którą wolno jechać pod prąd (KP wracający w niej do pierwszego zbioru – systems/againstAisle.ts). */
  againstAisle?: string;
}

export function findPath(graph: Graph, from: number, to: number, avoid?: (a: number, b: number) => boolean, opts?: PathOptions): number[] | null {
  if (from === to) return [from];
  // Pas jednotorowy to dojazd do miejsca w nim, nie przejazd (3.12, bufor wysyłkowy z dwoma
  // wylotami): wózek wjeżdża w pas, gdy w nim zaczyna albo kończy trasę. Inaczej dwa wózki
  // wjeżdżające z obu końców, każdy do swojego miejsca, spotykały się czołowo, gdy jeden chciał
  // jechać dalej przez pozycję drugiego.
  const lanes = singleLanes(graph);
  const ownLanes = new Set([lanes.inside.get(from), lanes.inside.get(to)].filter((l) => l !== undefined));
  const own = new Set([...graph.adjacency[from], ...graph.adjacency[to]].map((e) => e.aisleKey).filter(Boolean));
  const penalty = (key: string | undefined) => (key && !opts?.throughAisles && !own.has(key) ? AISLE_ROUTE_PENALTY : 1);
  const target = graph.nodes[to];
  const h = (id: number) => {
    const n = graph.nodes[id];
    return Math.hypot(n.x - target.x, n.y - target.y) / graph.maxSpeedMps;
  };

  const cost = new Map<number, number>([[from, 0]]);
  const cameFrom = new Map<number, number>();
  const closed = new Set<number>();
  const open = new MinHeap();
  open.push(h(from), from);

  while (open.size > 0) {
    const current = open.pop();
    if (current === to) {
      const path = [to];
      let n = to;
      while (cameFrom.has(n)) {
        n = cameFrom.get(n)!;
        path.push(n);
      }
      return path.reverse();
    }
    if (closed.has(current)) continue;
    closed.add(current);

    const base = cost.get(current)!;
    for (const edge of graph.adjacency[current]) {
      if (closed.has(edge.to)) continue;
      if (avoid?.(current, edge.to)) continue;
      if (edge.against && (!opts?.againstAisle || edge.aisleKey !== opts.againstAisle)) continue;
      if (edge.single && lanes.edgeLane.has(`${current}:${edge.to}`) && !ownLanes.has(lanes.edgeLane.get(`${current}:${edge.to}`)!)) continue;
      // Kompletujący liczy metry (kierowca jedzie w stronę celu, nie liczy prędkości pasów).
      const next = base + (opts?.throughAisles ? edge.length / graph.maxSpeedMps : (edge.length / edge.speedMps) * penalty(edge.aisleKey));
      if (next < (cost.get(edge.to) ?? Infinity)) {
        cost.set(edge.to, next);
        cameFrom.set(edge.to, current);
        open.push(next + h(edge.to), edge.to);
      }
    }
  }
  return null;
}
