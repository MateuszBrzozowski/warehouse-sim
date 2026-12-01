import { describe, expect, it } from 'vitest';
import type { DriveLane } from '../model/types';
import { DEFAULT_WAREHOUSE } from '../worldgen/config';
import { generateWarehouse } from '../worldgen/warehouse';
import { aisleAt } from './aisles';
import { findPath } from './astar';
import { aisleExitPath, buildGraph, buildLayoutGraph, LANE_OFFSET_M, nodeAtPoint, pointKey, stopNodeFor } from './graph';

const lane = (id: string, x1: number, y1: number, x2: number, y2: number, kind: DriveLane['kind'] = 'main'): DriveLane => ({
  id,
  kind,
  x1,
  y1,
  x2,
  y2,
});

describe('graf pasów', () => {
  // Krzyż dwóch dróg dwukierunkowych: poziomej y = 5 i pionowej x = 5, obie 0..10.
  const cross = () => buildGraph([lane('h', 0, 5, 10, 5), lane('v', 5, 0, 5, 10)], [{ x: 2, y: 5, heading: -Math.PI / 2 }]);
  const W = LANE_OFFSET_M;
  /** Punkty przecięcia torów na trasie. */
  const crossings = (g: ReturnType<typeof cross>, path: number[]) =>
    path.filter((n) => [5 - W, 5 + W].some((c) => Math.abs(g.nodes[n].x - c) < 1e-6) && [5 - W, 5 + W].some((c) => Math.abs(g.nodes[n].y - c) < 1e-6)).length;

  it('droga dwukierunkowa to dwa tory po prawej stronie; tory przecinają się w 4 punktach, środka drogi nie ma', () => {
    const g = cross();
    expect(g.tracks).toHaveLength(4);
    expect(nodeAtPoint(g, 5, 5)).toBeUndefined();
    for (const [x, y] of [[5 - W, 5 - W], [5 - W, 5 + W], [5 + W, 5 - W], [5 + W, 5 + W]]) {
      const n = g.byKey.get(pointKey(x, y))!;
      expect(n, `${x},${y}`).toBeDefined();
      // Dalej swoim torem albo skręt na przecinający tor.
      expect(g.adjacency[n]).toHaveLength(2);
    }
    // Jadąc w prawo (wschód), prawy pas ma większe y.
    const east = g.tracks.find((t) => t.dx === 1)!;
    expect(g.nodes[east.nodes[0]].y).toBeCloseTo(5 + W);
  });

  it('skręt w prawo przecina jeden tor, prosto dwa, w lewo trzy', () => {
    const g = cross();
    const from = nodeAtPoint(g, 0, 5)!; // ślepy koniec z lewej
    expect(crossings(g, findPath(g, from, nodeAtPoint(g, 5, 10)!)!)).toBe(1); // w dół = w prawo
    expect(crossings(g, findPath(g, from, nodeAtPoint(g, 10, 5)!)!)).toBe(2); // prosto
    expect(crossings(g, findPath(g, from, nodeAtPoint(g, 5, 0)!)!)).toBe(3); // w górę = w lewo
  });

  it('ślepy koniec: węzeł na osi i przejście z toru „tam” na tor „z powrotem”', () => {
    const g = cross();
    expect(g.deadEnds.size).toBe(4);
    const end = nodeAtPoint(g, 10, 5)!;
    const { from, to } = g.deadEnds.get(end)!;
    expect(g.adjacency[from].map((e) => e.to)).toContain(end);
    expect(g.adjacency[end].map((e) => e.to)).toEqual([to]);
  });

  it('punkt pracy na drodze dwukierunkowej leży na torze po stronie lokacji', () => {
    const g = cross();
    const stop = nodeAtPoint(g, 2, 5)!;
    expect(g.nodes[stop].x).toBeCloseTo(2);
    expect(g.nodes[stop].y).toBeCloseTo(5 - W); // lokacja wyżej (mniejsze y) – górny tor
  });

  it('A* wybiera szybszą trasę, a nie krótszą', () => {
    // prosto wąską aleją (10 m × 1,8 m/s ≈ 5,6 s) albo objazdem głównymi (14 m × 3 m/s ≈ 4,7 s)
    const one = (id: string, x1: number, y1: number, x2: number, y2: number, kind: DriveLane['kind'] = 'main', oneWay: 1 | -1 = 1): DriveLane => ({ id, kind, x1, y1, x2, y2, oneWay });
    const g = buildGraph([one('narrow', 0, 0, 10, 0, 'aisle'), one('a', 0, 0, 0, 2), one('b', 0, 2, 10, 2), one('c', 10, 2, 10, 0, 'main', -1)], []);
    const path = findPath(g, nodeAtPoint(g, 0, 0)!, nodeAtPoint(g, 10, 0)!)!;
    expect(path.map((id) => [g.nodes[id].x, g.nodes[id].y])).toEqual([
      [0, 0],
      [0, 2],
      [10, 2],
      [10, 0],
    ]);
  });

  it('zwraca null, gdy nie ma dojazdu', () => {
    const g = buildGraph([lane('a', 0, 0, 5, 0), lane('b', 10, 10, 20, 10)], []);
    expect(findPath(g, nodeAtPoint(g, 0, 0)!, nodeAtPoint(g, 10, 10)!)).toBeNull();
  });
});

describe('graf hali startowej', () => {
  const { layout } = generateWarehouse(DEFAULT_WAREHOUSE);
  const g = buildLayoutGraph(layout);
  const parking = nodeAtPoint(g, layout.parking.x, layout.parking.y)!;

  it('jest spójny: z parkingu dojedziesz do każdego węzła', () => {
    const seen = new Set([parking]);
    const stack = [parking];
    while (stack.length) {
      for (const e of g.adjacency[stack.pop()!]) {
        if (!seen.has(e.to)) {
          seen.add(e.to);
          stack.push(e.to);
        }
      }
    }
    expect(seen.size).toBe(g.nodes.length);
  });

  it('każde gniazdo ma postój w grafie i da się do niego wyznaczyć trasę', () => {
    for (const bay of Object.values(layout.bays)) {
      const stop = stopNodeFor(g, bay);
      expect(findPath(g, parking, stop), bay.id).not.toBeNull();
    }
  });

  it('z naczepy PZ-03 dojedziesz do B-07-023, a postój paleciaków jest w grafie', () => {
    const { locations } = generateWarehouse(DEFAULT_WAREHOUSE);
    const access = locations['PZ-03'].access!;
    const from = nodeAtPoint(g, access.x, access.y)!;
    expect(from).toBeDefined();
    expect(findPath(g, from, stopNodeFor(g, layout.bays['B-07-023']))).not.toBeNull();
    expect(nodeAtPoint(g, layout.dockParking.x, layout.dockParking.y)).toBeDefined();
  });

  it('trasa do B-07-023 jedzie aleją B-07, a nie przez regały', () => {
    const stop = stopNodeFor(g, layout.bays['B-07-023']);
    const path = findPath(g, parking, stop)!;
    const last = g.nodes[path[path.length - 1]];
    const beforeLast = g.nodes[path[path.length - 2]];
    expect(last.y).toBe(beforeLast.y); // ostatni odcinek wzdłuż alei
    const edge = g.adjacency[path[path.length - 2]].find((e) => e.to === path[path.length - 1])!;
    expect(edge.aisleKey).toBe('B-07');
  });
});

describe('objazd', () => {
  it('findPath omija wyłączoną krawędź, a bez innej drogi zwraca null', () => {
    // Dwie jednokierunkowe drogi z (0,0) do (10,0): górą prosto i dołem przez y = 4; dalej do (20,0).
    const one = (id: string, x1: number, y1: number, x2: number, y2: number, oneWay: 1 | -1 = 1): DriveLane => ({ id, kind: 'main', x1, y1, x2, y2, oneWay });
    const g = buildGraph([one('top', 0, 0, 20, 0), one('down', 0, 0, 0, 4), one('bottom', 0, 4, 10, 4), one('up', 10, 4, 10, 0, -1)], []);
    const at = (x: number, y: number) => nodeAtPoint(g, x, y)!;
    const direct = findPath(g, at(0, 0), at(20, 0))!;
    expect(direct.map((n) => g.nodes[n].x + ',' + g.nodes[n].y)).toEqual(['0,0', '10,0', '20,0']);
    const blocked = (a: number, b: number) => a === at(0, 0) && b === at(10, 0);
    const around = findPath(g, at(0, 0), at(20, 0), blocked)!;
    expect(around.map((n) => g.nodes[n].x + ',' + g.nodes[n].y)).toEqual(['0,0', '0,4', '10,4', '10,0', '20,0']);
    const dead = (a: number, b: number) => a === at(10, 0) && b === at(20, 0);
    expect(findPath(g, at(0, 0), at(20, 0), dead)).toBeNull();
  });
});

describe('aleje jednokierunkowe', () => {
  const { layout } = generateWarehouse(DEFAULT_WAREHOUSE);
  const g = buildLayoutGraph(layout);
  const start = nodeAtPoint(g, layout.parking.x, layout.parking.y)!;
  /** Kierunek jazdy po wąskiej alei na trasie: +1 w prawo, -1 w lewo (dla każdego odcinka w alei). */
  const aisleMoves = (path: number[]) => {
    const out: { key: string; dir: number }[] = [];
    for (let i = 1; i < path.length; i++) {
      const e = g.adjacency[path[i - 1]].find((x) => x.to === path[i])!;
      if (!e.aisleKey) continue;
      out.push({ key: e.aisleKey, dir: Math.sign(g.nodes[path[i]].x - g.nodes[path[i - 1]].x) });
    }
    return out;
  };
  const expected = (key: string) => (Number(key.split('-')[1]) % 2 === 1 ? 1 : -1);

  it('w alejach nieparzystych jedziemy w prawo, w parzystych w lewo – tam i z powrotem', () => {
    for (const bayId of ['B-07-023', 'B-08-023', 'A-03-005', 'A-04-005', 'C-01-010', 'C-02-010']) {
      const stop = stopNodeFor(g, layout.bays[bayId]);
      const there = findPath(g, start, stop)!;
      const back = findPath(g, stop, start)!;
      expect(there, bayId).not.toBeNull();
      expect(back, bayId).not.toBeNull();
      for (const m of [...aisleMoves(there), ...aisleMoves(back)]) expect(m.dir, `${bayId} ${m.key}`).toBe(expected(m.key));
    }
  });

  it('każde gniazdo ma dojazd i wyjazd (próbka)', () => {
    const bays = Object.values(layout.bays).filter((_, i) => i % 37 === 0);
    for (const b of bays) {
      const stop = stopNodeFor(g, b);
      expect(findPath(g, start, stop), b.id).not.toBeNull();
      expect(findPath(g, stop, start), b.id).not.toBeNull();
    }
  });

  it('wyjazd z alei prowadzi do przodu, do końca alei w kierunku ruchu', () => {
    const stop = stopNodeFor(g, layout.bays['B-07-023']);
    const exit = aisleExitPath(g, stop)!;
    const end = g.nodes[exit[exit.length - 1]];
    expect(end.x).toBeGreaterThan(g.nodes[stop].x); // B-07: w prawo
    const stopEven = stopNodeFor(g, layout.bays['B-08-023']);
    const exitEven = aisleExitPath(g, stopEven)!;
    expect(g.nodes[exitEven[exitEven.length - 1]].x).toBeLessThan(g.nodes[stopEven].x);
  });

  it('aleja B-01 przechodzi w A-01 w tym samym kierunku', () => {
    const from = stopNodeFor(g, layout.bays['B-01-051']);
    const to = stopNodeFor(g, layout.bays['A-01-001']);
    const path = findPath(g, from, to)!;
    expect(aisleMoves(path).every((m) => m.dir === 1)).toBe(true);
  });
});

describe('aisleAt – w której alei jest punkt', () => {
  const { layout } = generateWarehouse(DEFAULT_WAREHOUSE);
  const bay = layout.bays['B-07-023'];
  const lane = layout.lanes.find((l) => l.aisleKey === 'B-07')!;

  it('punkt przed gniazdem leży w alei B-07, aleja nieparzysta jedzie w prawo', () => {
    expect(aisleAt(layout, bay.accessX, bay.accessY)).toMatchObject({ key: 'B-07', dir: 1 });
    expect(aisleAt(layout, layout.bays['B-08-023'].accessX, layout.bays['B-08-023'].accessY)).toMatchObject({ key: 'B-08', dir: -1 });
  });

  it('wlot alei i aleja główna to nie aleja robocza', () => {
    expect(aisleAt(layout, Math.min(lane.x1, lane.x2), lane.y1)).toBeNull();
    expect(aisleAt(layout, 60, 4)).toBeNull();
  });
});
