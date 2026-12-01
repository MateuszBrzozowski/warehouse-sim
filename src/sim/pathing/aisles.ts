// Wąskie aleje robocze: w której alei jest punkt (wózek) i w którą stronę się nią jedzie.
// Aleje są jednokierunkowe (nieparzyste w prawo, parzyste w lewo), a wózki jadą nimi jeden
// za drugim, więc wystarczy znać położenie wzdłuż osi alei.

import type { Layout } from '../model/types';

export interface AisleLane {
  key: string; // "B-07"
  y: number; // oś alei
  x1: number; // początek (mniejsze x)
  x2: number; // koniec (większe x)
  dir: 1 | -1; // kierunek ruchu: 1 = w prawo (rosnące x), -1 = w lewo
}

const EPS = 0.01;
const cache = new WeakMap<Layout, AisleLane[]>();

/** Wszystkie wąskie aleje z układu hali (liczone raz). */
export function aisleLanes(layout: Layout): AisleLane[] {
  let list = cache.get(layout);
  if (!list) {
    list = layout.lanes
      .filter((l) => l.aisleKey)
      .map((l) => ({
        key: l.aisleKey!,
        y: l.y1,
        x1: Math.min(l.x1, l.x2),
        x2: Math.max(l.x1, l.x2),
        dir: l.oneWay ?? 1,
      }));
    cache.set(layout, list);
  }
  return list;
}

/** Aleja, w której leży punkt (wnętrze alei, bez wlotów) albo null – aleja główna, pole, postój. */
export function aisleAt(layout: Layout, x: number, y: number): AisleLane | null {
  for (const a of aisleLanes(layout)) {
    if (Math.abs(y - a.y) < EPS && x > a.x1 + EPS && x < a.x2 - EPS) return a;
  }
  return null;
}
