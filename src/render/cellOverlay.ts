// Podgląd odcinków ruchu (sieć z sim/traffic/cells.ts) pokolorowanych według zajętości:
// wolny – szary, zajęty – zielony, zajęty i ktoś inny na niego czeka – czerwony.
// Odcinki leżą na torach (prawych pasach), kratki skrzyżowań to kwadraty w punktach
// przecięcia torów, koniec ślepej drogi – przejście z toru na tor. Pomoc do
// zrozumienia korków; włączany przyciskiem „Odcinki” nad halą.

import type { Graphics } from 'pixi.js';
import { JUNCTION_HALF_M, type CellNet } from '../sim/traffic/cells';

export interface TrafficView {
  /** Odcinek → wózek, który go trzyma. */
  holder: Record<string, string>;
  /** Wózek → odcinki, na które czeka. */
  waiting: Record<string, string[]>;
}

export const CELL_FREE = 0x8a94a6;
export const CELL_HELD = 0x2fbf71;
export const CELL_BLOCKING = 0xe5484d;

/** Odcinki rysujemy odrobinę krótsze, żeby było widać ich granice (m z każdej strony). */
const INSET_M = 0.12;

export function drawCells(g: Graphics, net: CellNet, view: TrafficView | null): void {
  g.clear();
  const wanted = new Set<string>();
  for (const [id, cells] of Object.entries(view?.waiting ?? {})) {
    for (const c of cells) if (view?.holder[c] && view.holder[c] !== id) wanted.add(c);
  }
  const colorOf = (id: string) => (wanted.has(id) ? CELL_BLOCKING : view?.holder[id] ? CELL_HELD : CELL_FREE);
  const style = (color: number, width: number) => ({ width, color, alpha: color === CELL_FREE ? 0.5 : 0.95 });
  const graph = net.graph;

  for (const cell of net.cells.values()) {
    const color = colorOf(cell.id);
    if (cell.kind === 'junction') {
      // Sklejona kratka: jeden prostokąt obejmujący wszystkie jej punkty przecięcia.
      const pts = (cell.nodes ?? [cell.node!]).map((k) => graph.nodes[k]);
      const h = JUNCTION_HALF_M - INSET_M;
      const x0 = Math.min(...pts.map((p) => p.x)) - h;
      const y0 = Math.min(...pts.map((p) => p.y)) - h;
      const x1 = Math.max(...pts.map((p) => p.x)) + h;
      const y1 = Math.max(...pts.map((p) => p.y)) + h;
      g.rect(x0, y0, x1 - x0, y1 - y0).stroke(style(color, color === CELL_FREE ? 0.08 : 0.16));
      continue;
    }
    if (cell.kind === 'end') {
      const ends = graph.deadEnds.get(cell.node!)!;
      const a = graph.nodes[ends.from];
      const m = graph.nodes[cell.node!];
      const b = graph.nodes[ends.to];
      g.moveTo(a.x, a.y).lineTo(m.x, m.y).lineTo(b.x, b.y).stroke(style(color, color === CELL_FREE ? 0.18 : 0.4));
      continue;
    }
    const t = graph.tracks[cell.track!];
    const p0 = graph.nodes[t.nodes[0]];
    const from = cell.from! + INSET_M;
    const to = cell.to! - INSET_M;
    if (to <= from) continue;
    g.moveTo(p0.x + t.dx * from, p0.y + t.dy * from)
      .lineTo(p0.x + t.dx * to, p0.y + t.dy * to)
      .stroke(style(color, color === CELL_FREE ? 0.25 : 0.5));
  }
}
