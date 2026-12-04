// Sieć odcinków – jak bloki na kolei (przepisy ruchu w docs/DESIGN.md).
//
// Odcinki leżą na torach grafu pasów (pathing/graph.ts): każdy tor to jednokierunkowy
// pas, więc każdy odcinek ma jeden kierunek jazdy. Rodzaje odcinków:
//  - kratka skrzyżowania: wokół każdego punktu, w którym przecinają się tory
//    (± JUNCTION_HALF_M wzdłuż każdego z nich), wspólna dla obu torów. Skręt w prawo
//    przechodzi przez jedną kratkę, jazda prosto przez dwie, skręt w lewo przez trzy;
//  - odcinek toru: reszta toru między kratkami, podzielona na równe kawałki ≤ CELL_MAX_M,
//    stykające się koniec do końca;
//  - koniec ślepej drogi: przejście z toru „tam” na tor „z powrotem” (zawracanie).
// Jeden tor jeżdżony w obie strony (pas przy doku przyjęć) to w grafie dwa tory-bliźniaki
// po tych samych węzłach – mają wspólne odcinki, więc dwa wózki nie staną naprzeciw siebie
// na tym samym kawałku posadzki.
// Wózek jest tam, gdzie jest jego środek – bez obrysów.

import type { MotionPhase } from '../model/types';
import { LANE_OFFSET_M, type Graph, type Track } from '../pathing/graph';

export const CELL_MAX_M = 3;
/** Pół boku kratki skrzyżowania (m) – kratki sąsiednich przecięć stykają się. */
export const JUNCTION_HALF_M = LANE_OFFSET_M;
/** Jak daleko od toru punkt jeszcze na nim leży. */
const ON_TRACK_TOLERANCE_M = 0.05;
/**
 * Skrzyżowanie zajmuje się tyle metrów wcześniej, niż środek wózka do niego dojedzie –
 * czekający staje dalej od kratki, a przejeżdżający przez nią go nie zahacza
 * (kratka ma 1,6 m, wózek 2,6–3 m).
 */
export const JUNCTION_APPROACH_M = 1.0;
/** Czekający przed skrzyżowaniem stoi co najmniej tyle w głąb odcinka przed nim (m). */
const MIN_INTO_LANE_M = 0.3;
/** Co ile metrów próbkujemy jazdę przy wyznaczaniu odcinków. */
const SAMPLE_STEP_M = 0.25;
const GRID_M = 4;

export type CellId = string;

export interface Cell {
  id: CellId;
  kind: 'junction' | 'lane' | 'end';
  /** Kratka skrzyżowania i koniec ślepej drogi: węzeł grafu. */
  node?: number;
  /** Kratka skrzyżowania: wszystkie punkty przecięcia, które obejmuje (sklejone, gdy leżą bliżej niż kratka). */
  nodes?: number[];
  /** Odcinek toru: tor i zakres [from, to] w metrach od początku toru. */
  track?: number;
  from?: number;
  to?: number;
  aisleKey?: string;
  /** Odcinek jednego toru w obie strony: zajmowany razem z dalszymi aż do miejsca pracy. */
  single?: boolean;
  /** Odcinek zatoczki P&D: wjazd, praca i wyjazd razem ze skrzyżowaniem przed nią to jedna grupa. */
  bay?: boolean;
}

interface Seg {
  from: number;
  to: number;
  cell: CellId;
}

export interface CellNet {
  graph: Graph;
  cells: Map<CellId, Cell>;
  junctionOfNode: Map<number, CellId>;
  /** Tor → jego odcinki i kratki w kolejności jazdy. */
  segs: Seg[][];
  /** Siatka przyspieszająca szukanie: klucz kratki → tory. */
  grid: Map<string, number[]>;
}

export const junctionId = (node: number): CellId => `x${node}`;
export const laneCellId = (track: number, index: number): CellId => `t${track}_${index}`;
export const endCellId = (node: number): CellId => `e${node}`;

export function buildCells(graph: Graph): CellNet {
  const cells = new Map<CellId, Cell>();
  const junctionOfNode = new Map<number, CellId>();
  // Węzły leżące na co najmniej dwóch torach = punkty przecięcia.
  const onTracks = new Map<number, number>();
  // Bliźniak toru jednotorowego to ta sama droga – nie tworzy przecięć. Przecięcie to węzeł
  // na torze poziomym i pionowym naraz: styk współliniowych torów (końcówka alei przy P&D
  // przechodząca w aleję między regałami) to ciąg dalszy drogi, nie skrzyżowanie.
  const horizOn = new Set<number>();
  const vertOn = new Set<number>();
  for (const t of graph.tracks) {
    if ((t.twin !== undefined && t.twin < t.id) || t.againstOf !== undefined) continue;
    for (const n of t.nodes) (t.dx !== 0 ? horizOn : vertOn).add(n);
  }
  for (const n of horizOn) if (vertOn.has(n)) onTracks.set(n, 2);
  // Punkty przecięcia bliżej siebie niż szerokość kratki (np. wylot alei 0,6 m od pasa pola
  // wysyłki) mają wspólną kratkę – inaczej dwa wózki stałyby w dwóch „różnych” kratkach
  // jeden na drugim. Sklejanie łańcuchowe (union-find), id kratki od najmniejszego węzła.
  const points = [...onTracks].filter(([, count]) => count >= 2).map(([n]) => n);
  const parent = new Map<number, number>(points.map((n) => [n, n]));
  const root = (n: number): number => {
    let r = n;
    while (parent.get(r)! !== r) r = parent.get(r)!;
    parent.set(n, r);
    return r;
  };
  const near = 2 * JUNCTION_HALF_M - 1e-6;
  for (let i = 0; i < points.length; i++) {
    const a = graph.nodes[points[i]];
    for (let j = i + 1; j < points.length; j++) {
      const b = graph.nodes[points[j]];
      if (Math.abs(a.x - b.x) < near && Math.abs(a.y - b.y) < near) {
        const ra = root(points[i]);
        const rb = root(points[j]);
        if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
      }
    }
  }
  const members = new Map<number, number[]>();
  for (const n of points) {
    const r = root(n);
    if (!members.has(r)) members.set(r, []);
    members.get(r)!.push(n);
  }
  for (const [r, list] of members) {
    const id = junctionId(r);
    cells.set(id, { id, kind: 'junction', node: r, nodes: list.sort((a, b) => a - b) });
    for (const n of list) junctionOfNode.set(n, id);
  }
  for (const axis of graph.deadEnds.keys()) {
    const id = endCellId(axis);
    cells.set(id, { id, kind: 'end', node: axis });
  }

  const edgeKeyAt = (t: Track, s: number): string | undefined => {
    for (let i = 1; i < t.nodes.length; i++) {
      if (s <= t.dist[i] + 1e-9) return graph.adjacency[t.nodes[i - 1]].find((e) => e.to === t.nodes[i])?.aisleKey;
    }
    return undefined;
  };

  const segs: Seg[][] = [];
  for (const t of graph.tracks) {
    // Bliźniak: te same odcinki w odwrotnej kolejności, zakresy liczone od jego początku.
    // Tor pod prąd alei (KP wracający we własnej alei) – tak samo: odcinki toru alei.
    const mirror = t.twin !== undefined && t.twin < t.id ? t.twin : t.againstOf;
    if (mirror !== undefined) {
      segs.push(segs[mirror].map((q) => ({ from: t.length - q.to, to: t.length - q.from, cell: q.cell })).reverse());
      continue;
    }
    const out: Seg[] = [];
    const juncs = t.nodes
      .map((n, i) => ({ n, s: t.dist[i] }))
      .filter((q) => junctionOfNode.has(q.n))
      .map((q) => ({ from: Math.max(0, q.s - JUNCTION_HALF_M), to: Math.min(t.length, q.s + JUNCTION_HALF_M), cell: junctionOfNode.get(q.n)! }));
    let k = 0;
    const lane = (from: number, to: number) => {
      if (to - from < 1e-6) return;
      const n = Math.max(1, Math.ceil((to - from) / CELL_MAX_M - 1e-9));
      const step = (to - from) / n;
      for (let i = 0; i < n; i++) {
        const id = laneCellId(t.id, k++);
        const a = from + i * step;
        const b = from + (i + 1) * step;
        const cell: Cell = { id, kind: 'lane', track: t.id, from: a, to: b, aisleKey: edgeKeyAt(t, (a + b) / 2) };
        if (t.twin !== undefined) cell.single = true;
        if (t.bay) cell.bay = true;
        cells.set(id, cell);
        out.push({ from: a, to: b, cell: id });
      }
    };
    let at = 0;
    for (const j of juncs) {
      const last = out[out.length - 1];
      // Sklejona kratka (albo nachodzące kratki tego samego skrzyżowania): jeden ciągły odcinek.
      if (last && last.cell === j.cell && j.from <= last.to + 1e-9) {
        last.to = Math.max(last.to, j.to);
        at = Math.max(at, j.to);
        continue;
      }
      lane(at, Math.max(at, j.from));
      out.push({ from: Math.max(at, j.from), to: j.to, cell: j.cell });
      at = Math.max(at, j.to);
    }
    lane(at, t.length);
    segs.push(out);
  }

  const grid = new Map<string, number[]>();
  for (const t of graph.tracks) {
    if (t.nodes.length < 2) continue;
    const a = graph.nodes[t.nodes[0]];
    const b = graph.nodes[t.nodes[t.nodes.length - 1]];
    const pad = 0.5;
    for (let gx = Math.floor((Math.min(a.x, b.x) - pad) / GRID_M); gx <= Math.floor((Math.max(a.x, b.x) + pad) / GRID_M); gx++) {
      for (let gy = Math.floor((Math.min(a.y, b.y) - pad) / GRID_M); gy <= Math.floor((Math.max(a.y, b.y) + pad) / GRID_M); gy++) {
        const key = `${gx}:${gy}`;
        let list = grid.get(key);
        if (!list) grid.set(key, (list = []));
        list.push(t.id);
      }
    }
  }
  return { graph, cells, junctionOfNode, segs, grid };
}

export interface Hit {
  track: Track;
  s: number;
}

/** Tor, na którym leży punkt; przy kilku (punkt przecięcia) – ten w kierunku (dx, dy). */
export function locate(net: CellNet, x: number, y: number, dx = 0, dy = 0): Hit | null {
  const list = net.grid.get(`${Math.floor(x / GRID_M)}:${Math.floor(y / GRID_M)}`);
  if (!list) return null;
  let best: Hit | null = null;
  let bestAlign = -1;
  for (const id of list) {
    const t = net.graph.tracks[id];
    const p0 = net.graph.nodes[t.nodes[0]];
    const s = (x - p0.x) * t.dx + (y - p0.y) * t.dy;
    const perp = Math.abs((x - p0.x) * t.dy - (y - p0.y) * t.dx);
    if (perp > ON_TRACK_TOLERANCE_M || s < -ON_TRACK_TOLERANCE_M || s > t.length + ON_TRACK_TOLERANCE_M) continue;
    // Aleja z torem pod prąd: oba tory mają te same odcinki, wybieramy ten w kierunku jazdy.
    const dot = t.dx * dx + t.dy * dy;
    const align = Math.abs(dot) - ((t.againstOf !== undefined || t.againstTrack !== undefined) && dot < 0 ? 0.5 : 0);
    if (align > bestAlign + 1e-9) {
      best = { track: t, s: Math.max(0, Math.min(t.length, s)) };
      bestAlign = align;
    }
  }
  return best;
}

/** Koniec ślepej drogi, na którego przejściu (tor „tam” → oś → tor „z powrotem”) leży punkt. */
function deadEndAt(net: CellNet, x: number, y: number): CellId | null {
  const g = net.graph;
  for (const [axis, { from, to }] of g.deadEnds) {
    const A = g.nodes[axis];
    if (Math.abs(A.x - x) > 1.5 || Math.abs(A.y - y) > 1.5) continue;
    for (const end of [from, to]) {
      const B = g.nodes[end];
      const L = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      const s = ((x - A.x) * (B.x - A.x) + (y - A.y) * (B.y - A.y)) / L;
      const perp = Math.abs((x - A.x) * (B.y - A.y) - (y - A.y) * (B.x - A.x)) / L;
      if (perp <= ON_TRACK_TOLERANCE_M && s >= -ON_TRACK_TOLERANCE_M && s < L - ON_TRACK_TOLERANCE_M) return endCellId(axis);
    }
  }
  return null;
}

function cellOnTrack(net: CellNet, t: Track, s: number): CellId | null {
  const list = net.segs[t.id];
  for (const seg of list) if (s < seg.to - 1e-9) return seg.cell;
  return list.length ? list[list.length - 1].cell : null;
}

/** Odcinek w punkcie (kierunek rozstrzyga tylko na przecięciu torów, gdzie i tak jest kratka). */
function cellPoint(net: CellNet, x: number, y: number, dx: number, dy: number): CellId | null {
  const end = deadEndAt(net, x, y);
  if (end) return end;
  const hit = locate(net, x, y, dx, dy);
  return hit ? cellOnTrack(net, hit.track, hit.s) : null;
}

/**
 * Skrzyżowanie, do którego strefy dojazdu należy punkt: ostatnie JUNCTION_APPROACH_M
 * odcinka toru tuż przed kratką (ale nie bliżej początku odcinka niż MIN_INTO_LANE_M).
 */
function approachPoint(net: CellNet, x: number, y: number, dx: number, dy: number): CellId | null {
  const hit = locate(net, x, y, dx, dy);
  if (!hit) return null;
  const list = net.segs[hit.track.id];
  for (let i = 0; i < list.length - 1; i++) {
    const seg = list[i];
    if (hit.s < seg.from - 1e-9 || hit.s >= seg.to - 1e-9) continue;
    const next = list[i + 1];
    if (net.cells.get(seg.cell)?.kind !== 'lane' || net.cells.get(next.cell)?.kind !== 'junction') return null;
    const from = Math.max(seg.from + MIN_INTO_LANE_M, seg.to - JUNCTION_APPROACH_M);
    return hit.s >= from ? next.cell : null;
  }
  return null;
}

/** Odcinek pod wózkiem stojącym w (x, y) (lista: pusta poza drogami). */
export function cellsAt(net: CellNet, x: number, y: number, heading: number): CellId[] {
  const c = cellPoint(net, x, y, Math.cos(heading), Math.sin(heading));
  return c ? [c] : [];
}

export interface CellVisit {
  cell: CellId;
  /** Chwila wjazdu do odcinka i wyjazdu z niego. */
  enter: number;
  exit: number;
  /** Zajmowany razem z następnym odcinkiem (tu się nie staje). */
  turn?: boolean;
  /** Wózek tu pracuje (faza w miejscu inna niż czekanie) – koniec przejazdu po jednym torze. */
  stop?: boolean;
  /** Jazda pod prąd alei: zajmowana w całości aż do miejsca pracy (jak jeden tor w obie strony). */
  against?: boolean;
}

const unit = (a: { x: number; y: number }, b: { x: number; y: number }): [number, number] => {
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return [(b.x - a.x) / L, (b.y - a.y) / L];
};

/**
 * Kolejne odcinki, przez które prowadzi faza ruchu (pod środkiem wózka), z czasami
 * wjazdu i wyjazdu. Faza bez jazdy (praca, postój) daje odcinek miejsca postoju na cały
 * czas fazy. Wjazd liczony od poprzedniej próbki – czekający staje przed granicą odcinka.
 */
export function cellsOnPhase(net: CellNet, phase: MotionPhase): CellVisit[] {
  const pts = phase.points;
  if (phase.kind !== 'drive' || !pts || pts.length < 2) {
    const stop = phase.kind !== 'drive' && phase.kind !== 'wait';
    return cellsAt(net, phase.x, phase.y, phase.heading).map((cell) => (stop ? { cell, enter: phase.start, exit: phase.end, stop } : { cell, enter: phase.start, exit: phase.end }));
  }
  const out: CellVisit[] = [];
  let prevT: number | null = null;
  // Strefa dojazdu przed skrzyżowaniem (stałe miejsce na torze): pierwsza chwila w niej
  // to wjazd do skrzyżowania – czekający staje przed strefą.
  const approached = new Map<CellId, number>();
  const visit = (cell: CellId | null, t: number, approach: CellId | null = null) => {
    const before = prevT ?? t;
    prevT = t;
    if (approach && !approached.has(approach)) approached.set(approach, before);
    if (!cell) return;
    const last = out[out.length - 1];
    if (last && last.cell === cell) last.exit = t;
    else out.push({ cell, enter: Math.min(before, approached.get(cell) ?? Infinity), exit: t });
  };
  // Start (także obrót w miejscu przed ruszeniem): odcinek w punkcie startu w kierunku jazdy.
  const firstMove = pts.findIndex((q, i) => i > 0 && Math.hypot(q.x - pts[0].x, q.y - pts[0].y) > 1e-6);
  if (firstMove > 0) {
    const [sx, sy] = unit(pts[0], pts[firstMove]);
    visit(cellPoint(net, pts[0].x, pts[0].y, sx, sy), pts[0].t, approachPoint(net, pts[0].x, pts[0].y, sx, sy));
  }
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 1e-9) {
      // Obrót w miejscu: ten sam odcinek przez cały obrót.
      visit(out[out.length - 1]?.cell ?? null, b.t);
      continue;
    }
    const dx = (b.x - a.x) / L;
    const dy = (b.y - a.y) / L;
    const n = Math.max(1, Math.ceil(L / SAMPLE_STEP_M));
    for (let k = 1; k <= n; k++) {
      const f = k / n;
      const x = a.x + dx * L * f;
      const y = a.y + dy * L * f;
      visit(cellPoint(net, x, y, dx, dy), a.t + (b.t - a.t) * f, approachPoint(net, x, y, dx, dy));
    }
  }
  return out;
}

/** Odcinki toru w zasięgu r metrów od punktu, na tym samym torze (strefa bezpieczeństwa reach trucka). */
export function cellsNear(net: CellNet, x: number, y: number, r: number): CellId[] {
  const hit = locate(net, x, y);
  if (!hit) return [];
  return net.segs[hit.track.id].filter((seg) => seg.to >= hit.s - r && seg.from <= hit.s + r).map((seg) => seg.cell);
}

/** Krawędzie grafu (a → b), którymi jedzie się przez odcinek – do objazdu zajętego odcinka. */
export function edgesOfCell(net: CellNet, id: CellId): [number, number][] {
  const cell = net.cells.get(id);
  if (!cell) return [];
  const g = net.graph;
  if (cell.kind === 'junction' || cell.kind === 'end') {
    const out: [number, number][] = [];
    g.adjacency.forEach((edges, a) => {
      for (const e of edges) if (e.to === cell.node || cell.nodes?.includes(e.to)) out.push([a, e.to]);
    });
    return out;
  }
  const t = g.tracks[cell.track!];
  const out: [number, number][] = [];
  for (let i = 1; i < t.nodes.length; i++) {
    if (t.dist[i] < cell.from! - 1e-9 || t.dist[i - 1] > cell.to! + 1e-9) continue;
    out.push([t.nodes[i - 1], t.nodes[i]]);
  }
  // Jeden tor: te same krawędzie w drugą stronę.
  if (t.twin !== undefined) for (const [a, b] of [...out]) out.push([b, a]);
  return out;
}
