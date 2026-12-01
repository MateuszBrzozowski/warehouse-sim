import { describe, expect, it } from 'vitest';
import { emptyTraffic, requestCells, seize } from './claims';
import { blockedCells, deadlocks, waitsFor } from './traffic';

describe('zakleszczenia', () => {
  it('czterech wózków czekających na siebie w kółko to jedna grupa; ogon kolejki do niej nie należy', () => {
    const s = emptyTraffic();
    const ids = ['A', 'B', 'C', 'D'];
    ids.forEach((id, i) => seize(s, id, [`c${i}`]));
    ids.forEach((id, i) => requestCells(s, id, [`c${(i + 1) % 4}`], 0, true));
    // E czeka na A, ale nikt nie czeka na E.
    seize(s, 'E', ['e']);
    requestCells(s, 'E', ['c0'], 0, true);
    expect(deadlocks(s)).toEqual([['A', 'B', 'C', 'D']]);
    expect(waitsFor(s, 'E')).toEqual(['A']);
    expect(blockedCells(s, 'A')).toEqual(['c1']);
  });

  it('zwykła kolejka (każdy czeka na przedniego) nie jest zakleszczeniem', () => {
    const s = emptyTraffic();
    seize(s, 'A', ['c0']);
    seize(s, 'B', ['c1']);
    seize(s, 'C', ['c2']);
    requestCells(s, 'B', ['c0'], 0, true);
    requestCells(s, 'C', ['c1'], 0, true);
    expect(deadlocks(s)).toEqual([]);
  });
});
