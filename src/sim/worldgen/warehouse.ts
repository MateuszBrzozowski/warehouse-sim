// Generator hali: z konfiguracji robi gniazda regałów, lokacje, doki, strefy i pasy jazdy.
// Czysta funkcja bez losowości – ta sama konfiguracja daje zawsze ten sam układ.

import { handoverZone, PICK_SUBZONES } from '../wms/pickZones';
import type { Dock, DriveLane, Id, Layout, Location, RackBay, YardLayout } from '../model/types';
import { columnNumber, formatAddress, formatBayId } from './address';
import { aislePitch, type DockLaneConfig, type RackBlockConfig, type WarehouseConfig } from './config';

export interface GeneratedWarehouse {
  layout: Layout;
  locations: Record<Id, Location>;
}

export function generateWarehouse(config: WarehouseConfig): GeneratedWarehouse {
  const bays: Record<Id, RackBay> = {};
  const locations: Record<Id, Location> = {};
  const lanes: DriveLane[] = config.mainLanes.map((l) => ({ ...l, kind: 'main' as const }));

  for (const block of config.blocks) {
    generateBlock(config, block, bays, locations, lanes);
    generateHandovers(config, block, bays, locations, lanes);
  }
  const docks = generateDocks(config);
  for (const dock of docks) {
    generateDockLane(config, dock, bays, locations, lanes);
  }
  generateOutboundBuffer(config, docks, bays, locations, lanes);

  return {
    layout: {
      width: config.width,
      depth: config.depth,
      bays,
      areas: config.areas.map((a) => ({ ...a })),
      docks,
      lanes,
      parking: { ...config.parking },
      dockParking: { ...config.dockParking },
      yard: generateYard(config, docks),
      homes: Object.fromEntries(Object.entries(config.homes).map(([k, v]) => [k, v.map((p) => ({ ...p }))])),
    },
    locations,
  };
}

/** Wysokość belki każdego poziomu: suma (maks. wysokość palety + luz) poziomów poniżej. */
export function beamHeights(c: WarehouseConfig): number[] {
  const heights: number[] = [];
  let h = 0;
  for (const maxHeight of c.levelMaxHeightsCm) {
    heights.push(h);
    h += maxHeight + c.beamClearanceCm;
  }
  return heights;
}

function generateBlock(
  c: WarehouseConfig,
  block: RackBlockConfig,
  bays: Record<Id, RackBay>,
  locations: Record<Id, Location>,
  lanes: DriveLane[],
): void {
  const pitch = aislePitch(c);
  const positionWidth = c.bayWidth / c.positionsPerBay;
  const beams = beamHeights(c);

  for (let a = 0; a < block.aisles; a++) {
    const aisle = a + 1;
    const top = block.y + a * pitch;
    const aisleCenterY = top + c.rackDepth + c.aisleWidth / 2;
    const aisleKey = `${block.zone}-${String(aisle).padStart(2, '0')}`;
    lanes.push({
      id: `aisle-${aisleKey}`,
      kind: 'aisle',
      x1: block.laneX1,
      y1: aisleCenterY,
      x2: block.laneX2,
      y2: aisleCenterY,
      aisleKey,
      // Aleje robocze są jednokierunkowe: nieparzyste w prawo, parzyste w lewo (wężyk kompletacji).
      oneWay: aisle % 2 === 1 ? 1 : -1,
    });

    // Lewa strona (patrząc od przyjęć) to rząd nad aleją, prawa – pod nią.
    const rows = [
      { side: 'left' as const, y: top },
      { side: 'right' as const, y: top + c.rackDepth + c.aisleWidth },
    ];

    for (const row of rows) {
      for (let k = 1; k <= block.baysPerSide; k++) {
        const column = columnNumber(row.side, k);
        const bayAddr = { zone: block.zone, aisle, column };
        const x = block.x + (k - 1) * c.bayWidth;
        const bay: RackBay = {
          id: formatBayId(bayAddr),
          zone: block.zone,
          aisle,
          side: row.side,
          column,
          x,
          y: row.y,
          w: c.bayWidth,
          h: c.rackDepth,
          locationIds: [],
          accessX: x + c.bayWidth / 2,
          accessY: aisleCenterY,
        };

        c.levelMaxHeightsCm.forEach((maxHeightCm, level) => {
          for (let position = 1; position <= c.positionsPerBay; position++) {
            const id = formatAddress({ ...bayAddr, level, position });
            locations[id] = {
              id,
              zone: block.zone,
              aisle,
              column,
              level,
              position,
              type: level === 0 ? 'pick' : 'reserve',
              maxHeightCm,
              maxWeightKg: c.maxWeightKg,
              beamHeightCm: beams[level],
              x: bay.x + (position - 0.5) * positionWidth,
              y: bay.y + bay.h / 2,
              palletIds: [],
              reservedByTaskId: null,
              blocked: false,
            };
            bay.locationIds.push(id);
          }
        });

        bays[bay.id] = bay;
      }
    }
  }
}

/** Plac: stanowiska parkingu, podjazd i pozycja przy rampie dla każdego doku (PZ i WZ), droga do doków WZ. */
function generateYard(c: WarehouseConfig, docks: Dock[]): YardLayout {
  const y = c.yard;
  const length = y.truck.cabM + y.truck.trailerM;
  const parking = Array.from({ length: y.parkingCount }, (_, i) => ({
    x: y.parkingX,
    y: y.parkingFirstY + i * y.parkingPitch,
    heading: Math.PI, // przodem na zachód, od alei placu
  }));
  const dockApproach: YardLayout['dockApproach'] = {};
  const dockBerth: YardLayout['dockBerth'] = {};
  for (const d of docks) {
    const cy = d.y + d.h / 2;
    if (d.kind === 'inbound') {
      // Tył naczepy przy lewej ścianie hali, kabina na zachód (od hali).
      const berth = { x: d.x - y.rampGap - length / 2, y: cy, heading: Math.PI };
      dockBerth[d.id] = berth;
      dockApproach[d.id] = { x: berth.x - y.approachGap, y: cy };
    } else {
      // Tył naczepy przy prawej ścianie, kabina na wschód.
      const berth = { x: d.x + d.w + y.rampGap + length / 2, y: cy, heading: 0 };
      dockBerth[d.id] = berth;
      dockApproach[d.id] = { x: berth.x + y.approachGap, y: cy };
    }
  }
  const road = y.serviceRoad;
  const roadX = c.width + road.offsetX;
  const serviceRoad = {
    y: road.y,
    x: roadX,
    topY: road.topY,
    eastY: road.y + y.laneHalfWidth,
    westY: road.y - y.laneHalfWidth,
    northX: roadX + y.laneHalfWidth,
    southX: roadX - y.laneHalfWidth,
  };
  // Utwardzenie: pas pod halą (od placu przyjęć) i teren przed dokami WZ aż za drogę.
  const edge = roadX + 4 * y.laneHalfWidth;
  const bottom = road.y + 4 * y.laneHalfWidth;
  const yardRight = y.bounds.x + y.bounds.w;
  const aprons = [
    { x: yardRight, y: c.depth, w: edge - yardRight, h: bottom - c.depth },
    { x: c.width, y: 0, w: edge - c.width, h: c.depth },
  ];
  // Ruch prawostronny: jadąc na północ (w górę planu), prawy pas to większe x.
  const laneInX = y.laneX + y.laneHalfWidth;
  const laneOutX = y.laneX - y.laneHalfWidth;
  return {
    bounds: { ...y.bounds },
    entry: { x: laneInX, y: y.entryY },
    exit: { x: laneOutX, y: y.entryY },
    gate: { x: laneInX, y: y.gateY },
    gateBox: { ...y.gateBox },
    laneX: y.laneX,
    laneInX,
    laneOutX,
    parking,
    dockApproach,
    dockBerth,
    serviceRoad,
    aprons,
    truck: { ...y.truck },
  };
}

/** Strefa adresowa bufora przyjęć: "PZ-03-005-0-2" = dok 3, gniazdo 5, pozycja 2. */
export const INBOUND_ZONE = 'PZ';

/** Strefa adresowa pól odkładczych wysyłek: "WZ-03-005-0-2" = dok 3, gniazdo 5, pozycja 2. */
export const OUTBOUND_ZONE = 'WZ';

/** Strefa adresowa bufora wysyłkowego: "WB-07-005-0-2" = pole bufora 7, gniazdo 5, pozycja 2. */
export const OUTBOUND_BUFFER_ZONE = 'WB';

/**
 * Bufor wysyłkowy (3.12): pola bez bramy, na wysokości kolejnych bram WZ (pole WB-n leży na
 * przedłużeniu pasa bramy WZ-n, za aleją przeładunkową). Pas przelotowy, jeden tor – od prawej
 * alei głównej (kompletator od strefy A) do alei przeładunkowej (paleciak w stronę bram).
 */
function generateOutboundBuffer(
  c: WarehouseConfig,
  docks: Dock[],
  bays: Record<Id, RackBay>,
  locations: Record<Id, Location>,
  lanes: DriveLane[],
): void {
  const b = c.outboundBuffer;
  const outbound = docks.filter((d) => d.kind === 'outbound').sort((p, q) => p.number - q.number);
  for (const dock of outbound.slice(0, b.count)) {
    const laneY = dock.y + dock.h / 2;
    const id = `${OUTBOUND_BUFFER_ZONE}-${String(dock.number).padStart(2, '0')}`;
    lanes.push({ id: `obuffer-${id}`, kind: 'main', x1: b.laneX2, y1: laneY, x2: b.throughX, y2: laneY, singleTrack: true });
    floorSpots(c, b, OUTBOUND_BUFFER_ZONE, dock.number, laneY, false, bays, locations);
  }
}

/**
 * Pas na wprost doku: alejka od alei głównej do rampy i miejsca na palety na podłodze
 * po obu stronach (gniazda z jednym poziomem). Przy doku przyjęć to bufor (do tego naczepa
 * jako lokacja na cały ładunek), przy doku wysyłek – pole odkładcze trasy.
 */
function generateDockLane(
  c: WarehouseConfig,
  dock: Dock,
  bays: Record<Id, RackBay>,
  locations: Record<Id, Location>,
  lanes: DriveLane[],
): void {
  const inbound = dock.kind === 'inbound';
  const b = inbound ? c.inboundBuffer : c.outboundStaging;
  const zone = inbound ? INBOUND_ZONE : OUTBOUND_ZONE;
  const laneY = dock.y + dock.h / 2;
  const laneX1 = dock.x + dock.w;
  // Strefa przed dokiem nie jest aleją roboczą (bez rezerwacji alei – aisleKey). Między paletami
  // jest 1,6 m – miejsce na jeden wózek: jeden tor w obie strony, jak szlak jednotorowy
  // (przyjęcia: paleciak kursuje naczepa ↔ bufor, reach truck wjeżdża po paletę i wycofuje;
  // wysyłki: kompletator odstawia paletę i wycofuje, paleciak ładuje naczepę).
  lanes.push(
    inbound
      ? { id: `buffer-${dock.id}`, kind: 'main', x1: laneX1, y1: laneY, x2: b.laneX2, y2: laneY, singleTrack: true }
      : { id: `staging-${dock.id}`, kind: 'main', x1: b.laneX2, y1: laneY, x2: dock.x, y2: laneY, singleTrack: true },
  );

  floorSpots(c, b, zone, dock.number, laneY, inbound, bays, locations);
  // Naczepa stoi za ścianą hali, wózek podjeżdża do krawędzi rampy: przy przyjęciach paleciak
  // zdejmuje z niej palety, przy wysyłkach – ładuje na nią palety z pola trasy.
  locations[dock.id] = {
    id: dock.id,
    zone,
    aisle: dock.number,
    column: 0,
    level: 0,
    position: 0,
    type: 'dock',
    maxHeightCm: b.maxHeightCm,
    maxWeightKg: b.maxWeightKg,
    beamHeightCm: 0,
    x: inbound ? dock.x - 7 : dock.x + dock.w + 7,
    y: laneY,
    palletIds: [],
    capacity: c.inboundBuffer.trailerCapacity,
    access: inbound ? { x: laneX1, y: laneY, heading: Math.PI } : { x: dock.x, y: laneY, heading: 0 },
    reservedByTaskId: null,
    blocked: false,
  };
}

/** Miejsca na palety na podłodze po obu stronach pasa (gniazda z jednym poziomem): bufor przyjęć, pole przed bramą, bufor wysyłkowy. */
function floorSpots(
  c: WarehouseConfig,
  b: DockLaneConfig,
  zone: string,
  number: number,
  laneY: number,
  inbound: boolean,
  bays: Record<Id, RackBay>,
  locations: Record<Id, Location>,
): void {
  const positionWidth = b.bayWidth / c.positionsPerBay;
  const rows = [
    { side: 'left' as const, y: laneY - c.dockPitch / 2 },
    { side: 'right' as const, y: laneY + c.dockPitch / 2 - b.spotDepth },
  ];
  for (const row of rows) {
    for (let k = 1; k <= b.baysPerSide; k++) {
      const column = columnNumber(row.side, k);
      const bayAddr = { zone, aisle: number, column };
      // Gniazdo 1 przy rampie: przy przyjęciach w prawo od ściany, przy wysyłkach w lewo.
      const x = inbound ? b.x + (k - 1) * b.bayWidth : b.x - k * b.bayWidth;
      const bay: RackBay = {
        id: formatBayId(bayAddr),
        zone,
        aisle: number,
        side: row.side,
        column,
        x,
        y: row.y,
        w: b.bayWidth,
        h: b.spotDepth,
        locationIds: [],
        accessX: x + b.bayWidth / 2,
        accessY: laneY,
      };
      for (let position = 1; position <= c.positionsPerBay; position++) {
        const id = formatAddress({ ...bayAddr, level: 0, position });
        locations[id] = {
          id,
          zone,
          aisle: number,
          column,
          level: 0,
          position,
          type: inbound ? 'buffer' : 'staging',
          maxHeightCm: b.maxHeightCm,
          maxWeightKg: b.maxWeightKg,
          beamHeightCm: 0,
          x: x + (position - 0.5) * positionWidth,
          y: row.y + b.spotDepth / 2,
          palletIds: [],
          reservedByTaskId: null,
          blocked: false,
        };
        bay.locationIds.push(id);
      }
      bays[bay.id] = bay;
    }
  }
}

function generateDocks(c: WarehouseConfig): Dock[] {
  const docks: Dock[] = [];
  for (const row of c.docks) {
    const prefix = row.kind === 'inbound' ? 'PZ' : 'WZ';
    for (let i = 0; i < row.count; i++) {
      const number = i + 1;
      docks.push({
        id: `${prefix}-${String(number).padStart(2, '0')}`,
        kind: row.kind,
        number,
        x: row.wall === 'left' ? 0 : c.width - c.dockSize.depth,
        y: row.yStart + i * c.dockPitch + (c.dockPitch - c.dockSize.width) / 2,
        w: c.dockSize.depth,
        h: c.dockSize.width,
      });
    }
  }
  return docks;
}

/** Miejsca P&D na jednym czole regału: 2 rzędy (wzdłuż alei) × 2 kolumny (w głąb, ku regałowi). */
const HANDOVER_ROWS = 2;
const HANDOVER_COLS = 2;
/** Koniec zatoczki P&D (punkt postoju wózka) od osi alei poprzecznej (m). */
const HANDOVER_STUB_M = 2.2;

/**
 * Stanowiska przekazania palet (P&D) na wejściu do każdej podstrefy kompletacji poza pierwszą.
 * Każde ma zatoczkę: krótki ślepy wjazd (jeden tor) z alei przy czole regału między ostatnią
 * aleją poprzedniej podstrefy a pierwszą nowej – po tej stronie bloku, po której kończy się
 * wężyk poprzedniej podstrefy (aleje nieparzyste jadą na wschód, parzyste na zachód), więc
 * następna podstrefa zaczyna się wjazdem z tej samej alei. W B granice są po alejach
 * nieparzystych (P&D przy alei poprzecznej), w A po 5 alej – na przemian przy alei głównej
 * (od strony pól wysyłek) i poprzecznej. Wózek skręca w zatoczkę z dowolnego pasa, odkłada albo
 * podejmuje paletę i wycofuje się na aleję – nie staje na jezdni i nie zawraca, a w zatoczce
 * jest naraz jeden wózek.
 */
function generateHandovers(
  c: WarehouseConfig,
  block: WarehouseConfig['blocks'][number],
  bays: Record<Id, RackBay>,
  locations: Record<Id, Location>,
  lanes: DriveLane[],
): void {
  const pitch = aislePitch(c);
  for (const sub of PICK_SUBZONES) {
    if (sub.zone !== block.zone || sub.from <= 1 || sub.from > block.aisles) continue;
    const last = sub.from - 1; // ostatnia aleja poprzedniej podstrefy
    // Nieparzysta aleja kończy się na wschodzie: zatoczka z alei po wschodniej stronie bloku
    // w stronę regałów (na zachód); parzysta – z alei zachodniej na wschód.
    const east = last % 2 === 1;
    const crossX = east ? block.laneX2 : block.laneX1;
    const dir = east ? -1 : 1;
    const heading = dir > 0 ? 0 : Math.PI;
    const zone = handoverZone(block.zone);
    const top = block.y + (last - 1) * pitch;
    const faceY = top + 2 * c.rackDepth + c.aisleWidth + c.flue / 2; // środek podwójnego rzędu last|last+1
    const bayAddr = { zone, aisle: sub.from, column: 1 };
    const spotW = 1.2; // paleta EUR wzdłuż osi x (w głąb)
    const spotH = 0.9; // 0,8 m bokiem + luz
    const w = HANDOVER_COLS * spotW + 0.1;
    const h = HANDOVER_ROWS * spotH;
    const stopX = crossX + dir * HANDOVER_STUB_M;
    const xNear = stopX + dir * 0.75; // palety tuż przed wózkiem stojącym na końcu zatoczki (widły nad nimi)
    const xFar = xNear + dir * (HANDOVER_COLS - 1) * (spotW + 0.1);
    lanes.push({ id: `handover-${zone}-${sub.from}`, kind: 'main', x1: stopX, y1: faceY, x2: crossX, y2: faceY, singleTrack: true });
    const bay: RackBay = {
      id: formatBayId(bayAddr),
      zone,
      aisle: sub.from,
      side: 'right',
      column: 1,
      x: Math.min(xNear, xFar) - spotW / 2 - 0.05,
      y: faceY - h / 2,
      w,
      h,
      locationIds: [],
      accessX: stopX,
      accessY: faceY,
      accessHeading: heading,
    };
    let position = 1;
    for (let col = 0; col < HANDOVER_COLS; col++) {
      for (let row = 0; row < HANDOVER_ROWS; row++) {
        const id = formatAddress({ ...bayAddr, level: 0, position });
        locations[id] = {
          id,
          zone,
          aisle: sub.from,
          column: 1,
          level: 0,
          position,
          type: 'handover',
          maxHeightCm: 300,
          maxWeightKg: 1500,
          beamHeightCm: 0,
          x: xNear + dir * col * (spotW + 0.1),
          y: bay.y + (row + 0.5) * spotH,
          palletIds: [],
          reservedByTaskId: null,
          blocked: false,
          access: { x: stopX, y: faceY, heading },
        };
        bay.locationIds.push(id);
        position++;
      }
    }
    bays[bay.id] = bay;
  }
}
