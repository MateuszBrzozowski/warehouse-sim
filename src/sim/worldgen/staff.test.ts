import { describe, expect, it } from 'vitest';
import type { Permit, Shift, Worker } from '../model/types';
import { createInitialWorld } from './world';
import { DEFAULT_CREW, hireInitialStaff, LEARNING_DAYS, NEW_HIRE_PRODUCTIVITY, productivityAfter } from './staff';

function onShift(workers: Worker[], shift: Shift, permit: Permit): number {
  // Liczymy po głównym uprawnieniu (pierwszym na liście) – tak generator obsadza zmianę.
  return workers.filter((w) => w.shift === shift && w.permits[0] === permit).length;
}

describe('załoga startowa', () => {
  const world = createInitialWorld(3);
  hireInitialStaff(world);
  const workers = Object.values(world.workers);

  it('włącza wymóg obsady', () => {
    expect(world.crewRequired).toBe(true);
  });

  it('ma ustaloną obsadę na każdą zmianę', () => {
    for (const shift of ['morning', 'afternoon', 'night'] as Shift[]) {
      for (const permit of ['RT', 'PT', 'KP', 'office'] as Permit[]) {
        expect(onShift(workers, shift, permit)).toBe(DEFAULT_CREW[shift][permit]);
      }
    }
    // Wózków starczy dla każdej zmiany (6 RT, 4 PT, 18 KP).
    for (const c of Object.values(DEFAULT_CREW)) {
      expect(c.RT).toBeLessThanOrEqual(6);
      expect(c.PT).toBeLessThanOrEqual(4);
      expect(c.KP).toBeLessThanOrEqual(18);
    }
  });

  it('to własni pracownicy z tempem w ustalonych granicach', () => {
    for (const w of workers) {
      expect(w.employment).toBe('own');
      expect(w.productivityCap).toBeGreaterThanOrEqual(0.85);
      expect(w.productivityCap).toBeLessThanOrEqual(1.15);
      expect(w.productivity).toBeGreaterThanOrEqual(NEW_HIRE_PRODUCTIVITY);
      expect(w.productivity).toBeLessThanOrEqual(w.productivityCap);
      expect(w.state).toBe('off');
      expect(w.equipmentId).toBeNull();
      expect(w.name).toMatch(/^\S+ \S+$/);
    }
  });

  it('operator RT ma też uprawnienia na PT, biuro tylko biuro', () => {
    for (const w of workers) {
      if (w.permits[0] === 'RT') expect(w.permits).toContain('PT');
      if (w.permits[0] === 'office') expect(w.permits).toEqual(['office']);
    }
  });

  it('wózki startują bez operatora', () => {
    for (const eq of Object.values(world.equipment)) expect(eq.operatorId).toBeNull();
  });

  it('nie zmienia losowania reszty świata (osobny generator)', () => {
    const plain = createInitialWorld(3);
    expect(world.rngState).toBe(plain.rngState);
  });

  it('jest powtarzalna dla seeda', () => {
    const again = createInitialWorld(3);
    hireInitialStaff(again);
    expect(Object.values(again.workers).map((w) => [w.name, w.productivity])).toEqual(workers.map((w) => [w.name, w.productivity]));
  });
});

describe('nauka', () => {
  it('nowy zaczyna od 0,7 i po LEARNING_DAYS dniach dochodzi do pułapu', () => {
    expect(productivityAfter(0, 1.1)).toBeCloseTo(NEW_HIRE_PRODUCTIVITY);
    expect(productivityAfter(LEARNING_DAYS / 2, 1.1)).toBeCloseTo((NEW_HIRE_PRODUCTIVITY + 1.1) / 2);
    expect(productivityAfter(LEARNING_DAYS, 1.1)).toBeCloseTo(1.1);
    expect(productivityAfter(LEARNING_DAYS * 5, 1.1)).toBeCloseTo(1.1);
  });
});
