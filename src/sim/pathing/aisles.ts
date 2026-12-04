// Wąskie aleje robocze: w której alei jest punkt (wózek) i w którą stronę się nią jedzie.
// Aleje są jednokierunkowe (nieparzyste w prawo, parzyste w lewo), a wózki jadą nimi jeden
// za drugim, więc wystarczy znać położenie wzdłuż osi alei.

import type { Layout } from '../model/types';
import { LANE_OFFSET_M } from './graph';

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
    // Aleja to kilka pasów (końcówki przy P&D – jeden tor w obie strony, 4.12): sklejamy po kluczu,
    // kierunek z części jednokierunkowej.
    const byKey = new Map<string, AisleLane>();
    for (const l of layout.lanes) {
      if (!l.aisleKey) continue;
      const x1 = Math.min(l.x1, l.x2);
      const x2 = Math.max(l.x1, l.x2);
      const a = byKey.get(l.aisleKey);
      if (!a) byKey.set(l.aisleKey, { key: l.aisleKey, y: l.y1, x1, x2, dir: l.oneWay ?? 1 });
      else {
        a.x1 = Math.min(a.x1, x1);
        a.x2 = Math.max(a.x2, x2);
        if (l.oneWay) a.dir = l.oneWay;
      }
    }
    list = [...byKey.values()];
    cache.set(layout, list);
  }
  return list;
}

/** Aleja, w której leży punkt (wnętrze alei, bez wlotów) albo null – aleja główna, pole, postój. */
export function aisleAt(layout: Layout, x: number, y: number): AisleLane | null {
  for (const a of aisleLanes(layout)) {
    // Końce pasa alei leżą na osi alei głównej – jej tory (± LANE_OFFSET_M) to już nie aleja.
    if (Math.abs(y - a.y) < EPS && x > a.x1 + LANE_OFFSET_M + EPS && x < a.x2 - LANE_OFFSET_M - EPS) return a;
  }
  return null;
}
