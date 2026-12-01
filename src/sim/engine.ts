// Pętla kroków symulacji: stały krok czasu, seed, pauza i przyspieszenie.
// Czysty TypeScript – bez Reacta, timerów i API przeglądarki. Czas rzeczywisty
// podaje z zewnątrz worker (albo test) przez advance().

import type { Id, Location, Pallet, WorldState, YardLayout } from './model/types';
import { Rng } from './rng';
import { GAME_START_TIME } from './time';

/**
 * Zbiera identyfikatory palet i lokacji zmienionych od ostatniej migawki,
 * żeby worker wysyłał do UI tylko delty, a nie cały magazyn.
 */
export class ChangeTracker {
  private pallets = new Set<Id>();
  private locations = new Set<Id>();
  private notices: string[] = [];

  /** Komunikat dla gracza (np. „TIR czeka na placu”). Worker wysyła go jako `notice`. */
  notice(text: string): void {
    this.notices.push(text);
  }

  /** Zwraca zebrane komunikaty i czyści listę. */
  takeNotices(): string[] {
    const out = this.notices;
    this.notices = [];
    return out;
  }

  pallet(id: Id): void {
    this.pallets.add(id);
  }

  location(id: Id): void {
    this.locations.add(id);
  }

  /** Zwraca zmienione obiekty i czyści listę; null, gdy nic się nie zmieniło. Palety, których już nie ma w świecie (np. wyjechały z trasą), są w `removedPallets`. */
  take(world: WorldState): { pallets: Pallet[]; locations: Location[]; removedPallets: Id[] } | null {
    if (this.pallets.size === 0 && this.locations.size === 0) return null;
    const ids = [...this.pallets];
    const out = {
      pallets: ids.map((id) => world.pallets[id]).filter((p): p is Pallet => !!p),
      locations: [...this.locations].map((id) => world.locations[id]).filter((l): l is Location => !!l),
      removedPallets: ids.filter((id) => !world.pallets[id]),
    };
    this.pallets.clear();
    this.locations.clear();
    return out;
  }
}

/** Ile sekund czasu gry trwa jeden krok. */
export const STEP_SECONDS = 1;

/** Dostępne przyspieszenia. x60 = minuta gry na sekundę rzeczywistą. */
export const SPEEDS = [1, 5, 10, 30, 60] as const;
export type Speed = (typeof SPEEDS)[number];

/**
 * Bezpiecznik: maksymalna liczba kroków w jednym advance(). Gdy karta była
 * w tle i worker dostał nagle kilka minut naraz, nie nadrabiamy ich w jednej
 * pętli, tylko gubimy nadmiar (gra na chwilę zwalnia, zamiast się zawiesić).
 */
export const MAX_STEPS_PER_ADVANCE = 600;

export interface StepContext {
  rng: Rng;
  dt: number; // sekundy czasu gry w tym kroku
  changes: ChangeTracker;
}

/**
 * Podsystem wywoływany w każdym kroku. Podsystemy działają w ustalonej
 * kolejności: zdarzenia zewnętrzne → WMS → przydział → ruch → czynności → ekonomia.
 */
export type System = (world: WorldState, ctx: StepContext) => void;

function emptyYard(): YardLayout {
  return {
    bounds: { x: 0, y: 0, w: 0, h: 0 },
    entry: { x: 0, y: 0 },
    exit: { x: 0, y: 0 },
    gate: { x: 0, y: 0 },
    gateBox: { x: 0, y: 0, w: 0, h: 0 },
    laneX: 0,
    laneInX: 0,
    laneOutX: 0,
    parking: [],
    dockApproach: {},
    dockBerth: {},
    serviceRoad: { y: 0, x: 0, topY: 0, eastY: 0, westY: 0, northX: 0, southX: 0 },
    aprons: [],
    truck: { cabM: 2.7, trailerM: 13.6, widthM: 2.55 },
  };
}

export function createEmptyWorld(seed: number): WorldState {
  return {
    time: GAME_START_TIME,
    seed,
    rngState: seed >>> 0,
    layout: { width: 0, depth: 0, bays: {}, areas: [], docks: [], lanes: [], parking: { x: 0, y: 0 }, dockParking: { x: 0, y: 0 }, homes: {}, yard: emptyYard() },
    skus: {},
    pallets: {},
    locations: {},
    orders: {},
    routes: {},
    waves: {},
    waveMode: 'auto',
    appointments: {},
    tasks: {},
    workers: {},
    equipment: {},
    nextTaskNo: 1,
    nextSsccNo: 1,
    nextAppointmentNo: 1,
    inboundPlannedDay: 0,
    nextOrderNo: 1,
    nextRouteNo: 1,
    nextWaveNo: 1,
    dispatchMode: 'auto',
    closedDocks: [],
  };
}

export class Engine {
  readonly world: WorldState;
  private readonly rng: Rng;
  private readonly systems: readonly System[];
  private paused = false;
  private speed: Speed = 1;
  private accumulator = 0; // sekundy czasu gry czekające na kolejny krok
  private stepCount = 0;
  readonly changes = new ChangeTracker();

  constructor(world: WorldState, systems: readonly System[] = []) {
    this.world = world;
    this.rng = new Rng(world.rngState);
    this.systems = systems;
  }

  /** Jeden krok symulacji, niezależnie od pauzy. */
  step(): void {
    const ctx: StepContext = { rng: this.rng, dt: STEP_SECONDS, changes: this.changes };
    for (const system of this.systems) system(this.world, ctx);
    this.world.time += STEP_SECONDS;
    this.world.rngState = this.rng.getState();
    this.stepCount++;
  }

  /**
   * Przesuwa symulację o tyle, ile wynika z upływu czasu rzeczywistego
   * i bieżącego przyspieszenia. Zwraca liczbę wykonanych kroków.
   */
  advance(realMs: number): number {
    if (this.paused || realMs <= 0) return 0;
    this.accumulator += (realMs / 1000) * this.speed;

    let steps = 0;
    while (this.accumulator >= STEP_SECONDS && steps < MAX_STEPS_PER_ADVANCE) {
      this.step();
      this.accumulator -= STEP_SECONDS;
      steps++;
    }
    if (steps === MAX_STEPS_PER_ADVANCE) this.accumulator = 0;
    return steps;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  setSpeed(speed: Speed): void {
    this.speed = speed;
  }

  isPaused(): boolean {
    return this.paused;
  }

  getSpeed(): Speed {
    return this.speed;
  }

  getStepCount(): number {
    return this.stepCount;
  }

  /** Czas gry z ułamkiem kroku, który już upłynął – do płynnej animacji w UI. */
  getDisplayTime(): number {
    return this.world.time + this.accumulator;
  }
}
