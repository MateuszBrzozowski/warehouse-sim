import { describe, expect, it } from 'vitest';
import type { DriveLane, MotionPhase } from '../model/types';
import { buildGraph, buildLayoutGraph, LANE_OFFSET_M, nodeAtPoint } from '../pathing/graph';
import { findPath } from '../pathing/astar';
import { buildDrive } from '../movement/motion';
import { generateWarehouse } from '../worldgen/warehouse';
import { DEFAULT_WAREHOUSE } from '../worldgen/config';
import { buildCells, CELL_MAX_M, cellsAt, cellsNear, cellsOnPhase, JUNCTION_HALF_M } from './cells';
import { claimGroups } from './claims';

const W = LANE_OFFSET_M;
const lane = (id: string, kind: DriveLane['kind'], x1: number, y1: number, x2: number, y2: number, extra: Partial<DriveLane> = {}): DriveLane => ({
  id,
  kind,
  x1,
  y1,
  x2,
  y2,
  ...extra,
});

// Krzyż dróg dwukierunkowych: poziomej y = 0 (0..30) i pionowej x = 15 (-10..10),
// oraz jednokierunkowa aleja robocza w prawo y = 6 od drogi pionowej do 40.
function smallNet() {
  const lanes = [
    lane('h', 'main', 0, 0, 30, 0),
    lane('v', 'main', 15, -10, 15, 10),
    lane('a', 'aisle', 15, 6, 40, 6, { aisleKey: 'X-01', oneWay: 1 }),
  ];
  const graph = buildGraph(lanes, [{ x: 25, y: 6 }]);
  return { graph, net: buildCells(graph) };
}

/** Faza jazdy po trasie z grafu między dwoma punktami. */
function driveBetween(g: ReturnType<typeof smallNet>['graph'], from: [number, number], to: [number, number]): MotionPhase {
  const path = findPath(g, nodeAtPoint(g, ...from)!, nodeAtPoint(g, ...to)!)!;
  return buildDrive(g, path, 0, false, 10)!;
}

describe('sieć odcinków na torach', () => {
  it('odcinki toru mają najwyżej 3 m i stykają się koniec do końca (z kratkami skrzyżowań)', () => {
    const { net } = smallNet();
    for (const segs of net.segs) {
      for (let i = 0; i < segs.length; i++) {
        expect(segs[i].to - segs[i].from).toBeLessThanOrEqual(CELL_MAX_M + 1e-9);
        if (i > 0) expect(segs[i].from).toBeCloseTo(segs[i - 1].to);
      }
    }
  });

  it('krzyż dróg dwukierunkowych to 4 kratki, każda wspólna dla dwóch torów; wlot alei roboczej to 2 kratki', () => {
    const { net } = smallNet();
    const junctions = [...net.cells.values()].filter((c) => c.kind === 'junction');
    // Krzyż (15,0): 4; wlot alei X-01 przecina dwa tory drogi pionowej: 2.
    expect(junctions).toHaveLength(6);
    for (const j of junctions) {
      // Tor pod prąd alei (KP wracający w swojej alei) ma te same odcinki co tor alei – nie liczymy go.
      const tracks = net.segs.filter((segs, t) => net.graph.tracks[t].againstOf === undefined && segs.some((s) => s.cell === j.id));
      expect(tracks, j.id).toHaveLength(2);
    }
    // Kratka ma bok 2 × JUNCTION_HALF_M wzdłuż toru – sąsiednie kratki (2W od siebie) się stykają.
    expect(JUNCTION_HALF_M).toBeCloseTo(W);
  });

  it('dwa kierunki drogi to różne tory i różne odcinki', () => {
    const { net } = smallNet();
    const east = cellsAt(net, 5, W, 0);
    const west = cellsAt(net, 5, -W, Math.PI);
    expect(east).toHaveLength(1);
    expect(west).toHaveLength(1);
    expect(east[0]).not.toBe(west[0]);
    // Na osi drogi nie ma toru.
    expect(cellsAt(net, 5, 0, 0)).toEqual([]);
  });

  it('stojący bokiem przy lokacji zajmuje tylko swój tor', () => {
    const { net } = smallNet();
    expect(cellsAt(net, 5, W, Math.PI / 2)).toEqual(cellsAt(net, 5, W, 0));
  });

  it('skręt w prawo przechodzi przez 1 kratkę, prosto przez 2, w lewo przez 3', () => {
    const { graph, net } = smallNet();
    const kratki = (p: MotionPhase) => cellsOnPhase(net, p).filter((v) => net.cells.get(v.cell)!.kind === 'junction').length;
    // Z prawego końca (jazda w lewo), w górę = w prawo:
    expect(kratki(driveBetween(graph, [30, 0], [15, -10]))).toBe(1);
    // Z lewego końca (jazda w prawo): prosto, w górę = w lewo.
    expect(kratki(driveBetween(graph, [0, 0], [30, 0]))).toBe(2);
    expect(kratki(driveBetween(graph, [0, 0], [15, -10]))).toBe(3);
  });

  it('kratki skrzyżowania idą w jednej grupie z odcinkiem za nimi', () => {
    const { graph, net } = smallNet();
    const visits = cellsOnPhase(net, driveBetween(graph, [0, 0], [15, -10]));
    const groups = claimGroups(net, visits).map((g) => g.map((v) => net.cells.get(v.cell)!.kind));
    const turn = groups.find((g) => g[0] === 'junction')!;
    expect(turn).toEqual(['junction', 'junction', 'junction', 'lane']);
  });

  it('przejazd: czasy wjazdu rosną, każdy odcinek raz', () => {
    const { graph, net } = smallNet();
    const visits = cellsOnPhase(net, driveBetween(graph, [0, 0], [30, 0]));
    for (let i = 1; i < visits.length; i++) expect(visits[i].enter).toBeGreaterThanOrEqual(visits[i - 1].enter - 1e-9);
    expect(new Set(visits.map((v) => v.cell)).size).toBe(visits.length);
  });

  it('faza postoju zajmuje odcinek miejsca na cały czas fazy', () => {
    const { net } = smallNet();
    const wait: MotionPhase = { kind: 'wait', start: 10, end: 20, x: 5, y: W, heading: 0, forkFrom: 0, forkTo: 0, loaded: false };
    expect(cellsOnPhase(net, wait)).toEqual([{ cell: cellsAt(net, 5, W, 0)[0], enter: 10, exit: 20 }]);
  });

  it('ślepy koniec drogi ma odcinek zawracania', () => {
    const { graph, net } = smallNet();
    const end = nodeAtPoint(graph, 30, 0)!;
    const n = graph.nodes[end];
    expect(net.cells.get(cellsAt(net, n.x, n.y, 0)[0])?.kind).toBe('end');
  });

  it('cellsNear: odcinki alei w promieniu, na tym samym torze', () => {
    const { net } = smallNet();
    const near = cellsNear(net, 28, 6, 5).map((id) => net.cells.get(id)!);
    expect(near.length).toBeGreaterThan(2);
    expect(near.every((c) => c.kind !== 'lane' || c.aisleKey === 'X-01')).toBe(true);
  });
});

describe('sieć odcinków całej hali', () => {
  const { layout } = generateWarehouse(DEFAULT_WAREHOUSE);
  const graph = buildLayoutGraph(layout);
  const net = buildCells(graph);

  it('każdy odcinek ≤ 3 m; aleje robocze mają jeden tor w kierunku ruchu', () => {
    for (const c of net.cells.values()) if (c.kind === 'lane') expect(c.to! - c.from!).toBeLessThanOrEqual(CELL_MAX_M + 1e-9);
    const b07 = [...net.cells.values()].filter((c) => c.aisleKey === 'B-07');
    expect(b07.length).toBeGreaterThan(20);
    // Między regałami jeden tor w kierunku ruchu; końcówki przy P&D (tu obie) – jeden tor w obie strony.
    const racks = b07.filter((c) => !c.single);
    expect(new Set(racks.map((c) => c.track)).size).toBe(1);
    expect(graph.tracks[racks[0].track!].dx).toBe(1);
    expect(new Set(b07.filter((c) => c.single).map((c) => c.track)).size).toBe(2);
    // Styk końcówki z aleją między regałami to nie skrzyżowanie.
    expect(b07.every((c) => c.kind === 'lane')).toBe(true);
  });

  it('każde stanowisko przed gniazdem leży na odcinku toru (nie na kratce skrzyżowania)', () => {
    for (const bay of Object.values(layout.bays)) {
      const stop = graph.nodes[nodeAtPoint(graph, bay.accessX, bay.accessY)!];
      const cells = cellsAt(net, stop.x, stop.y, 0);
      expect(cells.length, bay.id).toBe(1);
      expect(net.cells.get(cells[0])!.kind, bay.id).toBe('lane');
    }
  });

  it('każda baza wózka leży na odcinku zawracania ślepej drogi', () => {
    for (const h of Object.values(layout.homes).flat()) {
      const c = cellsAt(net, h.x, h.y, h.heading ?? 0);
      expect(net.cells.get(c[0])?.kind, `${h.x},${h.y}`).toBe('end');
    }
  });
});

describe('jeden tor w obie strony (pas przy doku przyjęć)', () => {
  // Droga pionowa x = 20 (-10..10) i ślepy pas jednotorowy y = 0 od x = 0 do drogi; punkt pracy w x = 8.
  function singleNet() {
    const lanes = [lane('v', 'main', 20, -10, 20, 10), lane('s', 'main', 0, 0, 20, 0, { singleTrack: true })];
    const graph = buildGraph(lanes, [{ x: 8, y: 0, heading: Math.PI / 2 }]);
    return { graph, net: buildCells(graph) };
  }

  it('oba kierunki jadą po osi i mają wspólne odcinki; bez zawracania na ślepym końcu', () => {
    const { graph, net } = singleNet();
    const twins = graph.tracks.filter((t) => t.twin !== undefined);
    expect(twins).toHaveLength(2);
    expect(graph.deadEnds.size).toBe(2); // tylko końce drogi pionowej
    const there = net.segs[twins[0].id].map((q) => q.cell);
    const back = net.segs[twins[1].id].map((q) => q.cell);
    expect(back).toEqual([...there].reverse());
    // Wewnątrz pasa nie ma kratek skrzyżowania (bliźniak to ta sama droga).
    const inner = there.filter((c) => net.cells.get(c)!.kind === 'junction');
    expect(inner.length).toBe(2); // tylko styk z dwoma torami drogi pionowej
    expect(nodeAtPoint(graph, 8, 0)).toBeDefined();
  });

  it('w drugą stronę wózek rusza tyłem, a przejazd do miejsca pracy to jedna grupa odcinków', () => {
    const { graph, net } = singleNet();
    const end = nodeAtPoint(graph, 0, 0)!;
    const work = nodeAtPoint(graph, 8, 0)!;
    // Stoi przodem do ślepego końca (jak paleciak w naczepie) i jedzie w stronę drogi: tyłem.
    const out = buildDrive(graph, findPath(graph, end, work)!, 0, true, 10, undefined, undefined, Math.PI)!;
    expect(out.points!.slice(1).every((q) => q.rev)).toBe(true);
    expect(Math.cos(out.heading)).toBeCloseTo(-1);
    // Z powrotem przodem, bez obrotu w miejscu.
    const back = buildDrive(graph, findPath(graph, work, end)!, 10, false, 10, undefined, undefined, Math.PI)!;
    expect(back.points!.some((q) => q.rev)).toBe(false);
    expect(back.points![1].x).toBeLessThan(8);
    const visits = cellsOnPhase(net, out);
    visits[visits.length - 1].stop = true;
    expect(claimGroups(net, visits)).toHaveLength(1);
  });
});
