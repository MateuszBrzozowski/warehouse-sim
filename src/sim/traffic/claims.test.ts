import { describe, expect, it } from 'vitest';
import { buildGraph } from '../pathing/graph';
import { buildCells } from './cells';
import { claimGroups, emptyTraffic, holds, release, releaseAllExcept, requestCells, resolve, seize } from './claims';

describe('zajmowanie odcinków', () => {
  it('dwóch na jeden odcinek: dostaje pierwszy zgłoszony, drugi po zwolnieniu', () => {
    const s = emptyTraffic();
    requestCells(s, 'A', ['c1'], 10, true);
    requestCells(s, 'B', ['c1'], 5, true);
    expect(resolve(s)).toEqual(['B']);
    expect(holds(s, 'B', 'c1')).toBe(true);
    expect(resolve(s)).toEqual([]);
    release(s, 'B', 'c1');
    expect(resolve(s)).toEqual(['A']);
    expect(holds(s, 'A', 'c1')).toBe(true);
  });

  it('ponowne zgłoszenie zachowuje chwilę pierwszego', () => {
    const s = emptyTraffic();
    seize(s, 'X', ['c1']);
    requestCells(s, 'A', ['c1'], 1, false);
    requestCells(s, 'B', ['c1'], 2, true);
    requestCells(s, 'A', ['c1'], 3, false);
    release(s, 'X', 'c1');
    expect(resolve(s)).toEqual(['A']);
  });

  it('skrzyżowanie tylko razem z odcinkiem za nim – oba albo żaden', () => {
    const s = emptyTraffic();
    seize(s, 'X', ['c2']);
    requestCells(s, 'A', ['j1', 'c2'], 0, true);
    expect(resolve(s)).toEqual([]);
    expect(holds(s, 'A', 'j1')).toBe(false);
    // Zablokowany A nie blokuje skrzyżowania dla B jadącego gdzie indziej.
    requestCells(s, 'B', ['j1', 'c3'], 1, true);
    expect(resolve(s)).toEqual(['B']);
    release(s, 'X', 'c2');
    release(s, 'B', 'j1');
    expect(resolve(s)).toEqual(['A']);
    expect(holds(s, 'A', 'j1') && holds(s, 'A', 'c2')).toBe(true);
  });

  it('remis: jadący aleją główną przed wyjeżdżającym z alei roboczej', () => {
    const s = emptyTraffic();
    requestCells(s, 'A', ['j1', 'c1'], 7, false);
    requestCells(s, 'B', ['j1', 'c2'], 7, true);
    expect(resolve(s)).toEqual(['B']);
  });

  it('releaseAllExcept zostawia tylko wskazane', () => {
    const s = emptyTraffic();
    seize(s, 'A', ['c1', 'c2', 'c3']);
    seize(s, 'B', ['c4']);
    releaseAllExcept(s, 'A', ['c2']);
    expect(s.holder).toEqual({ c2: 'A', c4: 'B' });
  });

  it('seize nie zabiera cudzego odcinka', () => {
    const s = emptyTraffic();
    seize(s, 'A', ['c1']);
    expect(seize(s, 'B', ['c1', 'c2'])).toBe(false);
    expect(s.holder).toEqual({ c1: 'A' });
  });
});

describe('claimGroups', () => {
  it('skrzyżowanie łączy się z następnym zwykłym odcinkiem', () => {
    const net = buildCells(buildGraph([
      { id: 'h', kind: 'main', x1: 0, y1: 0, x2: 30, y2: 0 },
      { id: 'v', kind: 'main', x1: 15, y1: -10, x2: 15, y2: 10 },
    ], []));
    const j = [...net.cells.values()].find((c) => c.kind === 'junction')!.id;
    const visits = ['c0f0', 'c0f1', j, 'c1f0', 'c1f1'].map((cell, i) => ({ cell, enter: i, exit: i + 1 }));
    const groups = claimGroups(net, visits).map((g) => g.map((v) => v.cell));
    expect(groups).toEqual([['c0f0'], ['c0f1'], [j, 'c1f0'], ['c1f1']]);
  });
  it('odcinki zajmowane w obrocie w miejscu idą w jednej grupie z odcinkiem za obrotem', () => {
    const net = buildCells(buildGraph([{ id: 'h', kind: 'main', x1: 0, y1: 0, x2: 30, y2: 0 }], []));
    const groups = claimGroups(net, [
      { cell: 'c0f0', enter: 0, exit: 2 },
      { cell: 'c0b0', enter: 1, exit: 3, turn: true },
      { cell: 'c0f1', enter: 1, exit: 3, turn: true },
      { cell: 'c0b1', enter: 3, exit: 5 },
      { cell: 'c0b2', enter: 5, exit: 7 },
    ]);
    expect(groups.map((g) => g.map((v) => v.cell))).toEqual([['c0f0'], ['c0b0', 'c0f1', 'c0b1'], ['c0b2']]);
  });
});
