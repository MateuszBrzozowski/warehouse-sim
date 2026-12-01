// Podpisy planu dnia (dni gry, godziny fal) – wspólne dla zakładek.

import type { WaveKind } from '../sim/model/types';
import { addDays, GAME_START_DATE } from '../sim/time';
import { WAVE_SPECS, weekdayOf } from '../sim/worldgen/contract';

const WEEKDAYS = ['nd.', 'pon.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.'];

/** „wt. 02.03” dla dnia gry (od 1). */
export function dayLabel(day: number): string {
  const [, m, d] = addDays(GAME_START_DATE, day - 1).split('-');
  return `${WEEKDAYS[weekdayOf(day)]} ${d}.${m}`;
}

/** Godziny fali w rozkładzie: „wyjazdy 3:00–6:00, zamówienia dzień wcześniej o 14:00”. */
export function waveTimes(kind: WaveKind): string {
  const s = WAVE_SPECS[kind];
  return `wyjazdy ${s.departFrom}:00–${s.departTo}:00, zamówienia ${s.ordersDayOffset ? 'dzień wcześniej ' : ''}o ${s.ordersHour}:00`;
}

