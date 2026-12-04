// Graf pasów (jak tory na kolei).
//
// Każda droga to „linia” (oś). Linia dwukierunkowa ma dwa tory jednokierunkowe – prawy
// pas w każdą stronę, LANE_OFFSET_M od osi; aleja robocza (jednokierunkowa) ma jeden
// tor na osi. Wózek jedzie po swoim torze – naprawdę, nie tylko na rysunku.
//
// Styki dróg: linia, której koniec leży na osi innej drogi, wchodzi w nią aż do dalszego
// toru (przedłużenie o LANE_OFFSET_M). Tory się wtedy przecinają, a punkt przecięcia to
// węzeł wspólny dla obu torów – tylko tam można przejść z toru na tor. Dzięki temu
// skręt w prawo przecina jeden tor, jazda prosto dwa, skręt w lewo trzy – z samej
// geometrii, bez osobnych reguł. Ślepy koniec linii dwukierunkowej (stanowisko wózka,
// naczepa, postój) ma węzeł na osi i krótkie przejścia z toru „tam” na tor „z powrotem”
// – jedyne miejsce zawracania.
//
// Punkty pracy (postój przed gniazdem, miejsce w buforze, stanowisko) są węzłami: na
// alei roboczej na osi, na drodze dwukierunkowej – na torze po stronie lokacji.

import type { DriveLane, Layout, RackBay } from '../model/types';

/** Prędkości jazdy w m/s: w wąskiej alei roboczej wolniej niż na alei głównej. */
export const LANE_SPEED_MPS: Record<DriveLane['kind'], number> = {
  aisle: 1.8,
  main: 3.0,
};

/** Odległość toru (prawego pasa) od osi drogi dwukierunkowej (m). */
export const LANE_OFFSET_M = 0.8;

export interface GraphNode {
  id: number;
  x: number;
  y: number;
}

export interface GraphEdge {
  to: number;
  length: number;
  speedMps: number;
  aisleKey?: string;
  /** Krawędź jednego toru jeżdżonego w obie strony (DriveLane.singleTrack). */
  single?: boolean;
  /**
   * Jazda pod prąd alei jednokierunkowej (4.12, zasada użytkownika): tylko KP wracający we własnej
   * alei do pierwszego zbioru, gdy aleja jest pusta (`PathOptions.againstAisle`). Inne trasy jej nie widzą.
   */
  against?: boolean;
}

/** Tor: jednokierunkowy pas – kolejne węzły w kierunku jazdy. */
export interface Track {
  id: number;
  nodes: number[];
  /** Odległość każdego węzła od początku toru. */
  dist: number[];
  length: number;
  /** Kierunek jazdy (wersor). */
  dx: number;
  dy: number;
  /** Jeden tor w obie strony: ten sam tor w przeciwnym kierunku (te same węzły, te same odcinki). */
  twin?: number;
  /** Zatoczka stanowiska P&D (krótki ślepy wjazd): pracujący w niej trzyma skrzyżowanie przed nią, aż wyjedzie. */
  bay?: boolean;
  /** Końcówka alei przy P&D (jeden tor w obie strony): zwykły przejazd alei, nie pas „dojazd, nie przejazd”. */
  aisleEnd?: boolean;
  /** Tor pod prąd alei: id toru alei w kierunku ruchu (te same węzły i odcinki, odwrotnie). */
  againstOf?: number;
  /** Tor alei w kierunku ruchu: id jego toru pod prąd. */
  againstTrack?: number;
}

export interface Graph {
  nodes: GraphNode[];
  adjacency: GraphEdge[][];
  maxSpeedMps: number;
  /** Klucz współrzędnych → id węzła. */
  byKey: Map<string, number>;
  /** Punkt pracy podany przy budowie (np. postój na osi rzędu bufora) → węzeł na torze. */
  stops: Map<string, number>;
  tracks: Track[];
  /** Ślepe końce dróg dwukierunkowych: węzeł na osi → węzły końca toru „tam” i początku toru „z powrotem”. */
  deadEnds: Map<number, { from: number; to: number }>;
}

const EPS = 1e-6;

export function pointKey(x: number, y: number): string {
  return `${Math.round(x * 100)}:${Math.round(y * 100)}`;
}

/** Punkt pracy: miejsce i (opcjonalnie) kierunek do lokacji – wybiera tor po jej stronie. */
export interface StopPoint {
  x: number;
  y: number;
  heading?: number;
}

interface Line {
  horiz: boolean;
  /** y linii poziomej / x pionowej. */
  c: number;
  /** Zakres wzdłuż linii (a < b), przed przedłużeniem. */
  a: number;
  b: number;
  oneWay?: 1 | -1;
  /** Jeden tor na osi w obie strony. */
  single?: boolean;
  lanes: DriveLane[];
  /** Zakres po przedłużeniu w styki z innymi drogami. */
  ea: number;
  eb: number;
  deadA: boolean;
  deadB: boolean;
}

function laneLine(l: DriveLane): Omit<Line, 'ea' | 'eb' | 'deadA' | 'deadB'> {
  const horiz = Math.abs(l.y1 - l.y2) < EPS;
  return horiz
    ? { horiz, c: l.y1, a: Math.min(l.x1, l.x2), b: Math.max(l.x1, l.x2), oneWay: l.oneWay, single: l.singleTrack, lanes: [l] }
    : { horiz, c: l.x1, a: Math.min(l.y1, l.y2), b: Math.max(l.y1, l.y2), oneWay: l.oneWay, single: l.singleTrack, lanes: [l] };
}

/** Łączy współliniowe pasy stykające się końcami (np. aleje A-03 i B-03) w jedną linię. */
function mergeLines(lanes: DriveLane[]): Omit<Line, 'ea' | 'eb' | 'deadA' | 'deadB'>[] {
  const lines = lanes.map(laneLine).sort((p, q) => Number(p.horiz) - Number(q.horiz) || p.c - q.c || p.a - q.a);
  const out: typeof lines = [];
  for (const l of lines) {
    const last = out[out.length - 1];
    const sameKind = last && last.lanes[0].kind === l.lanes[0].kind;
    // Pasów jednotorowych nie sklejamy (3.12): pas bufora WB-n i pas bramy WZ-n leżą na jednej
    // osi po obu stronach alei przeładunkowej – sklejone dawały jeden tor przez skrzyżowanie.
    if (last && sameKind && !l.single && last.horiz === l.horiz && Math.abs(last.c - l.c) < EPS && Math.abs(last.b - l.a) < EPS && last.oneWay === l.oneWay && last.single === l.single) {
      last.b = l.b;
      last.lanes.push(...l.lanes);
    } else out.push({ ...l, lanes: [...l.lanes] });
  }
  return out;
}

/**
 * Buduje graf pasów. Punkty pracy (postoje przed gniazdami, stanowiska) stają się
 * węzłami na torze, na którym wózek przy nich staje.
 */
export function buildGraph(lanes: DriveLane[], extraPoints: StopPoint[]): Graph {
  const W = LANE_OFFSET_M;
  const base = mergeLines(lanes);
  // Koniec linii leżący na osi innej (prostopadłej) linii – styk; inaczej ślepy koniec.
  const touches = (l: (typeof base)[number], at: number) =>
    base.some((o) => o !== l && o.horiz !== l.horiz && Math.abs(o.c - at) < EPS && l.c > o.a - EPS && l.c < o.b + EPS);
  const lines: Line[] = base.map((l) => {
    const tA = touches(l, l.a);
    const tB = touches(l, l.b);
    return { ...l, ea: tA ? l.a - W : l.a, eb: tB ? l.b + W : l.b, deadA: !tA, deadB: !tB };
  });

  const nodes: GraphNode[] = [];
  const byKey = new Map<string, number>();
  const nodeAt = (x: number, y: number): number => {
    const key = pointKey(x, y);
    let id = byKey.get(key);
    if (id === undefined) {
      id = nodes.length;
      nodes.push({ id, x, y });
      byKey.set(key, id);
    }
    return id;
  };

  interface TrackDef {
    line: Line;
    /** Kierunek wzdłuż osi linii: +1 (rosnące x/y) albo -1. */
    sign: 1 | -1;
    off: number;
    points: { s: number; x: number; y: number }[];
    /** Tor pod prąd alei jednokierunkowej (zaraz po torze w kierunku ruchu). */
    against?: boolean;
  }
  const defs: TrackDef[] = [];
  for (const line of lines) {
    if (line.oneWay) {
      defs.push({ line, sign: line.oneWay, off: 0, points: [] });
      if (line.lanes.some((l) => l.aisleKey)) defs.push({ line, sign: line.oneWay === 1 ? -1 : 1, off: 0, points: [], against: true });
    } else if (line.single) {
      // Jeden tor na osi: dwa kierunki po tych samych węzłach.
      defs.push({ line, sign: 1, off: 0, points: [] });
      defs.push({ line, sign: -1, off: 0, points: [] });
    } else {
      // Prawa strona kierunku (dx, dy) to (-dy, dx); y rośnie w dół planu.
      // Poziomo: w prawo (+x) → prawa strona +y; pionowo: w dół (+y) → prawa strona -x.
      defs.push({ line, sign: 1, off: line.horiz ? W : -W, points: [] });
      defs.push({ line, sign: -1, off: line.horiz ? -W : W, points: [] });
    }
  }
  const pos = (d: TrackDef, along: number) => (d.line.horiz ? { x: along, y: d.line.c + d.off } : { x: d.line.c + d.off, y: along });
  const addPoint = (d: TrackDef, along: number) => {
    const p = pos(d, along);
    d.points.push({ s: along, ...p });
  };

  // Końce torów i przecięcia torów prostopadłych linii.
  for (const d of defs) {
    addPoint(d, d.line.ea);
    addPoint(d, d.line.eb);
  }
  for (const h of defs.filter((d) => d.line.horiz)) {
    const hy = h.line.c + h.off;
    for (const v of defs.filter((d) => !d.line.horiz)) {
      const vx = v.line.c + v.off;
      if (vx < h.line.ea - EPS || vx > h.line.eb + EPS) continue;
      if (hy < v.line.ea - EPS || hy > v.line.eb + EPS) continue;
      addPoint(h, vx);
      addPoint(v, hy);
    }
  }

  // Punkty pracy: na torze (po stronie lokacji) albo na osi ślepego końca.
  const stops = new Map<string, number>();
  const stopOnAxis: { line: Line; end: 'a' | 'b'; p: StopPoint }[] = [];
  for (const p of extraPoints) {
    const line = lines.find((l) => (l.horiz ? Math.abs(p.y - l.c) < EPS && p.x > l.a - EPS && p.x < l.b + EPS : Math.abs(p.x - l.c) < EPS && p.y > l.a - EPS && p.y < l.b + EPS));
    if (!line) continue;
    const along = line.horiz ? p.x : p.y;
    if (!line.oneWay && !line.single && ((line.deadA && Math.abs(along - line.a) < EPS) || (line.deadB && Math.abs(along - line.b) < EPS))) {
      stopOnAxis.push({ line, end: Math.abs(along - line.a) < EPS ? 'a' : 'b', p });
      continue;
    }
    const own = defs.filter((d) => d.line === line);
    if (line.single || own.some((d) => d.against)) {
      for (const d of own) addPoint(d, along);
      stops.set(pointKey(p.x, p.y), nodeAt(p.x, p.y));
      continue;
    }
    let d = own[0];
    if (own.length > 1 && p.heading !== undefined) {
      const hx = Math.cos(p.heading);
      const hy = Math.sin(p.heading);
      d = own.find((t) => (line.horiz ? t.off * hy : t.off * hx) > 0) ?? own[0];
    }
    addPoint(d, along);
    const q = pos(d, along);
    stops.set(pointKey(p.x, p.y), nodeAt(q.x, q.y));
  }

  // Krawędzie wzdłuż torów; prędkość i aleja z pasa pod środkiem odcinka. Odcinek w obrębie
  // innej drogi (styk) to już jezdnia tamtej drogi – prędkość alei głównej, bez alei roboczej.
  const adjacency: GraphEdge[][] = [];
  const edge = (a: number, b: number, speedMps: number, aisleKey?: string, single?: boolean, against?: boolean) => {
    while (adjacency.length < nodes.length) adjacency.push([]);
    const na = nodes[a];
    const nb = nodes[b];
    const length = Math.hypot(nb.x - na.x, nb.y - na.y);
    if (length < EPS || adjacency[a].some((e) => e.to === b)) return;
    const e: GraphEdge = { to: b, length, speedMps, aisleKey };
    if (single) e.single = true;
    if (against) e.against = true;
    adjacency[a].push(e);
  };
  const inOtherRoad = (line: Line, along: number) =>
    lines.some((o) => o !== line && o.horiz !== line.horiz && Math.abs(o.c - along) < W + EPS && line.c > o.ea - EPS && line.c < o.eb + EPS);
  const tracks: Track[] = [];
  for (const d of defs) {
    const pts = d.points.sort((p, q) => (p.s - q.s) * d.sign);
    const ids: number[] = [];
    for (const p of pts) {
      const id = nodeAt(p.x, p.y);
      if (ids[ids.length - 1] !== id) ids.push(id);
    }
    for (let i = 1; i < ids.length; i++) {
      const a = nodes[ids[i - 1]];
      const b = nodes[ids[i]];
      const mid = d.line.horiz ? (a.x + b.x) / 2 : (a.y + b.y) / 2;
      const lane = d.line.lanes.find((l) => {
        const r = laneLine(l);
        return mid > r.a - EPS && mid < r.b + EPS;
      });
      const crossing = inOtherRoad(d.line, mid);
      const kind = crossing || !lane ? 'main' : lane.kind;
      edge(ids[i - 1], ids[i], lane?.speedMps ?? LANE_SPEED_MPS[kind], crossing ? undefined : lane?.aisleKey, d.line.single, d.against);
    }
    const dist = [0];
    for (let i = 1; i < ids.length; i++) dist.push(dist[i - 1] + Math.hypot(nodes[ids[i]].x - nodes[ids[i - 1]].x, nodes[ids[i]].y - nodes[ids[i - 1]].y));
    const dx = d.line.horiz ? d.sign : 0;
    const dy = d.line.horiz ? 0 : d.sign;
    const track: Track = { id: tracks.length, nodes: ids, dist, length: dist[dist.length - 1] ?? 0, dx, dy };
    if (d.line.lanes.some((l) => l.id.startsWith('handover-'))) track.bay = true;
    if (d.line.single && d.line.lanes.some((l) => l.aisleKey)) track.aisleEnd = true;
    if (d.against) {
      track.againstOf = track.id - 1;
      tracks[track.id - 1].againstTrack = track.id;
    }
    tracks.push(track);
  }
  // Jeden tor w obie strony: tory „tam” i „z powrotem” to bliźniaki (kolejne definicje tej samej linii).
  for (let i = 0; i + 1 < defs.length; i++) {
    if (defs[i].line.single && defs[i + 1].line === defs[i].line) {
      tracks[i].twin = i + 1;
      tracks[i + 1].twin = i;
    }
  }

  // Ślepe końce dróg dwukierunkowych: węzeł na osi, przejście z toru „tam” na tor „z powrotem”.
  const deadEnds = new Map<number, { from: number; to: number }>();
  for (const line of lines) {
    if (line.oneWay || line.single) continue;
    for (const end of ['a', 'b'] as const) {
      if (end === 'a' ? !line.deadA : !line.deadB) continue;
      const along = end === 'a' ? line.a : line.b;
      const own = tracks.filter((_t, i) => defs[i].line === line);
      // Tor „tam” kończy się w tym końcu, tor „z powrotem” z niego wychodzi.
      const inbound = own.find((t) => t.nodes.length && Math.abs((line.horiz ? nodes[t.nodes[t.nodes.length - 1]].x : nodes[t.nodes[t.nodes.length - 1]].y) - along) < EPS);
      const outbound = own.find((t) => t.nodes.length && Math.abs((line.horiz ? nodes[t.nodes[0]].x : nodes[t.nodes[0]].y) - along) < EPS);
      if (!inbound || !outbound) continue;
      const axis = nodeAt(line.horiz ? along : line.c, line.horiz ? line.c : along);
      const from = inbound.nodes[inbound.nodes.length - 1];
      const to = outbound.nodes[0];
      edge(from, axis, LANE_SPEED_MPS.main);
      edge(axis, to, LANE_SPEED_MPS.main);
      deadEnds.set(axis, { from, to });
    }
  }
  for (const s of stopOnAxis) {
    const id = byKey.get(pointKey(s.p.x, s.p.y));
    if (id !== undefined) stops.set(pointKey(s.p.x, s.p.y), id);
  }
  while (adjacency.length < nodes.length) adjacency.push([]);

  const maxSpeedMps = Math.max(...Object.values(LANE_SPEED_MPS));
  return { nodes, adjacency, maxSpeedMps, byKey, stops, tracks, deadEnds };
}

/** Graf całej hali: pasy + postoje przed gniazdami (po stronie gniazda) + postoje wózków. */
export function buildLayoutGraph(layout: Layout): Graph {
  const stops: StopPoint[] = Object.values(layout.bays).flatMap((b) => [{ x: b.accessX, y: b.accessY, heading: bayHeading(b) }, ...(b.accessAlt ? [b.accessAlt] : [])]);
  const homes = Object.values(layout.homes).flat().map((h) => ({ x: h.x, y: h.y }));
  return buildGraph(layout.lanes, [...stops, layout.parking, layout.dockParking, ...homes]);
}

/** Kierunek od postoju do gniazda: lewy rząd leży nad aleją (mniejsze y), prawy pod nią. */
export function bayHeading(bay: RackBay): number {
  if (bay.accessHeading !== undefined) return bay.accessHeading;
  return bay.side === 'left' ? -Math.PI / 2 : Math.PI / 2;
}

/** Krawędź wychodząca z węzła, na której leży punkt p (np. wózek zatrzymany w pół odcinka). */
export function edgeContaining(graph: Graph, node: number, p: { x: number; y: number }): GraphEdge | undefined {
  const B = graph.nodes[node];
  for (const e of graph.adjacency[node]) {
    const c = graph.nodes[e.to];
    const cross = (c.x - B.x) * (p.y - B.y) - (c.y - B.y) * (p.x - B.x);
    const dot = (p.x - B.x) * (c.x - B.x) + (p.y - B.y) * (c.y - B.y);
    if (Math.abs(cross) < 1e-4 && dot >= -EPS && dot <= e.length * e.length + EPS) return e;
  }
  return undefined;
}

/** Węzeł w punkcie – także punkt pracy podany przy budowie grafu (np. postój na osi rzędu). */
export function nodeAtPoint(graph: Graph, x: number, y: number): number | undefined {
  const key = pointKey(x, y);
  return graph.byKey.get(key) ?? graph.stops.get(key);
}

export function stopNodeFor(graph: Graph, bay: RackBay): number {
  const id = nodeAtPoint(graph, bay.accessX, bay.accessY);
  if (id === undefined) throw new Error(`Gniazdo ${bay.id} nie ma postoju w grafie`);
  return id;
}

/** Najbliższy węzeł (liniowo – graf ma kilka tysięcy węzłów). */
export function nearestNode(graph: Graph, x: number, y: number): number {
  let best = 0;
  let bestD = Infinity;
  for (const n of graph.nodes) {
    const d = (n.x - x) ** 2 + (n.y - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = n.id;
    }
  }
  return best;
}

/**
 * Najszybsza droga z węzła w wąskiej alei do jej końca (styku z inną drogą).
 * Null, gdy węzeł nie leży w alei – wózek już jest na alei głównej.
 * `notVia`: węzły, którymi nie wolno (wjazd – końcówka alei przy P&D jest dwukierunkowa,
 * a przejazd przez aleję ma wyjechać drugim końcem, nie wrócić tym samym).
 */
export function aisleExitPath(graph: Graph, from: number, notVia?: Set<number>): number[] | null {
  const key = graph.adjacency[from].find((e) => e.aisleKey)?.aisleKey;
  if (!key) return null;
  const isExit = (n: number) => graph.adjacency[n].some((e) => e.aisleKey !== key);
  if (isExit(from)) return null;

  // Dijkstra tylko po krawędziach tej alei – to krótki odcinek, kilkadziesiąt węzłów.
  const time = new Map<number, number>([[from, 0]]);
  const prev = new Map<number, number>();
  const open = [from];
  const done = new Set<number>();
  let best: number | null = null;
  while (open.length) {
    open.sort((a, b) => time.get(a)! - time.get(b)! || a - b);
    const n = open.shift()!;
    if (done.has(n)) continue;
    done.add(n);
    if (isExit(n)) {
      best = n;
      break;
    }
    for (const e of graph.adjacency[n]) {
      if (e.aisleKey !== key || e.against || notVia?.has(e.to)) continue;
      const t = time.get(n)! + e.length / e.speedMps;
      if (t < (time.get(e.to) ?? Infinity)) {
        time.set(e.to, t);
        prev.set(e.to, n);
        open.push(e.to);
      }
    }
  }
  if (best === null) return null;
  const path = [best];
  while (path[0] !== from) path.unshift(prev.get(path[0])!);
  return path;
}
