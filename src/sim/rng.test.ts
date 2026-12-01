import { describe, expect, it } from 'vitest';
import { Rng } from './rng';

describe('Rng', () => {
  it('ten sam stan daje tę samą sekwencję', () => {
    const a = new Rng(123);
    const b = new Rng(123);
    for (let i = 0; i < 100; i++) expect(a.next()).toBe(b.next());
  });

  it('można wznowić sekwencję ze stanu', () => {
    const a = new Rng(5);
    a.next();
    a.next();
    const b = new Rng(a.getState());
    expect(b.next()).toBe(a.next());
  });

  it('int mieści się w zakresie i trafia w oba końce', () => {
    const rng = new Rng(9);
    const seen = new Set<number>();
    for (let i = 0; i < 1000; i++) {
      const v = rng.int(1, 6);
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(6);
      seen.add(v);
    }
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
