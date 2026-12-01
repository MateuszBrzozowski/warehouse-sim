import { describe, expect, it } from 'vitest';
import type { DriveLane } from '../model/types';
import { buildGraph, nodeAtPoint } from '../pathing/graph';
import {
  buildDrive,
  drawPosition,
  forkTravelSeconds,
  insertWait,
  interruptDrive,
  polylineDrive,
  sampleMotion,
  stationaryPhase,
} from './motion';
import { PALLET_TRUCK_SPEC, REACH_TRUCK_SPEC, specFor } from './equipment';
import { REACH_TRUCK } from './reachTruck';

// Jednokierunkowe pasy z prędkością alei głównej (jeden tor na osi – prosta geometria).
const lane = (id: string, x1: number, y1: number, x2: number, y2: number): DriveLane => ({ id, kind: 'main', x1, y1, x2, y2, oneWay: 1 });

// L-kształt: 30 m w prawo, potem 15 m w dół; 3 m/s
const g = buildGraph([lane('h', 0, 0, 30, 0), lane('v', 30, 0, 30, 15)], []);
const path = [nodeAtPoint(g, 0, 0)!, nodeAtPoint(g, 30, 0)!, nodeAtPoint(g, 30, 15)!];

describe('jazda', () => {
  it('czas = długość / prędkość + zakręt', () => {
    const drive = buildDrive(g, path, 100, false, 20)!;
    expect(drive.end - drive.start).toBeCloseTo(45 / 3 + REACH_TRUCK.turnSeconds);
  });

  it('z ładunkiem jedzie wolniej', () => {
    const empty = buildDrive(g, path, 0, false, 20)!;
    const loaded = buildDrive(g, path, 0, true, 20)!;
    expect(loaded.end).toBeGreaterThan(empty.end);
  });

  it('w połowie pierwszego odcinka jest w połowie drogi, patrząc w prawo', () => {
    const drive = buildDrive(g, path, 0, false, 20)!;
    const s = sampleMotion({ phases: [drive] }, 5); // 15 m po 5 s przy 3 m/s
    expect(s.x).toBeCloseTo(15);
    expect(s.y).toBeCloseTo(0);
    expect(s.heading).toBeCloseTo(0);
  });

  it('po zakręcie jedzie w dół', () => {
    const drive = buildDrive(g, path, 0, false, 20)!;
    const s = sampleMotion({ phases: [drive] }, 10 + REACH_TRUCK.turnSeconds + 2.5);
    expect(s.x).toBeCloseTo(30);
    expect(s.y).toBeCloseTo(7.5);
    expect(s.heading).toBeCloseTo(Math.PI / 2);
  });

  it('na zakręcie obraca się płynnie: w połowie skrętu patrzy na ukos', () => {
    const drive = buildDrive(g, path, 0, false, 20)!;
    const mid = sampleMotion({ phases: [drive] }, 10 + REACH_TRUCK.turnSeconds / 2);
    expect(mid.x).toBeCloseTo(30);
    expect(mid.heading).toBeCloseTo(Math.PI / 4);
  });

  it('pozycja leży na torze – rysunek nie dokłada przesunięcia', () => {
    const drive = buildDrive(g, path, 0, false, 20)!;
    expect(sampleMotion({ phases: [drive] }, 10).lateral).toBe(0);
    // drawPosition dalej umie odsunąć w bok (postój odsunięty): jadąc w prawo, prawa strona to większe y
    const p = drawPosition({ x: 0, y: 0, heading: 0, lateral: 1 });
    expect(p.x).toBeCloseTo(0);
    expect(p.y).toBeCloseTo(1);
  });

  it('czekanie w trakcie jazdy zatrzymuje wózek w miejscu i przesuwa resztę planu', () => {
    const drive = buildDrive(g, path, 0, false, 20)!;
    const plan = insertWait([drive], 5, 3);
    expect(plan.map((p) => p.kind)).toEqual(['drive', 'wait', 'drive']);
    expect(sampleMotion({ phases: plan }, 6.5).x).toBeCloseTo(15);
    expect(sampleMotion({ phases: plan }, 9).x).toBeCloseTo(18);
    expect(plan[2].end).toBeCloseTo(drive.end + 3);
  });

  it('jazda po linii bez grafu: czas = długość / prędkość + skręt', () => {
    const drive = polylineDrive([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }], 5, 4, { turnSeconds: 2 });
    expect(drive.end - drive.start).toBeCloseTo(30 / 4 + 2);
    expect(sampleMotion({ phases: [drive] }, 5 + 2.5)).toMatchObject({ x: 10, y: 0 });
  });

  it('jazda tyłem: wózek jedzie w prawo, ale przodem patrzy w lewo', () => {
    const drive = polylineDrive([{ x: 0, y: 0 }, { x: 10, y: 0 }], 0, 2, { reverse: true });
    const s = sampleMotion({ phases: [drive] }, 2.5);
    expect(s.x).toBeCloseTo(5);
    expect(Math.cos(s.heading)).toBeCloseTo(-1);
  });

  it('przerwanie jazdy daje bieżącą pozycję i następny węzeł', () => {
    const drive = buildDrive(g, path, 0, false, 20)!;
    const cut = interruptDrive(drive, 5)!;
    expect(cut.x).toBeCloseTo(15);
    expect(cut.next).toEqual({ x: 30, y: 0 });
  });
});

describe('fazy w miejscu i odczyt planu', () => {
  it('podnoszenie zmienia tylko widły, pozycja stoi', () => {
    const at = { x: 5, y: 5, heading: 0 };
    const lift = stationaryPhase('lift', 0, forkTravelSeconds(20, 985, false), at, 20, 985, false);
    const mid = sampleMotion({ phases: [lift] }, lift.end / 2);
    expect(mid.x).toBe(5);
    expect(mid.forkCm).toBeCloseTo((20 + 985) / 2);
  });

  it('podniesienie na 9,85 m bez ładunku trwa ok. 18 s', () => {
    expect(forkTravelSeconds(20, 985, false)).toBeCloseTo(9.65 / REACH_TRUCK.liftEmptyMps);
  });

  it('paleciak: krótszy zakręt i własny mnożnik z ładunkiem', () => {
    const empty = buildDrive(g, path, 0, false, 5, undefined, PALLET_TRUCK_SPEC)!;
    expect(empty.end).toBeCloseTo(45 / 3 + PALLET_TRUCK_SPEC.turnSeconds);
    const loaded = buildDrive(g, path, 0, true, 5, undefined, PALLET_TRUCK_SPEC)!;
    expect(loaded.end).toBeCloseTo(45 / (3 * PALLET_TRUCK_SPEC.loadedSpeedFactor) + PALLET_TRUCK_SPEC.turnSeconds);
  });

  it('paleciak nie podnosi wysoko', () => {
    expect(PALLET_TRUCK_SPEC.maxLiftCm).toBeLessThan(50);
    expect(specFor('palletTruck')).toBe(PALLET_TRUCK_SPEC);
    expect(specFor('reachTruck')).toBe(REACH_TRUCK_SPEC);
    expect(forkTravelSeconds(20, 985, false, REACH_TRUCK_SPEC)).toBeCloseTo(9.65 / REACH_TRUCK.liftEmptyMps);
  });

  it('przed planem stan początkowy, po planie końcowy', () => {
    const drive = buildDrive(g, path, 10, false, 20)!;
    expect(sampleMotion({ phases: [drive] }, 0)).toMatchObject({ x: 0, y: 0 });
    expect(sampleMotion({ phases: [drive] }, 1000)).toMatchObject({ x: 30, y: 15 });
  });
});
