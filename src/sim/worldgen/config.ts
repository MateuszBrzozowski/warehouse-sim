// Parametry hali. Wszystkie liczby są przybliżone i służą do kalibracji
// (DESIGN.md, „Startowy magazyn”). Jednostki: metry, centymetry, kilogramy.

import type { Area, EquipmentType, Rect, TruckSize } from '../model/types';

/**
 * Blok regałów jednej strefy. Aleje biegną poziomo (wzdłuż przepływu,
 * od przyjęć po lewej do wysyłek po prawej), kolejne aleje leżą jedna pod drugą.
 */
export interface RackBlockConfig {
  zone: string;
  x: number; // lewy górny róg bloku
  y: number;
  aisles: number;
  baysPerSide: number; // gniazd po każdej stronie alei
  // Pas jazdy w każdej alei biegnie od lewego do prawego pasa głównego.
  laneX1: number;
  laneX2: number;
}

/** Pas główny (odcinek poziomy lub pionowy). */
export interface MainLaneConfig {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Ograniczenie prędkości (m/s), gdy inne niż na alei głównej. */
  speedMps?: number;
}

export interface DockRowConfig {
  kind: 'inbound' | 'outbound';
  wall: 'left' | 'right';
  count: number;
  yStart: number;
}

/**
 * Pas przy doku: alejka od rampy do alei głównej, z miejscami na palety
 * na podłodze po obu stronach (bufor przyjęć albo pole odkładcze wysyłek).
 */
export interface DockLaneConfig {
  x: number; // krawędź gniazda najbliższego rampie (przyjęcia: lewa, wysyłki: prawa)
  laneX2: number; // drugi koniec pasa: aleja główna
  baysPerSide: number;
  bayWidth: number; // 3 palety EUR bokiem 800 mm + odstępy
  spotDepth: number; // paleta EUR wzdłuż 1200 mm
  maxHeightCm: number;
  maxWeightKg: number;
}

export interface InboundBufferConfig extends DockLaneConfig {
  trailerCapacity: number; // naczepa 13,6 m mieści 33 palety EUR
}

/** Bufor wysyłkowy: pasy jak pola przed bramami, ale przelotowe (laneX2 ↔ throughX) i bez bramy. */
export interface OutboundBufferConfig extends DockLaneConfig {
  throughX: number; // drugi koniec pasa: aleja przeładunkowa
  count: number; // ile pól (pasy na wysokości kolejnych bram WZ)
}

/** Plac przed halą: parametry, z których generator liczy stanowiska i podjazdy pod doki. */
export interface YardConfig {
  bounds: Rect;
  laneX: number; // oś alei placu
  laneHalfWidth: number; // odległość osi pasa od osi alei
  entryY: number; // wjazd i wyjazd z drogi (poza placem)
  gateY: number; // stanowisko przy portierni na pasie wjazdowym
  gateBox: Rect;
  parkingX: number; // środek TIR-a na stanowisku
  parkingFirstY: number;
  parkingPitch: number;
  parkingCount: number;
  approachGap: number; // ile metrów przed rampą TIR ustawia się do cofania
  rampGap: number; // odstęp tyłu naczepy od ściany
  /** Droga do doków WZ: oś pod halą (y), odległość osi od prawej ściany i koniec u góry. */
  serviceRoad: { y: number; offsetX: number; topY: number };
  truck: TruckSize;
}

export interface WarehouseConfig {
  width: number;
  depth: number;
  bayWidth: number; // gniazdo: belka 2,7 m + słup
  rackDepth: number; // głębokość regału pod paletę EUR wsuniętą 1200 mm
  aisleWidth: number; // aleja robocza reach trucka
  flue: number; // szczelina między regałami ustawionymi plecami do siebie
  positionsPerBay: number;
  levelMaxHeightsCm: number[]; // indeks = poziom; 0 = kompletacja
  beamClearanceCm: number; // belka + luz nad paletą, zanim zaczyna się kolejny poziom
  maxWeightKg: number;
  mainLanes: MainLaneConfig[];
  parking: { x: number; y: number };
  dockParking: { x: number; y: number };
  /** Postoje wózków; liczba miejsc = liczba wózków danego typu na starcie. */
  homes: Partial<Record<EquipmentType, { x: number; y: number; heading?: number }[]>>;
  inboundBuffer: InboundBufferConfig;
  outboundStaging: DockLaneConfig;
  outboundBuffer: OutboundBufferConfig;
  yard: YardConfig;
  blocks: RackBlockConfig[];
  docks: DockRowConfig[];
  dockPitch: number;
  dockSize: { depth: number; width: number };
  areas: Area[];
}

/** Odległość między kolejnymi alejami w bloku. */
export function aislePitch(c: WarehouseConfig): number {
  return 2 * c.rackDepth + c.aisleWidth + c.flue;
}

/** Wspólny parking KP i RT w lewym dolnym rogu, przy biurze: pas wzdłuż (y) i stanowiska po obu stronach. */
const PARKING_ROW_Y = 129;
/**
 * Stanowiska wózków kompletacyjnych: 26 co 2 m (KP ma 1 m szerokości), ślepe odgałęzienia w górę
 * od pasa parkingu. Od 3.12 miejsca na flotę pod ×4 (26 KP); przy mniejszym ruchu część stoi pusta.
 */
const ORDER_PICKER_STALLS = Array.from({ length: 26 }, (_, i) => 28 + i * 2);
const ORDER_PICKER_STALL_Y = 123;
/**
 * Stanowiska reach trucków (z ładowaniem): 13 co 4 m, ślepe odgałęzienia w dół od pasa parkingu,
 * naprzeciw co drugiego stanowiska KP (wspólne skrzyżowanie – bliższe niż 1,6 m skleiłyby się w jedno).
 */
const REACH_TRUCK_STALLS = Array.from({ length: 13 }, (_, i) => 28 + i * 4);
const REACH_TRUCK_STALL_Y = 135;

/** Aleja przeładunkowa (oś x): między buforem wysyłkowym (WB) a polami przed bramami (WZ). */
const TRANSFER_X = 176.1;
/** Koniec stanowisk paleciaków wysyłek (przy polach przed bramami). */
const PT_WZ_X = 195;

// Układ startowy (199,4 × 140 m; od 3.12 bufor wysyłkowy W1 – hala szersza o 21,4 m):
//   x:   0–3 doki PZ | 4–21 bufor przyjęć (pasy przed dokami), nad nim kwarantanna, pod nim postój PT
//        | 31–104 strefa B | aleja poprzeczna | 114–147 strefa A | 157–174 bufor wysyłkowy (WB)
//        | aleja przeładunkowa (x 176,1) | 179–195 pola przed bramami (WZ) | 196–199 doki WZ
//   y:   7–115 bloki regałów | 121–137 dolny pas, ściana na y = 140:
//        biuro (lewy dolny róg) | parking KP i RT | strefa C (91–147, prawa krawędź jak u A) | zwroty (prawy dolny róg)
//   pasy główne: y = 4 (górny), y = 117,5 (dolny), x = 25,8 (lewy), x = 108,6 (poprzeczny),
//   x = 152,2 (prawy, aż do strefy C), x = 86,2 (lewy koniec alei strefy C), y = 129 (pas parkingu)
//   Między czołem regałów a osią alei głównej jest 5 m (lewa strona B, oba boki alei poprzecznej,
//   prawa strona A): miejsce na stanowiska przekazania palet (P&D) i swobodny przejazd.
export const DEFAULT_WAREHOUSE: WarehouseConfig = {
  width: 199.4,
  depth: 140,
  bayWidth: 2.8,
  rackDepth: 1.1,
  aisleWidth: 3.0,
  flue: 0.2,
  positionsPerBay: 3,
  levelMaxHeightsCm: [180, 170, 170, 170, 170, 150],
  beamClearanceCm: 25,
  maxWeightKg: 1000,
  blocks: [
    { zone: 'B', x: 30.8, y: 7, aisles: 20, baysPerSide: 26, laneX1: 25.8, laneX2: 108.6 },
    { zone: 'A', x: 113.6, y: 7, aisles: 20, baysPerSide: 12, laneX1: 108.6, laneX2: 152.2 },
    { zone: 'C', x: 91.2, y: 121, aisles: 3, baysPerSide: 20, laneX1: 86.2, laneX2: 152.2 },
  ],
  // Pasy główne: górny i dolny wzdłuż bloków, lewy przy buforze (aż do parkingu),
  // aleja poprzeczna między B i A, prawy przy buforze wysyłkowym (aż do ostatniej alei C), lewy dojazd do C,
  // aleja przeładunkowa między buforem a polami przed bramami (górny i dolny pas sięgają do niej).
  mainLanes: [
    { id: 'main-top', x1: 25.8, y1: 4, x2: TRANSFER_X, y2: 4 },
    { id: 'main-bottom', x1: 25.8, y1: 117.5, x2: TRANSFER_X, y2: 117.5 },
    // Aleja przeładunkowa: ruch jak między regałami (3.12, zasada użytkownika) – wolniej niż aleja główna.
    { id: 'main-transfer', x1: TRANSFER_X, y1: 4, x2: TRANSFER_X, y2: 117.5, speedMps: 1.8 },
    { id: 'main-left', x1: 25.8, y1: 4, x2: 25.8, y2: PARKING_ROW_Y },
    { id: 'main-cross', x1: 108.6, y1: 4, x2: 108.6, y2: 117.5 },
    { id: 'main-right', x1: 152.2, y1: 4, x2: 152.2, y2: 137 },
    { id: 'main-c', x1: 86.2, y1: 117.5, x2: 86.2, y2: 137 },
    // Parking KP i RT: pas od lewej alei głównej do łącznika z dolną (pętla – dwa wjazdy),
    // KP na ślepych odgałęzieniach w górę, RT w dół.
    { id: 'parking-row', x1: 25.8, y1: PARKING_ROW_Y, x2: 80, y2: PARKING_ROW_Y },
    { id: 'parking-link', x1: 80, y1: 117.5, x2: 80, y2: PARKING_ROW_Y },
    ...ORDER_PICKER_STALLS.map((x, i) => ({ id: `kp-${i + 1}`, x1: x, y1: PARKING_ROW_Y, x2: x, y2: ORDER_PICKER_STALL_Y })),
    ...REACH_TRUCK_STALLS.map((x, i) => ({ id: `rt-${i + 1}`, x1: x, y1: PARKING_ROW_Y, x2: x, y2: REACH_TRUCK_STALL_Y })),
    // Postój paleciaków pod buforem, przy ścianie z rampami: trzy stanowiska w lewo od alei głównej.
    { id: 'pt-stall-1', x1: 25.8, y1: 96.5, x2: 7, y2: 96.5 },
    { id: 'pt-stall-2', x1: 25.8, y1: 99, x2: 7, y2: 99 },
    { id: 'pt-stall-5', x1: 25.8, y1: 101.5, x2: 7, y2: 101.5 },
    // Postój paleciaków wysyłek pod polami przed bramami (lustro postoju przy przyjęciach): w prawo od alei
    // przeładunkowej. Ostatnie 1,9 m nad dolną aleją główną (bliżej skleiłoby się z jej skrzyżowaniem).
    { id: 'pt-stall-3', x1: TRANSFER_X, y1: 110.8, x2: PT_WZ_X, y2: 110.8 },
    { id: 'pt-stall-4', x1: TRANSFER_X, y1: 113.2, x2: PT_WZ_X, y2: 113.2 },
    { id: 'pt-stall-6', x1: TRANSFER_X, y1: 115.6, x2: PT_WZ_X, y2: 115.6 },
  ],
  parking: { x: REACH_TRUCK_STALLS[0], y: REACH_TRUCK_STALL_Y },
  dockParking: { x: 7, y: 96.5 },
  // Każdy wózek ma własne stanowisko na końcu ślepego odgałęzienia – poza trasami przejazdu.
  homes: {
    reachTruck: REACH_TRUCK_STALLS.map((x) => ({ x, y: REACH_TRUCK_STALL_Y, heading: Math.PI / 2 })),
    // Stanowiska: dwa przy PZ, dwa przy WZ, przy większej flocie po jednym więcej. Numery nadaje
    // worldgen/world.ts: najpierw PZ (rozładunek), potem WZ (załadunek) – przy 6 PT: 01–03 i 04–06.
    palletTruck: [
      { x: 7, y: 96.5, heading: Math.PI },
      { x: 7, y: 99, heading: Math.PI },
      { x: PT_WZ_X, y: 110.8, heading: 0 },
      { x: PT_WZ_X, y: 113.2, heading: 0 },
      { x: 7, y: 101.5, heading: Math.PI },
      { x: PT_WZ_X, y: 115.6, heading: 0 },
    ],
    orderPicker: ORDER_PICKER_STALLS.map((x) => ({ x, y: ORDER_PICKER_STALL_Y, heading: -Math.PI / 2 })),
  },
  // Jeden wjazd do magazynu: z drogi od dołu, portiernia pod linią dolnej ściany hali, za nią
  // skrzyżowanie (y 150): w górę aleja placu przyjęć – parking na 24 TIR-y po zachodniej stronie,
  // plac manewrowy przed dokami PZ; w prawo droga pod halą i w górę wzdłuż prawej ściany
  // do podjazdów pod doki WZ (bez parkingu). Ta sama droga z powrotem do portierni.
  yard: {
    bounds: { x: -105, y: 0, w: 104, h: 168 },
    laneX: -45,
    laneHalfWidth: 1.75,
    entryY: 182,
    gateY: 163,
    gateBox: { x: -58, y: 158, w: 9, h: 9 },
    parkingX: -62,
    // 24 stanowiska (od 3.12; wcześniej 12 od y 40): od y 14 (nad nimi napis) do 152 (budka portierni od y 158).
    parkingFirstY: 14,
    parkingPitch: 6,
    parkingCount: 24,
    approachGap: 18,
    rampGap: 0.3,
    serviceRoad: { y: 150, offsetX: 45, topY: 6 },
    truck: { cabM: 2.7, trailerM: 13.6, widthM: 2.55 }, // ciągnik widoczny przed naczepą: kabina 2,4 m + szczelina
  },
  inboundBuffer: {
    x: 4.5,
    laneX2: 25.8,
    baysPerSide: 6, // 36 miejsc: jeden ładunek (do 33 palet) i mały zapas
    bayWidth: 2.7,
    spotDepth: 1.2,
    maxHeightCm: 300,
    maxWeightKg: 1500,
    trailerCapacity: 33,
  },
  // Pole odkładcze przed każdą bramą WZ – lustro bufora przyjęć: pas od alei przeładunkowej (x 176,1)
  // do rampy, 6 gniazd po 3 palety na stronę (36 miejsc: jedna naczepa i mały zapas), jeden tor.
  outboundStaging: {
    x: 194.9,
    laneX2: TRANSFER_X,
    baysPerSide: 6,
    bayWidth: 2.7,
    spotDepth: 1.2,
    maxHeightCm: 300,
    maxWeightKg: 1500,
  },
  // Bufor wysyłkowy (W1, 3.12): 24 pola po 36 miejsc na wysokości pól przed bramami, między prawą
  // aleją główną (x 152,2) a aleją przeładunkową – pas przelotowy, jeden tor: kompletator wjeżdża
  // od strefy A, paleciak od alei przeładunkowej. Pole nie ma własnej bramy.
  outboundBuffer: {
    x: 173.5,
    laneX2: 152.2,
    throughX: TRANSFER_X,
    count: 24,
    baysPerSide: 6,
    bayWidth: 2.7,
    spotDepth: 1.2,
    maxHeightCm: 300,
    maxWeightKg: 1500,
  },
  docks: [
    { kind: 'inbound', wall: 'left', count: 16, yStart: 29 },
    { kind: 'outbound', wall: 'right', count: 24, yStart: 13 },
  ],
  dockPitch: 4,
  dockSize: { depth: 3, width: 3.5 },
  areas: [
    // Bufor na wysokości doków PZ (y 29–93): każdy dok ma w nim swój pas buforowy.
    { id: 'inbound-buffer', kind: 'inboundBuffer', label: 'Bufor przyjęć', x: 4, y: 27, w: 17.2, h: 68 },
    { id: 'pallet-truck-parking', kind: 'charging', label: 'Postój PT', x: 4, y: 95.4, w: 8, h: 7.2 },
    { id: 'pallet-truck-parking-wz', kind: 'charging', label: 'Postój PT', x: 190, y: 110.2, w: 8, h: 6.4 },
    // Kwarantanna w lewym górnym rogu, nad buforem przyjęć, dosunięta do górnej i lewej ściany.
    { id: 'quarantine', kind: 'quarantine', label: 'Kwarantanna', x: 0, y: 0, w: 22, h: 26 },
    { id: 'outbound-buffer', kind: 'staging', label: 'Bufor wysyłek', x: 156.8, y: 11, w: 17.2, h: 99, labelAt: 0.4 },
    { id: 'staging', kind: 'staging', label: 'Pola wysyłek', x: 178.2, y: 11, w: 17.2, h: 99, labelAt: 0.6 },
    // Parking przy biurze: KP nad pasem parkingu, RT (z ładowaniem) pod nim.
    { id: 'order-picker-parking', kind: 'charging', label: 'Postój KP', x: 27, y: 121.5, w: 52, h: 5 },
    { id: 'charging', kind: 'charging', label: 'Postój RT', x: 26.8, y: 132, w: 50.4, h: 6.5 },
    // Zwroty i palety puste: cały prawy dolny róg, pod buforem i polami wysyłek, na prawo od strefy C.
    { id: 'returns', kind: 'returns', label: 'Zwroty i palety puste', x: 155, y: 119, w: 44.4, h: 21 },
    // Biuro i socjal w lewym dolnym rogu, dosunięte do lewej i dolnej ściany (wejście z zewnątrz).
    { id: 'office', kind: 'office', label: 'Biuro i socjal', x: 0, y: 103, w: 23, h: 37 },
  ],
};
