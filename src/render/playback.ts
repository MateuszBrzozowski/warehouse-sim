// Odtwarzanie ruchu z małym opóźnieniem.
//
// Symulacja wysyła migawki co ok. 150 ms (czasu rzeczywistego). Gdyby UI
// „dopowiadało” ruch do przodu, każdy postój wstawiony przez symulację w
// planie (np. czekanie na wolny odcinek) cofałby obraz. Dlatego rysujemy
// chwilę w przeszłości: czas migawki − opóźnienie × przyspieszenie + upływ,
// nigdy dalej niż czas samej migawki. Przeszłości plan ruchu nie zmienia,
// więc obraz idzie tylko do przodu.

import type { Motion } from '../sim/model/types';
import type { SimClock } from './HallRenderer';

/** Opóźnienie obrazu w sekundach rzeczywistych: odstęp migawek (150 ms) + takt symulacji (50 ms) z zapasem. */
export const PLAYBACK_LAG_S = 0.25;

export interface PlaybackState {
  /** Ostatni narysowany czas symulacji (żeby obraz nigdy nie szedł wstecz). */
  lastFrame: number | null;
}

/**
 * Czas symulacji dla klatki. Monotoniczny – wyjątek to migawka starsza niż
 * ostatnia klatka (nowa gra / wczytanie), wtedy zaczynamy od niej.
 */
export function nextFrameTime(state: PlaybackState, clock: SimClock, nowMs: number): number {
  const elapsed = Math.max(0, (nowMs - clock.receivedAt) / 1000);
  const target = Math.min(clock.displayTime, clock.displayTime + (elapsed - PLAYBACK_LAG_S) * clock.speed);
  const last = state.lastFrame;
  let t: number;
  if (last === null || clock.displayTime < last) t = target;
  else t = Math.max(last, target);
  state.lastFrame = t;
  return t;
}

/**
 * Pamięta poprzedni plan ruchu każdego pojazdu. Gdy symulacja da pojazdowi
 * nowy plan, a my rysujemy jeszcze chwilę sprzed jego początku, trzeba
 * dokończyć stary – inaczej pojazd przeskoczyłby do przodu.
 */
export class MotionHistory {
  private current = new Map<string, Motion | null>();
  private previous = new Map<string, Motion>();

  /** Zapisuje plan z nowej migawki. */
  update(id: string, motion: Motion | null): void {
    const before = this.current.get(id);
    if (before !== undefined && before !== motion && before !== null && !samePlan(before, motion)) {
      this.previous.set(id, before);
    }
    this.current.set(id, motion);
  }

  /** Który plan rysować w chwili t: bieżący albo – sprzed jego początku – poprzedni. */
  planAt(id: string, motion: Motion | null, t: number): Motion | null {
    const prev = this.previous.get(id);
    if (!prev) return motion;
    if (motion) return t < (motion.phases[0]?.start ?? -Infinity) ? prev : motion;
    // Plan się skończył: do jego końca rysujemy stary, potem pozycję postoju.
    return t < (prev.phases[prev.phases.length - 1]?.end ?? -Infinity) ? prev : null;
  }
}

/** Ten sam plan po wstawieniu postoju: wspólny początek pierwszej fazy. */
function samePlan(a: Motion, b: Motion | null): boolean {
  if (!b) return false;
  const fa = a.phases[0];
  const fb = b.phases[0];
  return !!fa && !!fb && fa.start === fb.start && fa.kind === fb.kind;
}
