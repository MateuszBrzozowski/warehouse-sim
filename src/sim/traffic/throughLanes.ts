// Pasy przelotowe bufora WB (3.12, zasady użytkownika): jeden tor, wyloty z obu stron –
// na zachodzie aleja główna (od strefy A), na wschodzie aleja przeładunkowa (w stronę bram).
//
// 1. Wyjazd z pasa. Kto ma kogoś za sobą w pasie albo kogoś, kto czeka na wjazd z jego
//    strony, nie wraca tą stroną – wyjeżdża drugim wylotem. Gdy nikogo nie ma, wózek „patrzy”
//    kilka metrów w obie strony za wylotami i wyjeżdża tam, gdzie jest wolno.
// 2. Pierwszeństwo na wylocie. Jadący aleją prosto mają pierwszeństwo przed wjeżdżającym do
//    pasa i wyjeżdżającym z niego (traffic.ts). Jadący prosto wjeżdża na skrzyżowanie tylko
//    razem z odcinkiem za nim, więc na nim nie staje i nie blokuje skręcającego.

import type { Equipment, WorldState } from '../model/types';
import type { TrafficState } from './claims';
import { cellsAt, cellsNear, edgesOfCell, type CellId, type CellNet } from './cells';

export interface ThroughLane {
  /** Odcinki toru pasa od zachodu na wschód (bez kratek wylotów). */
  cells: CellId[];
  /** Kratki skrzyżowań na wylotach: zachodni i wschodni. */
  westMouth: CellId;
  eastMouth: CellId;
  /** Środki wylotów (do „rozglądania się”). */
  west: { x: number; y: number };
  east: { x: number; y: number };
}

interface Index {
  lanes: ThroughLane[];
  /** Prostokąt obejmujący wszystkie pasy (szybkie odrzucenie wózków spoza bufora). */
  box: { x1: number; y1: number; x2: number; y2: number };
  /** Odcinek pasa (także kratka wylotu) → pas. */
  byCell: Map<CellId, ThroughLane>;
}
const cache = new WeakMap<CellNet, Index>();

/** Pasy jednotorowe z wylotami na skrzyżowania po obu stronach (bufor WB). */
export function throughLanes(net: CellNet): Index {
  let idx = cache.get(net);
  if (idx) return idx;
  idx = { lanes: [], byCell: new Map(), box: { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity } };
  const graph = net.graph;
  for (const t of graph.tracks) {
    if (t.twin === undefined || t.twin < t.id || t.bay || t.aisleEnd || t.nodes.length < 2) continue;
    const segs = net.segs[t.id];
    const first = net.cells.get(segs[0]?.cell);
    const last = net.cells.get(segs[segs.length - 1]?.cell);
    if (first?.kind !== 'junction' || last?.kind !== 'junction') continue;
    const a = graph.nodes[t.nodes[0]];
    const b = graph.nodes[t.nodes[t.nodes.length - 1]];
    // Tylko pasy poziome (wschód–zachód), jak bufor WB.
    if (Math.abs(a.y - b.y) > 1e-6) continue;
    const inner = segs.filter((s) => net.cells.get(s.cell)?.kind === 'lane').map((s) => s.cell);
    const eastward = a.x < b.x;
    const lane: ThroughLane = {
      cells: eastward ? inner : [...inner].reverse(),
      westMouth: eastward ? first.id : last.id,
      eastMouth: eastward ? last.id : first.id,
      west: eastward ? { x: a.x, y: a.y } : { x: b.x, y: b.y },
      east: eastward ? { x: b.x, y: b.y } : { x: a.x, y: a.y },
    };
    idx.lanes.push(lane);
    const bx = idx.box;
    bx.x1 = Math.min(bx.x1, lane.west.x);
    bx.x2 = Math.max(bx.x2, lane.east.x);
    bx.y1 = Math.min(bx.y1, lane.west.y - 1);
    bx.y2 = Math.max(bx.y2, lane.west.y + 1);
    for (const c of lane.cells) idx.byCell.set(c, lane);
  }
  cache.set(net, idx);
  return idx;
}

/** Pas przelotowy, w którym wózek stoi, i jego pozycja w pasie (indeksy odcinków pod nim). */
export function laneOf(net: CellNet, eq: { x: number; y: number; heading: number }): { lane: ThroughLane; lo: number; hi: number } | null {
  const { byCell, box } = throughLanes(net);
  if (eq.x < box.x1 || eq.x > box.x2 || eq.y < box.y1 || eq.y > box.y2) return null;
  const under = cellsAt(net, eq.x, eq.y, eq.heading);
  const lane = under.map((c) => byCell.get(c)).find((l) => l !== undefined);
  if (!lane) return null;
  const at = under.map((c) => lane.cells.indexOf(c)).filter((i) => i >= 0);
  return { lane, lo: Math.min(...at), hi: Math.max(...at) };
}

/** Ile metrów za wylotem wózek „patrzy”, wybierając stronę wyjazdu. */
const LOOK_M = 5;

/**
 * Strona, którą wózek w pasie przelotowym nie może wyjechać (zasada 1), albo null.
 * Zwraca odcinki pasa po tej stronie – do wyłączenia z trasy.
 */
export function bannedExit(world: WorldState, net: CellNet, eq: Equipment, at: { x: number; y: number; heading: number }): CellId[] | null {
  const pos = laneOf(net, at);
  if (!pos) return null;
  const { lane, lo, hi } = pos;
  const st: TrafficState | undefined = world.traffic;
  if (!st) return null;
  const westCells = lane.cells.slice(0, lo);
  const eastCells = lane.cells.slice(hi + 1);
  const other = (h: string | undefined) => h !== undefined && h !== eq.id;
  // Ktoś za mną w pasie (trzyma odcinki po tej stronie) albo ktoś spoza pasa, kto chce wjechać
  // (zgłoszenie na odcinki pasa po tej stronie). Zgłoszeń wózków już w pasie nie liczymy – ich
  // miejsce mówi wszystko: dwa wózki w pasie wyjeżdżają każdy na swoją stronę.
  const inLane = new Set(lane.cells.map((c) => st.holder[c]).filter((h): h is string => h !== undefined));
  // Z której strony chce wjechać wózek spoza pasa: po pierwszym odcinku pasa w jego zgłoszeniu
  // (wjeżdżający od zachodu zaczyna od odcinka 0, choćby jechał dalej, za mnie – 3.12, seed 11).
  let westWants = false;
  let eastWants = false;
  for (const [id, r] of Object.entries(st.requests)) {
    if (id === eq.id || inLane.has(id)) continue;
    const first = r.cells.find((c) => lane.cells.includes(c));
    if (first === undefined) continue;
    if (lane.cells.indexOf(first) <= lo) westWants = true;
    else eastWants = true;
  }
  const westBusy = westWants || westCells.some((c) => other(st.holder[c]));
  const eastBusy = eastWants || eastCells.some((c) => other(st.holder[c]));
  if (westBusy && !eastBusy) return westCells;
  if (eastBusy && !westBusy) return eastCells;
  if (westBusy && eastBusy) return null;
  // Nikogo w pasie: „rozgląda się” za wylotami i wyjeżdża tam, gdzie wolno.
  const own = new Set([...lane.cells]);
  const crowd = (p: { x: number; y: number }) => cellsNear(net, p.x, p.y, LOOK_M).filter((c) => !own.has(c) && other(st.holder[c])).length;
  const w = crowd(lane.west);
  const e = crowd(lane.east);
  if (w > 0 && e === 0) return westCells;
  if (e > 0 && w === 0) return eastCells;
  return null;
}

/** Krawędzie grafu na odcinkach do wyłączenia (dla A*). */
export function avoidCells(net: CellNet, cells: CellId[]): ((a: number, b: number) => boolean) | undefined {
  if (cells.length === 0) return undefined;
  const banned = new Set(cells.flatMap((c) => edgesOfCell(net, c)).map(([a, b]) => `${a}>${b}`));
  return (a, b) => banned.has(`${a}>${b}`);
}

/** Zgłoszenie wjazdu do pasa przelotowego albo wyjazdu z niego przez skrzyżowanie – ustępuje jadącym prosto. */
export function yieldsAtMouth(net: CellNet, cells: CellId[]): boolean {
  const { byCell } = throughLanes(net);
  return cells.some((c) => byCell.has(c)) && cells.some((c) => net.cells.get(c)?.kind === 'junction');
}
