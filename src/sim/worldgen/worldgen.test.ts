import { describe, expect, it } from 'vitest';
import type { Rect } from '../model/types';
import { formatAddress, isLocationAddress, parseAddress } from './address';
import { DEFAULT_WAREHOUSE, type WarehouseConfig } from './config';
import { beamHeights, generateWarehouse, INBOUND_ZONE, OUTBOUND_BUFFER_ZONE, OUTBOUND_ZONE } from './warehouse';
import { buildLayoutGraph, nodeAtPoint } from '../pathing/graph';
import { findPath } from '../pathing/astar';

const EPS = 1e-6;

function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS
  );
}

function insideHall(r: Rect, c: WarehouseConfig): boolean {
  return r.x >= -EPS && r.y >= -EPS && r.x + r.w <= c.width + EPS && r.y + r.h <= c.depth + EPS;
}

describe('adresy', () => {
  it('formatuje z zerami wiodącymi', () => {
    expect(formatAddress({ zone: 'B', aisle: 7, column: 23, level: 2, position: 1 })).toBe('B-07-023-2-1');
  });

  it('czyta adres lokacji i gniazda, toleruje małe litery i brak zer', () => {
    expect(parseAddress(' b-7-23-2-1 ')).toEqual({ zone: 'B', aisle: 7, column: 23, level: 2, position: 1 });
    const bay = parseAddress('A-12-004');
    expect(bay).toEqual({ zone: 'A', aisle: 12, column: 4 });
    expect(bay && isLocationAddress(bay)).toBe(false);
  });

  it('odrzuca zły format', () => {
    expect(parseAddress('PZ-03-005-0-2')).toEqual({ zone: 'PZ', aisle: 3, column: 5, level: 0, position: 2 });
    expect(parseAddress('B07-023')).toBeNull();
    expect(parseAddress('B-07-023-2')).toBeNull();
    expect(parseAddress('')).toBeNull();
  });
});

describe('generateWarehouse – hala startowa', () => {
  const { layout, locations } = generateWarehouse(DEFAULT_WAREHOUSE);
  const allBays = Object.values(layout.bays);
  const isHandover = (b: { zone: string }) => b.zone === 'PA' || b.zone === 'PB' || b.zone === 'PC';
  const bays = allBays.filter((b) => b.zone !== INBOUND_ZONE && b.zone !== OUTBOUND_ZONE && b.zone !== OUTBOUND_BUFFER_ZONE && !isHandover(b));
  const rackLocations = Object.values(locations).filter((l) => l.type === 'pick' || l.type === 'reserve');

  it('ma 29 520 miejsc paletowych w 1 640 gniazdach regałów', () => {
    expect(bays).toHaveLength(1640);
    expect(rackLocations).toHaveLength(29520);
  });

  it('każdy adres lokacji jest unikalny i da się go przeczytać z powrotem', () => {
    for (const loc of Object.values(locations)) {
      if (loc.type === 'dock') continue; // naczepa ma adres doku, np. "PZ-03"
      const parsed = parseAddress(loc.id);
      expect(parsed).not.toBeNull();
      expect(formatAddress(parsed as Parameters<typeof formatAddress>[0])).toBe(loc.id);
    }
  });

  it('B-07-023-2-1 to 12. gniazdo po lewej stronie 7. alei strefy B, rezerwa', () => {
    const loc = locations['B-07-023-2-1'];
    expect(loc).toBeDefined();
    expect(loc.type).toBe('reserve');
    const bay = layout.bays['B-07-023'];
    expect(bay.side).toBe('left');
    expect(bay.locationIds).toContain('B-07-023-2-1');
    const block = DEFAULT_WAREHOUSE.blocks.find((b) => b.zone === 'B')!;
    expect(bay.x).toBeCloseTo(block.x + 11 * DEFAULT_WAREHOUSE.bayWidth);
  });

  it('poziom 0 to kompletacja, wyższe to rezerwa', () => {
    expect(locations['A-01-002-0-3'].type).toBe('pick');
    expect(locations['A-01-002-5-3'].type).toBe('reserve');
    expect(locations['A-01-002-5-3'].maxHeightCm).toBe(150);
  });

  it('kolumny nieparzyste są po lewej, parzyste po prawej', () => {
    for (const bay of allBays.filter((b) => !isHandover(b))) {
      expect(bay.column % 2 === 1 ? 'left' : 'right').toBe(bay.side);
    }
  });

  it('stanowiska P&D: po 4 miejsca przy każdej alei poza pierwszą, po stronie wjazdu, przy czole nad aleją', () => {
    const spots = Object.values(locations).filter((l) => l.type === 'handover');
    // A i B po 19 (aleje 2–20), C 2 (aleje 2–3) – po jednym czole na 4 palety (2 × 2).
    expect(spots).toHaveLength(40 * 4);
    expect(allBays.filter(isHandover)).toHaveLength(40);
    for (const l of spots) expect(l.access).toBeDefined();
    expect(spots.some((l) => l.aisle === 1)).toBe(false);
    // Nieparzysta aleja jedzie na wschód – P&D po zachodniej stronie bloku, parzysta po wschodniej.
    // Dwa dojazdy (4.12): z osi alei k (przodem na północ) i z osi alei k-1 (przodem na południe),
    // w końcówce alei między aleją główną a regałami.
    const pitch = 2 * DEFAULT_WAREHOUSE.rackDepth + DEFAULT_WAREHOUSE.aisleWidth + DEFAULT_WAREHOUSE.flue;
    for (const block of DEFAULT_WAREHOUSE.blocks) {
      for (const l of spots.filter((s) => s.zone === `P${block.zone}`)) {
        const west = l.aisle % 2 === 1;
        const crossX = west ? block.laneX1 : block.laneX2;
        const yK = block.y + (l.aisle - 1) * pitch + DEFAULT_WAREHOUSE.rackDepth + DEFAULT_WAREHOUSE.aisleWidth / 2;
        expect(l.access!.heading, l.id).toBe(-Math.PI / 2);
        expect(l.access!.y, l.id).toBeCloseTo(yK);
        expect(l.accessAlt!.heading, l.id).toBe(Math.PI / 2);
        expect(l.accessAlt!.y, l.id).toBeCloseTo(yK - pitch);
        expect(Math.abs(l.access!.x - crossX), l.id).toBeGreaterThan(1.6);
        expect(Math.abs(l.access!.x - crossX), l.id).toBeLessThan(5);
        // Paleta między dwiema osiami alej.
        expect(l.y, l.id).toBeGreaterThan(yK - pitch);
        expect(l.y, l.id).toBeLessThan(yK);
      }
    }
    expect(layout.lanes.filter((l) => l.id.startsWith('handover-'))).toHaveLength(0);
    // Końcówki przy P&D: jeden tor w obie strony. B i A: zachód aleje 2–19, wschód 1–20; C: zachód 2–3, wschód 1–2.
    const ends = layout.lanes.filter((l) => l.kind === 'aisle' && l.singleTrack);
    expect(ends).toHaveLength(18 + 20 + 18 + 20 + 2 + 2);
  });

  it('każde gniazdo ma 18 lokacji', () => {
    for (const bay of bays) expect(bay.locationIds).toHaveLength(18);
  });

  it('wszystko mieści się w hali', () => {
    for (const r of [...allBays, ...layout.areas, ...layout.docks]) {
      expect(insideHall(r, DEFAULT_WAREHOUSE), JSON.stringify(r)).toBe(true);
    }
  });

  it('gniazda, strefy i doki nie nachodzą na siebie', () => {
    // Miejsca buforowe i pola odkładcze leżą z założenia wewnątrz swoich stref.
    const rects: (Rect & { id: string })[] = [...allBays, ...layout.areas.filter((a) => a.kind !== 'inboundBuffer' && a.kind !== 'staging'), ...layout.docks];
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        if (overlaps(rects[i], rects[j])) {
          throw new Error(`${rects[i].id} nachodzi na ${rects[j].id}`);
        }
      }
    }
  });

  it('aleja robocza ma co najmniej 3 m między rzędami regałów', () => {
    const left = layout.bays['B-07-001'];
    const right = layout.bays['B-07-002'];
    expect(right.y - (left.y + left.h)).toBeGreaterThanOrEqual(3 - EPS);
  });

  it('ma 16 doków przyjęć po lewej i 24 doki wysyłek po prawej', () => {
    const inbound = layout.docks.filter((d) => d.kind === 'inbound');
    const outbound = layout.docks.filter((d) => d.kind === 'outbound');
    expect(inbound).toHaveLength(16);
    expect(outbound).toHaveLength(24);
    expect(inbound.every((d) => d.x === 0)).toBe(true);
    expect(outbound.every((d) => d.x + d.w === DEFAULT_WAREHOUSE.width)).toBe(true);
  });
});

describe('generateWarehouse – bufor przyjęć i naczepy', () => {
  const { layout, locations } = generateWarehouse(DEFAULT_WAREHOUSE);
  const buffer = layout.areas.find((a) => a.kind === 'inboundBuffer')!;
  const bufferBays = Object.values(layout.bays).filter((b) => b.zone === INBOUND_ZONE);

  it('każdy dok PZ ma pas buforowy z 36 miejscami na podłodze', () => {
    const lanes = layout.lanes.filter((l) => l.id.startsWith('buffer-'));
    expect(lanes).toHaveLength(16);
    expect(bufferBays).toHaveLength(16 * 12);
    const spots = Object.values(locations).filter((l) => l.type === 'buffer');
    expect(spots).toHaveLength(16 * 36);
    expect(spots.every((l) => l.beamHeightCm === 0 && l.level === 0)).toBe(true);
  });

  it('miejsca buforowe leżą w strefie bufora, a pas łączy rampę z aleją główną', () => {
    for (const b of bufferBays) {
      expect(b.x >= buffer.x - EPS && b.x + b.w <= buffer.x + buffer.w + EPS, b.id).toBe(true);
      expect(b.y >= buffer.y - EPS && b.y + b.h <= buffer.y + buffer.h + EPS, b.id).toBe(true);
    }
    const lane = layout.lanes.find((l) => l.id === 'buffer-PZ-03')!;
    const dock = layout.docks.find((d) => d.id === 'PZ-03')!;
    expect(lane.y1).toBeCloseTo(dock.y + dock.h / 2);
    expect(Math.min(lane.x1, lane.x2)).toBeCloseTo(dock.x + dock.w);
    expect(layout.bays['PZ-03-001'].accessY).toBeCloseTo(lane.y1);
    expect(locations['PZ-03-001-0-1'].type).toBe('buffer');
  });

  it('naczepa to lokacja doku na cały ładunek, z dojazdem od rampy', () => {
    const trailer = locations['PZ-03'];
    expect(trailer.type).toBe('dock');
    expect(trailer.capacity).toBe(33);
    const lane = layout.lanes.find((l) => l.id === 'buffer-PZ-03')!;
    expect(trailer.access).toMatchObject({ x: Math.min(lane.x1, lane.x2), y: lane.y1 });
  });
});

describe('generateWarehouse – pola odkładcze wysyłek', () => {
  const { layout, locations } = generateWarehouse(DEFAULT_WAREHOUSE);
  const staging = layout.areas.find((a) => a.id === 'staging')!;
  const buffer = layout.areas.find((a) => a.id === 'outbound-buffer')!;
  const bufferBays = Object.values(layout.bays).filter((b) => b.zone === OUTBOUND_BUFFER_ZONE);
  const fieldBays = Object.values(layout.bays).filter((b) => b.zone === OUTBOUND_ZONE);
  const graph = buildLayoutGraph(layout);

  it('każdy dok WZ ma pole z 36 miejscami na podłodze (jedna naczepa i zapas), w strefie pól odkładczych', () => {
    expect(layout.lanes.filter((l) => l.id.startsWith('staging-'))).toHaveLength(24);
    expect(layout.lanes.filter((l) => l.id.startsWith('staging-')).every((l) => l.singleTrack)).toBe(true);
    expect(fieldBays).toHaveLength(24 * 12);
    const spots = Object.values(locations).filter((l) => l.type === 'staging' && l.zone === OUTBOUND_ZONE);
    expect(spots).toHaveLength(24 * 36);
    for (const b of fieldBays) {
      expect(b.x >= staging.x - EPS && b.x + b.w <= staging.x + staging.w + EPS, b.id).toBe(true);
      expect(b.y >= staging.y - EPS && b.y + b.h <= staging.y + staging.h + EPS, b.id).toBe(true);
    }
  });

  it('pas pola łączy aleję główną z rampą, gniazdo 1 jest przy rampie', () => {
    const lane = layout.lanes.find((l) => l.id === 'staging-WZ-05')!;
    const dock = layout.docks.find((d) => d.id === 'WZ-05')!;
    expect(lane.y1).toBeCloseTo(dock.y + dock.h / 2);
    expect(Math.max(lane.x1, lane.x2)).toBeCloseTo(dock.x);
    expect(Math.min(lane.x1, lane.x2)).toBeCloseTo(176.1); // aleja przeładunkowa
    expect(layout.bays['WZ-05-001'].x).toBeGreaterThan(layout.bays['WZ-05-003'].x);
    expect(locations['WZ-05-001-0-1'].type).toBe('staging');
  });

  it('bufor wysyłkowy: 24 pola po 36 miejsc, pas przelotowy od prawej alei głównej do alei przeładunkowej, w swojej strefie', () => {
    const lanes = layout.lanes.filter((l) => l.id.startsWith('obuffer-'));
    expect(lanes).toHaveLength(24);
    for (const l of lanes) {
      expect(l.singleTrack).toBe(true);
      expect(Math.min(l.x1, l.x2)).toBeCloseTo(152.2);
      expect(Math.max(l.x1, l.x2)).toBeCloseTo(176.1);
    }
    expect(Object.values(locations).filter((l) => l.type === 'staging' && l.zone === OUTBOUND_BUFFER_ZONE)).toHaveLength(24 * 36);
    // Pole WB-n na przedłużeniu pasa bramy WZ-n.
    const wb = layout.lanes.find((l) => l.id === 'obuffer-WB-05')!;
    expect(wb.y1).toBeCloseTo(layout.lanes.find((l) => l.id === 'staging-WZ-05')!.y1);
    for (const b of bufferBays) {
      expect(b.x >= buffer.x - EPS && b.x + b.w <= buffer.x + buffer.w + EPS, b.id).toBe(true);
      expect(b.y >= buffer.y - EPS && b.y + b.h <= buffer.y + buffer.h + EPS, b.id).toBe(true);
    }
  });

  it('z bufora da się dojechać do każdej rampy WZ (paleciak przez aleję przeładunkową)', () => {
    for (const n of [1, 9, 24]) {
      const bay = layout.bays[`WB-${String(n).padStart(2, '0')}-003`];
      const from = nodeAtPoint(graph, bay.accessX, bay.accessY)!;
      for (const d of ['WZ-01', 'WZ-12', 'WZ-24']) {
        const a = locations[d].access!;
        const to = nodeAtPoint(graph, a.x, a.y);
        expect(to, d).toBeDefined();
        expect(findPath(graph, from, to!), `WB-${n} → ${d}`).not.toBeNull();
      }
    }
  });

  it('do każdego miejsca na polu da się dojechać z alei głównej', () => {
    // Start z alei głównej przy polach: tor w dół drogi x = 152,2 (prawy pas po stronie zachodniej).
    const start = nodeAtPoint(graph, layout.parking.x, layout.parking.y)!;
    for (const b of [...fieldBays, ...bufferBays].filter((_, i) => i % 7 === 0)) {
      const stop = nodeAtPoint(graph, b.accessX, b.accessY);
      expect(stop, b.id).toBeDefined();
      expect(findPath(graph, start, stop!), b.id).not.toBeNull();
    }
  });
});

describe('generateWarehouse – wysokości i pasy jazdy', () => {
  const { layout, locations } = generateWarehouse(DEFAULT_WAREHOUSE);

  it('belki rosną z poziomem, poziom 5 jest na ok. 9,9 m', () => {
    expect(beamHeights(DEFAULT_WAREHOUSE)).toEqual([0, 205, 400, 595, 790, 985]);
    expect(locations['B-07-023-0-1'].beamHeightCm).toBe(0);
    expect(locations['B-07-023-5-1'].beamHeightCm).toBe(985);
  });

  it('każda aleja robocza ma pas jazdy, który nie przecina regałów', () => {
    // Aleja = końcówka zachodnia, część między regałami, końcówka wschodnia.
    const aisleLanes = layout.lanes.filter((l) => l.kind === 'aisle');
    expect(aisleLanes).toHaveLength(3 * (20 + 20 + 3));
    const bays = Object.values(layout.bays);
    for (const lane of layout.lanes) {
      for (const b of bays) {
        // pas to odcinek zerowej szerokości; sprawdzamy, czy nie przechodzi przez wnętrze gniazda
        const inside = (v: number, a: number, len: number) => v > a + EPS && v < a + len - EPS;
        const hits =
          lane.y1 === lane.y2
            ? inside(lane.y1, b.y, b.h) && Math.min(lane.x1, lane.x2) < b.x + b.w && Math.max(lane.x1, lane.x2) > b.x
            : inside(lane.x1, b.x, b.w) && Math.min(lane.y1, lane.y2) < b.y + b.h && Math.max(lane.y1, lane.y2) > b.y;
        if (hits) throw new Error(`${lane.id} przecina ${b.id}`);
      }
    }
  });

  it('punkt dostępu gniazda leży na pasie jego alei', () => {
    const bay = layout.bays['B-07-023'];
    const lane = layout.lanes.find((l) => l.id === 'aisle-B-07')!;
    expect(bay.accessY).toBe(lane.y1);
    expect(bay.accessX).toBeGreaterThan(lane.x1);
    expect(bay.accessX).toBeLessThan(lane.x2);
    // lewe i prawe gniazdo na tej samej wysokości alei mają wspólny punkt postoju
    expect(layout.bays['B-07-024'].accessX).toBe(bay.accessX);
  });
});

describe('generateWarehouse – mała konfiguracja', () => {
  it('liczy lokacje z parametrów', () => {
    const small: WarehouseConfig = {
      ...DEFAULT_WAREHOUSE,
      blocks: [{ zone: 'B', x: 10, y: 10, aisles: 2, baysPerSide: 3, laneX1: 8, laneX2: 20 }],
      levelMaxHeightsCm: [180, 170],
      docks: [],
      areas: [],
    };
    const { layout, locations } = generateWarehouse(small);
    // 2 aleje × 2 strony × 3 gniazda × 2 poziomy × 3 pozycje + P&D alei 2 (4 miejsca)
    expect(Object.keys(layout.bays)).toHaveLength(13);
    expect(Object.keys(locations)).toHaveLength(76);
  });
});

describe('plac przed halą', () => {
  const { layout } = generateWarehouse(DEFAULT_WAREHOUSE);
  const yard = layout.yard;
  const L = yard.truck.cabM + yard.truck.trailerM;

  it('leży w całości po lewej od hali, z portiernią i 24 stanowiskami parkingu', () => {
    expect(yard.bounds.x + yard.bounds.w).toBeLessThanOrEqual(0);
    expect(yard.parking).toHaveLength(24);
    const inside = (x: number, y: number) =>
      x >= yard.bounds.x && x <= yard.bounds.x + yard.bounds.w && y >= yard.bounds.y && y <= yard.bounds.y + yard.bounds.h;
    for (const p of yard.parking) {
      expect(inside(p.x - L / 2, p.y) && inside(p.x + L / 2, p.y)).toBe(true);
    }
    for (let i = 1; i < yard.parking.length; i++) {
      expect(Math.abs(yard.parking[i].y - yard.parking[i - 1].y)).toBeGreaterThanOrEqual(yard.truck.widthM + 1);
    }
    expect(inside(yard.gate.x, yard.gate.y)).toBe(true);
  });

  it('aleja placu ma dwa pasy: wjazd po prawej (na północ), wyjazd po lewej', () => {
    expect(yard.laneInX).toBeGreaterThan(yard.laneOutX);
    expect(yard.laneInX - yard.laneOutX).toBeGreaterThanOrEqual(3);
    expect(yard.entry.x).toBe(yard.laneInX);
    expect(yard.gate.x).toBe(yard.laneInX);
    expect(yard.exit.x).toBe(yard.laneOutX);
  });

  it('przy każdym doku PZ: TIR stoi tyłem naczepy przy ścianie, a punkt podjazdu jest na placu manewrowym', () => {
    const inbound = layout.docks.filter((d) => d.kind === 'inbound');
    for (const d of inbound) {
      const berth = yard.dockBerth[d.id];
      const approach = yard.dockApproach[d.id];
      expect(berth.y).toBeCloseTo(d.y + d.h / 2);
      // tył naczepy (środek + połowa długości w stronę hali) tuż przy ścianie
      expect(berth.x + L / 2).toBeCloseTo(-0.3);
      expect(Math.cos(berth.heading)).toBeCloseTo(-1); // kabiną od hali
      expect(approach.x).toBeLessThan(berth.x);
      expect(approach.x).toBeGreaterThan(Math.max(yard.laneInX, yard.laneOutX) + 3);
    }
  });

  it('przy każdym doku WZ: TIR tyłem przy prawej ścianie, kabiną na wschód, podjazd przed drogą', () => {
    const outbound = layout.docks.filter((d) => d.kind === 'outbound');
    expect(outbound).toHaveLength(24);
    for (const d of outbound) {
      const berth = yard.dockBerth[d.id];
      const approach = yard.dockApproach[d.id];
      expect(berth.y).toBeCloseTo(d.y + d.h / 2);
      expect(berth.x - L / 2).toBeCloseTo(layout.width + 0.3);
      expect(Math.cos(berth.heading)).toBeCloseTo(1);
      expect(approach.x).toBeGreaterThan(berth.x);
      expect(approach.x).toBeLessThan(yard.serviceRoad.southX - 3);
    }
  });

  it('droga do doków WZ: skrzyżowanie z aleją placu między portiernią a placem, pod halą i wzdłuż prawej ściany', () => {
    const r = yard.serviceRoad;
    expect(r.y).toBeGreaterThan(layout.depth + 3); // pod halą
    expect(r.y).toBeLessThan(yard.gate.y); // portiernia niżej niż skrzyżowanie
    expect(r.eastY).toBeGreaterThan(r.westY); // ruch prawostronny: na wschód dalej od hali
    expect(r.northX).toBeGreaterThan(r.southX);
    expect(r.x).toBeGreaterThan(layout.width + 3);
    const firstWz = Math.min(...layout.docks.filter((d) => d.kind === 'outbound').map((d) => d.y));
    expect(r.topY).toBeLessThan(firstWz);
  });
});
