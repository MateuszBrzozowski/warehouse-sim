import { describe, expect, it } from 'vitest';
import { ChangeTracker, createEmptyWorld, Engine, MAX_STEPS_PER_ADVANCE, type System } from './engine';
import { GAME_START_TIME } from './time';

describe('Engine', () => {
  it('startuje o 2:00 pierwszego dnia (nocna zmiana)', () => {
    const engine = new Engine(createEmptyWorld(1));
    expect(engine.world.time).toBe(GAME_START_TIME);
  });

  it('przy x1 sekunda rzeczywista to jeden krok', () => {
    const engine = new Engine(createEmptyWorld(1));
    expect(engine.advance(1000)).toBe(1);
    expect(engine.world.time).toBe(GAME_START_TIME + 1);
  });

  it('przyspieszenie daje więcej kroków, a nie dłuższy krok', () => {
    const seen: number[] = [];
    const recordDt: System = (_w, ctx) => seen.push(ctx.dt);
    const engine = new Engine(createEmptyWorld(1), [recordDt]);
    engine.setSpeed(10);
    expect(engine.advance(1000)).toBe(10);
    expect(engine.world.time).toBe(GAME_START_TIME + 10);
    expect(seen).toEqual(Array(10).fill(1));
  });

  it('zbiera ułamki czasu między wywołaniami', () => {
    const engine = new Engine(createEmptyWorld(1));
    expect(engine.advance(400)).toBe(0);
    expect(engine.advance(400)).toBe(0);
    expect(engine.advance(400)).toBe(1);
    expect(engine.world.time).toBe(GAME_START_TIME + 1);
  });

  it('w pauzie czas stoi i nie nadrabia się po wznowieniu', () => {
    const engine = new Engine(createEmptyWorld(1));
    engine.setPaused(true);
    expect(engine.advance(5000)).toBe(0);
    engine.setPaused(false);
    expect(engine.advance(1000)).toBe(1);
    expect(engine.world.time).toBe(GAME_START_TIME + 1);
  });

  it('nie wykonuje więcej niż limit kroków naraz i gubi nadmiar', () => {
    const engine = new Engine(createEmptyWorld(1));
    engine.setSpeed(60);
    expect(engine.advance(60 * 60 * 1000)).toBe(MAX_STEPS_PER_ADVANCE);
    expect(engine.advance(1000)).toBe(60);
  });

  it('wywołuje podsystemy w podanej kolejności', () => {
    const calls: string[] = [];
    const engine = new Engine(createEmptyWorld(1), [
      () => calls.push('inbound'),
      () => calls.push('wms'),
      () => calls.push('economy'),
    ]);
    engine.step();
    expect(calls).toEqual(['inbound', 'wms', 'economy']);
  });

  describe('determinizm', () => {
    const randomWalk: System = (world, ctx) => {
      // Na razie świat jest pusty, więc losowość zapisujemy w czasie kroku.
      world.seed += ctx.rng.int(0, 9);
    };

    function run(seed: number, steps: number) {
      const engine = new Engine(createEmptyWorld(seed), [randomWalk]);
      for (let i = 0; i < steps; i++) engine.step();
      return engine.world;
    }

    it('ten sam seed daje ten sam wynik', () => {
      expect(run(42, 1000)).toEqual(run(42, 1000));
    });

    it('inny seed daje inny wynik', () => {
      expect(run(42, 1000).seed).not.toBe(run(43, 1000).seed);
    });

    it('wczytany świat idzie dalej tak samo jak niezatrzymany', () => {
      const straight = run(7, 200);

      const first = new Engine(createEmptyWorld(7), [randomWalk]);
      for (let i = 0; i < 100; i++) first.step();
      const saved = structuredClone(first.world);
      const resumed = new Engine(saved, [randomWalk]);
      for (let i = 0; i < 100; i++) resumed.step();

      expect(resumed.world).toEqual(straight);
    });
  });
});

describe('ChangeTracker', () => {
  it('paleta usunięta ze świata trafia do removedPallets, a nie do pallets', () => {
    const world = createEmptyWorld(1);
    world.pallets.P1 = { id: 'P1', skuId: null, lines: [], heightCm: 15, weightKg: 25, status: 'outbound', locationId: null, carriedBy: null };
    const changes = new ChangeTracker();
    changes.pallet('P1');
    changes.pallet('P2');
    expect(changes.take(world)).toMatchObject({ pallets: [{ id: 'P1' }], removedPallets: ['P2'] });
    expect(changes.take(world)).toBeNull();
  });
});
