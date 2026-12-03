// Plac przed halą: TIR wjeżdża z drogi, rejestruje się na portierni, czeka na parkingu
// albo od razu jedzie pod dok, cofa do rampy, a po dokumentach PZ odjeżdża.
//
// Do portierni jest kolejka: rejestruje się jeden TIR naraz. Portiernia wpuszcza, gdy jest wolny
// dok albo stanowisko parkingu; TIR wczesny zostawia miejsce dla wcześniejszych awizacji, które
// zaraz przyjadą (dopiero gdy one zajęłyby wszystko, jedzie na parking zewnętrzny).
//
// Doki przydziela dyspozytor placu. W trybie automatycznym: najpierw punktualni, potem
// bardzo spóźnieni (każda grupa według przyjazdu), zwykle pod pierwszy wolny dok, czasem
// pod inny. W trybie ręcznym TIR-y czekają na parkingu, aż gracz wskaże dok. Gracz może
// też wskazać dok w trybie automatycznym i otwierać lub zamykać doki.
//
// TIR jeździ po placu po prostych odcinkach (bez grafu wózków), tym samym planem ruchu
// w czasie co wózki. Kolizji TIR–TIR na placu na razie nie pilnujemy.
//
// TIR wysyłkowy (trasa do sklepów) jest awizowany na godzinę przed cut-off, a przyjeżdża
// wcześniej, na czas albo spóźniony – przez tę samą portiernię (wspólna kolejka). Za portiernią
// skręca w prawo, drogą pod halą i wzdłuż prawej ściany jedzie pod dok trasy i cofa do rampy.
// Bez wolnego doku WZ czeka na parkingu placu przyjęć albo na parkingu zewnętrznym (szczegóły
// przy moveOutboundTrucks). Odjeżdża, gdy WMS (systems/outbound.ts) zamknie trasę – tą samą
// drogą z powrotem przez portiernię.

import type { ChangeTracker, System } from '../engine';
import type { GateMode, Id, InboundAppointment, MotionPhase, Pose, Route, SimTime, WorldState, YardTruck } from '../model/types';
import { truckPlate } from '../plates';
import { bookDemurrage } from '../economy/ledger';
import { polylineDrive, sampleMotion } from '../movement/motion';
import type { Rng } from '../rng';
import { bufferSpots, dockTruck } from './inbound';
import { OUTBOUND_TRUCK_BEFORE_CUTOFF_S } from '../worldgen/orders';
import { OUTBOUND_BUFFER_ZONE, OUTBOUND_ZONE } from '../worldgen/warehouse';
import { fieldIdOf, fieldSpots, parseFieldId } from '../wms/picking';

/** Awizowany przyjazd TIR-a trasy: tyle przed cut-off (faktyczny przyjazd – Route.truckEta). */
export { OUTBOUND_TRUCK_BEFORE_CUTOFF_S };

/**
 * Stanowiska parkingu na placu trzymane dla punktualnych: TIR trasy, który przyjechał dużo
 * wcześniej (ponad EARLY_SECONDS przed awizacją), staje tylko na wolnym miejscu poza rezerwą.
 */
export const OUTBOUND_PARKING_RESERVE = 2;

/**
 * Parking na placu dla automatu dzielony 50/50 (3.12.2026): połowa stanowisk dla dostaw,
 * połowa dla TIR-ów tras. Gracz (portier „wszyscy na parking”, ręczne decyzje) bierze dowolne.
 */
export function parkingShare(world: WorldState): number {
  return Math.floor(world.layout.yard.parking.length / 2);
}

/** Spóźniony TIR traci kolejkę na swoim doku tyle po początku okna (serie dostaw). */
export const DOCK_TURN_LOST_S = 3600;

/** Rejestracja na portierni: dokumenty, awizo, numer doku. */
export const REGISTRATION_SECONDS = 120;
/** Krótka kontrola, gdy wezwany TIR wraca z parkingu zewnętrznego. */
export const RECHECK_SECONDS = 30;
/** Kto przyjechał ponad tyle przed oknem, jest „wczesny” i ustępuje miejsca awizacjom przed nim. */
export const EARLY_SECONDS = 30 * 60;
/**
 * Ile mniej więcej TIR zajmuje dok lub stanowisko (czekanie, rozładunek, kontrola, PZ).
 * Wczesny TIR rezerwuje miejsca dla wcześniejszych awizacji, które przyjadą w tym czasie –
 * późniejsze zastaną go już po rozładunku.
 */
export const OCCUPANCY_SECONDS = 90 * 60;
/** Dojazd z parkingu zewnętrznego po wezwaniu (s): od–do. */
export const RETURN_SECONDS: [number, number] = [600, 900];
/** Kto przyjechał ponad godzinę po początku okna, czeka na końcu kolejki. */
export const VERY_LATE_SECONDS = 3600;
/** Jak często automat podstawia pod inny wolny dok niż pierwszy (dawna zasada, przed seriami dostaw). */
export const RANDOM_DOCK_SHARE = 0.25;

/** Odstęp między TIR-ami w kolejce do portierni (zestaw ok. 16,5 m + odstęp). */
export const GATE_QUEUE_GAP_M = 20;

/** Pełna naczepa 13,6 m – tyle miejsca w buforze liczy portiernia, wpuszczając TIR-a pod dok. */
const FULL_TRAILER_PALLETS = 33;

const DRIVE_MPS = 5; // ok. 18 km/h na placu
const REVERSE_MPS = 1.5;
const TURN_SECONDS = 3;

export type CommandResult = { ok: true } | { ok: false; reason: string };

export function createYardSystem(): System {
  const warned = new Set<Id>();
  return (world, ctx) => {
    const list = Object.values(world.appointments).sort((a, b) => a.eta - b.eta || (a.id < b.id ? -1 : 1));
    // Gracz zmienił tryb portiera: TIR-y czekające przy szlabanie na decyzję obsłuży nowy tryb.
    if (gateModeOf(world) !== 'manual') releaseRegistered(world);

    for (const a of list) if (a.status === 'planned' && !a.truck && world.time >= a.eta) spawnTruck(world, a);
    advanceGateQueue(world);

    for (const a of list) {
      const truck = a.truck;
      if (!truck) continue;
      finishMotion(truck, world.time);

      if (truck.stage === 'arriving' && !truck.motion) {
        truck.stage = 'gate';
        truck.stageUntil = world.time + (truck.called ? RECHECK_SECONDS : REGISTRATION_SECONDS);
      } else if (truck.stage === 'gate' && truck.registeredAt == null && world.time >= (truck.stageUntil ?? 0)) {
        truck.stageUntil = null;
        a.status = 'yard';
        if (a.arrivedAt === null) a.arrivedAt = world.time;
        const mode = gateModeOf(world);
        if (mode !== 'auto') {
          gateDecision(world, a.id, truck, mode, ctx.changes, warned);
        } else if (truck.called || admissible(world, a)) {
          truck.stage = 'waiting';
        } else {
          sendAway(world, truck);
          const early = a.slotStart - world.time;
          const ahead = earlierExpected(world, a).length;
          const why =
            early > EARLY_SECONDS && ahead > 0
              ? `przyjechał ${(early / 3600).toFixed(1).replace('.', ',')} h przed oknem, a miejsca przy dokach i na parkingu są potrzebne dla ${ahead} wcześniejszych awizacji`
              : 'na placu nie ma miejsca';
          noticeOnce(ctx.changes, warned, `${a.id}-ext`, `TIR ${a.id} (${a.carrier}) ${why} – czeka na parkingu zewnętrznym na wezwanie.`);
        }
      } else if (truck.stage === 'toExternal' && !truck.motion) {
        truck.stage = 'external';
        truck.externalSince = world.time;
      } else if (truck.stage === 'returning' && world.time >= (truck.stageUntil ?? 0)) {
        spawnTruck(world, a);
        a.truck!.called = true;
        advanceGateQueue(world);
      } else if (truck.stage === 'toParking' && !truck.motion) {
        truck.stage = 'parked';
      } else if (truck.stage === 'toDock' && !truck.motion) {
        truck.stage = 'docked';
        const trailer = a.dockId ? world.locations[a.dockId] : undefined;
        if (trailer) dockTruck(world, a, trailer, ctx.rng, ctx.changes);
      } else if (truck.stage === 'docked' && a.status === 'checked' && a.departAt !== null && world.time >= a.departAt) {
        a.status = 'closed';
        const hours = bookDemurrage(world, a.slotStart, a.arrivedAt);
        if (hours > 0) ctx.changes.notice(`Przestój TIR-a ${truckPlate(world.seed, a.id)} (${a.id}): ${hours} h ponad czas wolny – kara od przewoźnika.`);
        startLeaving(world, a, truck);
      } else if (truck.stage === 'leaving' && !truck.motion) {
        truck.stage = 'gone';
      }
    }

    if (world.dispatchMode === 'auto') {
      dispatch(world, ctx.rng);
      // Z parkingu zewnętrznego wzywa automat portiera; w pozostałych trybach – gracz.
      if (gateModeOf(world) === 'auto') autoCall(world);
    }

    // Kto nie dostał doku, jedzie na parking (albo czeka przy portierni, gdy parking pełny).
    for (const a of list) {
      const truck = a.truck;
      if (!truck || truck.stage !== 'waiting') continue;
      const spot = freeParkingSpot(world);
      if (spot === null) {
        noticeOnce(ctx.changes, warned, `${a.id}-full`, `TIR ${a.id} czeka przy portierni – parking jest pełny.`);
        continue;
      }
      truck.parkingSpot = spot;
      truck.stage = 'toParking';
      const p = world.layout.yard.parking[spot];
      truck.motion = { phases: [polylineDrive([pose(truck), { x: world.layout.yard.laneInX, y: p.y }, p], world.time, DRIVE_MPS, { turnSeconds: TURN_SECONDS })] };
      const series = a.plannedDockId ? seriesWaitReason(world, a) : null;
      const why =
        world.dispatchMode === 'manual'
          ? 'czeka na parkingu na przydział doku.'
          : series
            ? series
            : freeDocks(world).length > 0
            ? `czeka na parkingu – bufory przy wolnych dokach nie zmieszczą jeszcze ${truckPallets(a)} palet (reach trucki rozwożą poprzednie dostawy).`
            : 'czeka na parkingu – brak wolnego doku.';
      noticeOnce(ctx.changes, warned, a.id, `TIR ${a.id} (${a.carrier}) ${why}`);
    }

    for (const a of list) if (a.truck?.motion) updatePose(a.truck, world.time);
    moveOutboundTrucks(world, ctx.changes, warned);
  };
}

/** Dlaczego TIR serii czeka na parkingu (komunikat dla gracza). */
function seriesWaitReason(world: WorldState, a: InboundAppointment): string {
  const d = seriesDockOf(world, a);
  if (!d) return 'czeka na parkingu – wszystkie doki przyjęć są zamknięte.';
  const t = dockTurns(world).get(d);
  if (t && t.id !== a.id) return `czeka na parkingu na dok ${d} – kolejka ma jeszcze ${t.id} (seria ${t.series ?? '?'}).`;
  return `czeka na parkingu – dok ${d} jest jeszcze zajęty.`;
}

// --- TIR-y tras (wysyłka) ---
//
// TIR trasy przyjeżdża o truckEta (wcześniej, na czas albo spóźniony) i rejestruje się na
// portierni. Po rejestracji: dok trasy, jeśli już go ma; inaczej wolny dok WZ (także przed
// puszczeniem fali – TIR czeka pod rampą na palety); gdy wszystkie doki WZ są zajęte – parking
// na placu (wspólny z przyjęciami; wczesny zostawia OUTBOUND_PARKING_RESERVE miejsc dla
// punktualnych), a gdy i tam nie ma miejsca – parking zewnętrzny. Z parkingu i z zewnątrz
// TIR jedzie pod dok, gdy dyspozytor tras (systems/outbound.ts) przydzieli trasie dok.

/** Awizowany przyjazd TIR-a trasy (godzina przed cut-off). */
export function plannedTruckArrival(route: Route): SimTime {
  return route.cutoff - OUTBOUND_TRUCK_BEFORE_CUTOFF_S;
}

/** Faktyczny przyjazd TIR-a trasy pod portiernię. */
export function truckEtaOf(route: Route): SimTime {
  return route.truckEta ?? plannedTruckArrival(route);
}

/** Czy TIR trasy przyjechał dużo wcześniej niż awizacja (ustępuje miejsca punktualnym). */
function routeTruckEarly(route: Route, at: SimTime): boolean {
  return plannedTruckArrival(route) - at > EARLY_SECONDS;
}

/** Czy TIR trasy czeka na dok: stoi na parkingu (albo tam jedzie) lub czeka na parkingu zewnętrznym. */
export function routeTruckWaiting(route: Route): boolean {
  const s = route.truck?.stage;
  return s === 'toParking' || s === 'parked' || s === 'toExternal' || s === 'external';
}

/** Trasa trzyma swoje pole odkładcze (przed bramą albo w buforze), dopóki go nie oddała po załadunku. */
export function holdsField(r: Route): boolean {
  return r.status !== 'departed' && !!r.fieldId && !r.fieldReleased;
}

/**
 * Wolne pola odkładcze dla nowej trasy (3.12): najpierw pola przed bramami (krótki załadunek),
 * od najniższego numeru, potem bufor wysyłkowy. Pole przed zamkniętą bramą nie jest dawane.
 */
export function freeOutboundFields(world: WorldState): Id[] {
  const held = new Set(Object.values(world.routes).flatMap((r) => (holdsField(r) ? [r.fieldId!] : [])));
  const outbound = world.layout.docks.filter((d) => d.kind === 'outbound').sort((a, b) => a.number - b.number);
  const gate = outbound.filter((d) => !world.closedDocks.includes(d.id)).map((d) => fieldIdOf(OUTBOUND_ZONE, d.number));
  const buffer = outbound.map((d) => fieldIdOf(OUTBOUND_BUFFER_ZONE, d.number)).filter((id) => fieldSpots(world, id).length > 0);
  return [...gate, ...buffer].filter((id) => !held.has(id));
}

/**
 * Bramy WZ wolne dla TIR-a: otwarte i bez trasy, której TIR stoi pod nią albo do niej jedzie
 * (trasa ma bramę od przydziału do odjazdu). Pole przed bramą może należeć do innej trasy.
 */
export function freeOutboundDocks(world: WorldState): Id[] {
  const busy = new Set(Object.values(world.routes).flatMap((r) => (r.status !== 'departed' && r.dockId ? [r.dockId] : [])));
  return world.layout.docks
    .filter((d) => d.kind === 'outbound' && !busy.has(d.id) && !world.closedDocks.includes(d.id))
    .sort((a, b) => a.number - b.number)
    .map((d) => d.id);
}

/**
 * Brama dla TIR-a trasy (automat): trasa z polem przed bramą WZ-n czeka na bramę WZ-n – nie bierze
 * cudzej, żeby nie wozić palet przez pół hali (3.12, zasada gracza; gracz w trybie ręcznym może
 * podstawić pod dowolną). Gdy ta brama jest zamknięta – najbliższa wolna. Trasa z buforu WB-n:
 * najpierw WZ-n (na jej wysokości), potem najbliższa wolna. Trasa bez pola – najniższy numer.
 */
export function chooseOutboundDock(world: WorldState, route: Route): Id | null {
  const free = freeOutboundDocks(world);
  if (free.length === 0) return null;
  if (!route.fieldId) return free[0];
  const field = parseFieldId(route.fieldId);
  if (!field.buffer && !world.closedDocks.includes(route.fieldId)) return free.includes(route.fieldId) ? route.fieldId : null;
  const numberOf = (id: Id) => world.layout.docks.find((d) => d.id === id)?.number ?? 0;
  return [...free].sort((a, b) => Math.abs(numberOf(a) - field.number) - Math.abs(numberOf(b) - field.number) || numberOf(a) - numberOf(b))[0];
}

function moveOutboundTrucks(world: WorldState, changes: ChangeTracker, warned: Set<Id>): void {
  const routes = Object.values(world.routes).sort((a, b) => a.cutoff - b.cutoff || (a.id < b.id ? -1 : 1));
  let spawned = false;
  for (const r of routes) {
    if (!r.truck && r.status !== 'departed' && world.time >= truckEtaOf(r)) {
      r.truck = newTruck(world);
      spawned = true;
    }
  }
  if (spawned) advanceGateQueue(world);
  for (const r of routes) {
    const truck = r.truck;
    if (!truck) continue;
    finishMotion(truck, world.time);
    if (truck.stage === 'arriving' && !truck.motion) {
      truck.stage = 'gate';
      truck.stageUntil = world.time + (truck.called ? RECHECK_SECONDS : REGISTRATION_SECONDS);
    } else if (truck.stage === 'gate' && truck.registeredAt == null && world.time >= (truck.stageUntil ?? 0)) {
      truck.stageUntil = null;
      if (r.truckArrivedAt == null) r.truckArrivedAt = world.time;
      const mode = gateModeOf(world);
      // Wezwany z zewnątrz pod przydzielony dok jedzie od razu (po to go wezwano).
      if (mode === 'auto' || (truck.called && r.dockId)) admitRouteTruck(world, r, changes, warned);
      else gateDecision(world, r.id, truck, mode, changes, warned);
      advanceGateQueue(world);
    } else if (truck.stage === 'toParking' && !truck.motion) {
      truck.stage = 'parked';
    } else if (truck.stage === 'parked' && world.dispatchMode === 'auto' && takeDoor(world, r)) {
      sendToOutboundDock(world, r);
    } else if (truck.stage === 'toExternal' && !truck.motion) {
      truck.stage = 'external';
      truck.externalSince = world.time;
    } else if (truck.stage === 'external' && world.dispatchMode === 'auto' && takeDoor(world, r)) {
      recall(world, truck, r.id);
    } else if (truck.stage === 'returning' && world.time >= (truck.stageUntil ?? 0)) {
      r.truck = { ...newTruck(world), called: true };
      advanceGateQueue(world);
    } else if (truck.stage === 'toDock' && !truck.motion) {
      truck.stage = 'docked';
      r.dockedAt ??= world.time;
    } else if (truck.stage === 'leaving' && !truck.motion) {
      truck.stage = 'gone';
    }
    if (r.truck?.motion) updatePose(r.truck, world.time);
  }
}

/** Trasa ma bramę dla swojego TIR-a: już ją ma albo dostaje teraz wolną (chooseOutboundDock). */
function takeDoor(world: WorldState, r: Route): boolean {
  r.dockId ??= chooseOutboundDock(world, r);
  return !!r.dockId;
}

/** Po rejestracji: pod dok trasy (albo wolny dok WZ), inaczej parking na placu, a gdy pełny – parking zewnętrzny. */
function admitRouteTruck(world: WorldState, r: Route, changes: ChangeTracker, warned: Set<Id>): void {
  const truck = r.truck!;
  if (takeDoor(world, r)) {
    sendToOutboundDock(world, r);
    return;
  }
  const early = routeTruckEarly(r, r.truckArrivedAt ?? world.time);
  // Automat: TIR-y tras mają połowę parkingu (druga dla dostaw); wczesny zostawia w niej rezerwę dla punktualnych.
  const freeSpots = Math.min(freeParkingCount(world), parkingShare(world) - routeParkingUsed(world));
  const spot = freeSpots > 0 ? freeParkingSpot(world) : null;
  if (spot !== null && (truck.called || !early || freeSpots > OUTBOUND_PARKING_RESERVE)) {
    truck.parkingSpot = spot;
    truck.stage = 'toParking';
    const p = world.layout.yard.parking[spot];
    truck.motion = { phases: [polylineDrive([pose(truck), { x: world.layout.yard.laneInX, y: p.y }, p], world.time, DRIVE_MPS, { turnSeconds: TURN_SECONDS })] };
    noticeOnce(changes, warned, `${r.id}-park`, `TIR trasy ${r.id} (${r.name}) czeka na parkingu – wszystkie bramy WZ są zajęte.`);
    return;
  }
  sendAway(world, truck);
  const why = early && spot !== null ? `przyjechał ${hoursEarly(r, world.time)} h przed awizacją, a wolne miejsca na parkingu są dla punktualnych` : 'doki WZ i parking są zajęte';
  noticeOnce(changes, warned, `${r.id}-ext`, `TIR trasy ${r.id} (${r.name}) ${why} – czeka na parkingu zewnętrznym, wezwiemy go pod dok.`);
}

function hoursEarly(r: Route, at: SimTime): string {
  return ((plannedTruckArrival(r) - at) / 3600).toFixed(1).replace('.', ',');
}

/** Pod dok trasy: z portierni (albo z parkingu na placu) na skrzyżowanie, w prawo pod halą, w górę wzdłuż prawej ściany, tyłem pod rampę. */
function sendToOutboundDock(world: WorldState, route: Route): void {
  const truck = route.truck!;
  const y = world.layout.yard;
  const r = y.serviceRoad;
  const berth = y.dockBerth[route.dockId!];
  const approach = y.dockApproach[route.dockId!];
  const phases: MotionPhase[] = [];
  let t = world.time;
  let start: { x: number; y: number } = pose(truck);
  const fromParking = truck.stage === 'parked';
  if (fromParking) {
    // Z parkingu tyłem na aleję placu, potem pasem wyjazdowym w dół do skrzyżowania.
    const out = polylineDrive([pose(truck), { x: y.laneInX, y: truck.y }], t, REVERSE_MPS, { reverse: true });
    phases.push(out);
    t = out.end;
    start = { x: y.laneInX, y: truck.y };
  }
  // Lustro podjazdu pod dok PZ: z boku, zawrócenie kabiną od hali i cofanie prosto do rampy.
  const swing = { x: berth.x + 2, y: berth.y + 10 };
  const toRoad = fromParking ? [start, { x: y.laneOutX, y: start.y }, { x: y.laneOutX, y: r.eastY }] : [start, { x: y.laneInX, y: r.eastY }];
  const forward = polylineDrive([...toRoad, { x: r.northX, y: r.eastY }, { x: r.northX, y: swing.y }, swing, approach], t, DRIVE_MPS, {
    turnSeconds: TURN_SECONDS,
  });
  phases.push(forward);
  phases.push(polylineDrive([approach, berth], forward.end, REVERSE_MPS, { reverse: true, turnSeconds: TURN_SECONDS }));
  truck.motion = { phases };
  truck.stage = 'toDock';
  truck.parkingSpot = null;
}

/** Odjazd TIR-a trasy: spod rampy na podjazd, w dół wzdłuż prawej ściany, pod halą do alei placu i przez portiernię. */
export function sendOutboundTruckAway(world: WorldState, route: Route): void {
  const truck = route.truck;
  if (!truck || truck.stage !== 'docked') return;
  const y = world.layout.yard;
  const r = y.serviceRoad;
  const approach = y.dockApproach[route.dockId!];
  const pull = polylineDrive([pose(truck), approach], world.time, DRIVE_MPS);
  const away = polylineDrive(
    [approach, { x: r.southX, y: approach.y }, { x: r.southX, y: r.westY }, { x: y.laneOutX, y: r.westY }, { x: y.laneOutX, y: y.gate.y + 10 }, y.exit],
    pull.end,
    DRIVE_MPS,
    { turnSeconds: TURN_SECONDS },
  );
  truck.motion = { phases: [pull, away] };
  truck.stage = 'leaving';
  truck.stageUntil = pull.end;
}

function noticeOnce(changes: ChangeTracker, warned: Set<Id>, key: string, text: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  changes.notice(text);
}

function pose(t: YardTruck): Pose {
  return { x: t.x, y: t.y, heading: t.heading };
}

function updatePose(t: YardTruck, time: SimTime): void {
  if (!t.motion) return;
  const s = sampleMotion(t.motion, time);
  t.x = s.x;
  t.y = s.y;
  t.heading = s.heading;
}

/** Zamyka zakończony plan ruchu i zapisuje pozycję końcową. */
function finishMotion(t: YardTruck, time: SimTime): void {
  if (!t.motion) return;
  const phases = t.motion.phases;
  if (time < phases[phases.length - 1].end) return;
  updatePose(t, Infinity);
  t.motion = null;
}

/** TIR zjeżdża z drogi i staje w kolejce do portierni (na pasie wjazdowym, za poprzednimi). */
function spawnTruck(world: WorldState, a: InboundAppointment): void {
  a.truck = newTruck(world);
}

function newTruck(world: WorldState): YardTruck {
  const y = world.layout.yard;
  return {
    stage: 'gateQueue',
    motion: null,
    x: y.entry.x,
    y: y.entry.y,
    heading: -Math.PI / 2,
    parkingSpot: null,
    stageUntil: null,
    queuedAt: world.time,
  };
}

/** Wszystkie TIR-y przy portierni i na placu: dostawy i trasy (wspólna kolejka do portierni). */
function gateTrucks(world: WorldState): { id: Id; t: YardTruck }[] {
  const out: { id: Id; t: YardTruck }[] = [];
  for (const a of Object.values(world.appointments)) if (a.truck) out.push({ id: a.id, t: a.truck });
  for (const r of Object.values(world.routes)) if (r.truck) out.push({ id: r.id, t: r.truck });
  return out;
}

/**
 * Kolejka do portierni: rejestruje się jeden TIR naraz. Gdy portiernia jest wolna, pierwszy
 * z kolejki podjeżdża do okienka; pozostali stoją jeden za drugim na pasie wjazdowym
 * (ostatni nawet na drodze) i podjeżdżają, gdy kolejka się przesuwa.
 */
function advanceGateQueue(world: WorldState): void {
  const trucks = gateTrucks(world);
  const gateBusy = trucks.some(({ t }) => t.stage === 'arriving' || t.stage === 'gate');
  const queue = trucks
    .filter(({ t }) => t.stage === 'gateQueue')
    .sort((p, q) => (p.t.queuedAt ?? 0) - (q.t.queuedAt ?? 0) || (p.id < q.id ? -1 : 1));
  const y = world.layout.yard;
  queue.forEach(({ t }, i) => {
    updatePose(t, world.time);
    if (i === 0 && !gateBusy) {
      t.stage = 'arriving';
      t.motion = { phases: [polylineDrive([pose(t), y.gate], world.time, DRIVE_MPS)] };
      return;
    }
    // Miejsce w kolejce: k-ty za okienkiem portierni (gdy portiernia wolna, pierwszy już do niej jedzie).
    const k = gateBusy ? i + 1 : i;
    const spot = { x: y.gate.x, y: y.gate.y + k * GATE_QUEUE_GAP_M };
    const end = t.motion?.phases[t.motion.phases.length - 1];
    const target = end?.points?.[end.points.length - 1] ?? { x: t.x, y: t.y };
    if (Math.hypot(target.x - spot.x, target.y - spot.y) < 0.5) return;
    if (Math.hypot(t.x - spot.x, t.y - spot.y) < 0.5) {
      t.motion = null;
      return;
    }
    t.motion = { phases: [polylineDrive([pose(t), spot], world.time, DRIVE_MPS)] };
  });
}

/** TIR jest jeszcze poza placem (nie dojechał, rejestruje się albo czeka na parkingu zewnętrznym). */
function notOnYard(a: InboundAppointment): boolean {
  const s = a.truck?.stage;
  return a.status === 'planned' || s === 'gateQueue' || s === 'arriving' || s === 'gate' || s === 'toExternal' || s === 'external' || s === 'returning';
}

/** Czy TIR przyjechał wcześnie: do jego okna zostało ponad pół godziny. */
function isEarly(world: WorldState, a: InboundAppointment): boolean {
  return a.slotStart - world.time > EARLY_SECONDS;
}

/**
 * Wcześniejsze awizacje, dla których wczesny TIR musi zostawić miejsce: okno przed jego oknem,
 * przyjadą, zanim on zwolni miejsce (w ciągu OCCUPANCY_SECONDS), i nie ma ich jeszcze na placu.
 */
function earlierExpected(world: WorldState, a: InboundAppointment, alsoOnYard = false): InboundAppointment[] {
  if (!isEarly(world, a)) return [];
  const horizon = Math.min(a.slotStart, world.time + OCCUPANCY_SECONDS);
  const waitingOnYard = (x: InboundAppointment) => x.truck?.stage === 'waiting' || x.truck?.stage === 'parked';
  return Object.values(world.appointments).filter(
    (x) => x.id !== a.id && x.slotStart < a.slotStart && x.slotStart <= horizon && (notOnYard(x) || (alsoOnYard && waitingOnYard(x))),
  );
}

/**
 * Wolne miejsca na placu teraz: wolne doki (gdy dyspozytorem jest automat) i wolne stanowiska
 * parkingu, pomniejszone o TIR-y, które już po nie jadą (przy portierni po rejestracji, wezwani).
 */
function freeSpaces(world: WorldState): number {
  // Parking jest wspólny: liczą się też TIR-y tras, które na nim stoją.
  let parkingUsed = Object.values(world.routes).filter((r) => r.truck?.stage === 'toParking' || r.truck?.stage === 'parked').length;
  let claims = 0;
  for (const x of Object.values(world.appointments)) {
    const s = x.truck?.stage;
    if (s === 'toParking' || s === 'parked') parkingUsed++;
    else if (s === 'waiting' || s === 'returning' || (x.truck?.called && (s === 'gateQueue' || s === 'arriving' || s === 'gate'))) claims++;
  }
  // Dok liczy się jako miejsce, gdy jego bufor przyjmie pełną naczepę.
  const docks = world.dispatchMode === 'auto' ? readyDocks(world, FULL_TRAILER_PALLETS).length : 0;
  return docks + world.layout.yard.parking.length - parkingUsed - claims;
}

/**
 * Czy portiernia wpuszcza TIR-a na plac. Wystarczy wolne miejsce (dok albo parking) – także dla
 * TIR-a, który przyjechał wcześnie. Wczesny musi jednak zostawić miejsce dla wcześniejszych
 * awizacji, które przyjadą, zanim on zwolni swoje. Dopiero gdy one zajęłyby wszystkie doki
 * i stanowiska parkingu, wczesny jedzie na parking zewnętrzny.
 */
function admissible(world: WorldState, a: InboundAppointment): boolean {
  if (a.plannedDockId) {
    // Serie dostaw: wjeżdża, gdy może od razu pod swój dok albo ma miejsce w połowie parkingu dla dostaw.
    if (world.dispatchMode === 'auto' && dockFor(world, a, dockTurns(world))) return true;
    return inboundParkingUsed(world) < parkingShare(world);
  }
  return freeSpaces(world) - earlierExpected(world, a).length >= 1;
}

/** Stanowiska parkingu zajęte (albo już obiecane) przez dostawy: stoją, jadą tam, czekają po rejestracji, wezwane. */
function inboundParkingUsed(world: WorldState): number {
  let used = 0;
  for (const x of Object.values(world.appointments)) {
    const s = x.truck?.stage;
    if (s === 'toParking' || s === 'parked' || s === 'waiting' || s === 'returning' || (x.truck?.called && (s === 'gateQueue' || s === 'arriving' || s === 'gate'))) used++;
  }
  return used;
}

/** Stanowiska parkingu zajęte przez TIR-y tras. */
function routeParkingUsed(world: WorldState): number {
  return Object.values(world.routes).filter((r) => r.truck?.stage === 'toParking' || r.truck?.stage === 'parked').length;
}

// --- serie dostaw (3.12.2026) ---

/** Dok serii TIR-a; gdy zamknięty – najbliższy otwarty sąsiad (najpierw wyższy numer). */
export function seriesDockOf(world: WorldState, a: InboundAppointment): Id | null {
  if (!a.plannedDockId) return null;
  const docks = world.layout.docks.filter((d) => d.kind === 'inbound').sort((x, y) => x.number - y.number);
  const i = docks.findIndex((d) => d.id === a.plannedDockId);
  if (i < 0) return null;
  for (let step = 0; step < docks.length; step++) {
    for (const j of step === 0 ? [i] : [i + step, i - step]) {
      const d = docks[j];
      if (d && !world.closedDocks.includes(d.id)) return d.id;
    }
  }
  return null;
}

/** TIR stracił kolejkę: nie stanął jeszcze pod rampą, a od początku okna minęła godzina. */
export function lostDockTurn(world: WorldState, a: InboundAppointment): boolean {
  return a.dockId === null && world.time > a.slotStart + DOCK_TURN_LOST_S;
}

/**
 * Kolejka na dokach: dla każdego doku awizacja, która ma teraz na nim kolejkę – najwcześniejsza
 * (według okna) z tego doku, która jeszcze nie była pod rampą i nie straciła kolejki.
 */
export function dockTurns(world: WorldState): Map<Id, InboundAppointment> {
  const turns = new Map<Id, InboundAppointment>();
  const list = Object.values(world.appointments)
    .filter((x) => x.plannedDockId && x.dockId === null && x.status !== 'closed' && !lostDockTurn(world, x))
    .sort((x, y) => x.slotStart - y.slotStart || (x.id < y.id ? -1 : 1));
  for (const x of list) {
    const d = seriesDockOf(world, x);
    if (d && !turns.has(d)) turns.set(d, x);
  }
  return turns;
}

/**
 * Dok, pod który automat może teraz podstawić TIR-a: swój (gdy ma na nim kolejkę i dok jest
 * wolny) albo – gdy stracił kolejkę – pierwszy wolny dok, na którego kolejkowego nie ma jeszcze na placu.
 */
function dockFor(world: WorldState, a: InboundAppointment, turns: Map<Id, InboundAppointment>): Id | null {
  const free = freeDocks(world);
  if (!lostDockTurn(world, a)) {
    const d = seriesDockOf(world, a);
    return d && turns.get(d)?.id === a.id && free.includes(d) ? d : null;
  }
  return free.find((d) => { const t = turns.get(d); return !t || notOnYard(t); }) ?? null;
}

/** Odesłanie z portierni: zawrócenie przy bramie i wyjazd pasem wyjazdowym na drogę. */
function sendAway(world: WorldState, truck: YardTruck): void {
  const y = world.layout.yard;
  const turnY = y.gate.y - 15;
  truck.motion = {
    phases: [
      polylineDrive([pose(truck), { x: y.laneInX, y: turnY }, { x: y.laneOutX, y: turnY }, y.exit], world.time, DRIVE_MPS, {
        turnSeconds: TURN_SECONDS,
      }),
    ],
  };
  truck.stage = 'toExternal';
}

/** Wezwanie z parkingu zewnętrznego: TIR wróci za 10–15 min. */
function recall(world: WorldState, truck: YardTruck, appointmentId: Id): void {
  const digits = Number(appointmentId.replace(/\D/g, '')) || 0;
  const [min, max] = RETURN_SECONDS;
  truck.stage = 'returning';
  truck.stageUntil = world.time + min + ((digits * 97) % (max - min + 1));
  truck.externalSince = null;
}

/** Automat wzywa z parkingu zewnętrznego jednego TIR-a na krok: w kolejności okna, gdy jest pora i miejsce. */
function autoCall(world: WorldState): void {
  const waiting = Object.values(world.appointments)
    .filter((a) => a.truck?.stage === 'external')
    .sort((a, b) => a.slotStart - b.slotStart || (a.id < b.id ? -1 : 1));
  for (const a of waiting) {
    if (!admissible(world, a)) continue;
    recall(world, a.truck!, a.id);
    return;
  }
}

/** Zajęte stanowiska parkingu na placu: TIR-y dostaw i tras (parking jest wspólny). */
function takenParking(world: WorldState): Set<number> {
  const taken = new Set<number>();
  for (const { t } of gateTrucks(world)) if ((t.stage === 'toParking' || t.stage === 'parked') && t.parkingSpot !== null) taken.add(t.parkingSpot);
  return taken;
}

function freeParkingSpot(world: WorldState): number | null {
  const taken = takenParking(world);
  for (let i = 0; i < world.layout.yard.parking.length; i++) if (!taken.has(i)) return i;
  return null;
}

function freeParkingCount(world: WorldState): number {
  return world.layout.yard.parking.length - takenParking(world).size;
}

/** Czy dok jest zajęty: TIR jedzie pod niego, stoi przy rampie albo dopiero od niej odjeżdża. */
function dockTaken(world: WorldState, dockId: Id): boolean {
  return Object.values(world.appointments).some((a) => {
    if (a.dockId !== dockId || !a.truck) return false;
    const s = a.truck.stage;
    return s === 'toDock' || s === 'docked' || (s === 'leaving' && world.time < (a.truck.stageUntil ?? 0));
  });
}

/** Wolne doki przyjęć: otwarte, bez TIR-a i z pustą naczepą, po kolei. */
export function freeDocks(world: WorldState): Id[] {
  return world.layout.docks
    .filter((d) => d.kind === 'inbound')
    .sort((a, b) => a.number - b.number)
    .map((d) => d.id)
    .filter((id) => !world.closedDocks.includes(id) && !dockTaken(world, id) && (world.locations[id]?.palletIds.length ?? 0) === 0);
}

/** Wolne miejsca w buforze przy doku: bez palety, bez rezerwacji, niezablokowane. */
export function bufferRoom(world: WorldState, dockId: Id): number {
  const trailer = world.locations[dockId];
  if (!trailer) return 0;
  return bufferSpots(world, trailer.aisle).filter((l) => l.palletIds.length === 0 && !l.reservedByTaskId && !l.blocked).length;
}

/** Ile palet wiezie TIR (z awiza). */
export function truckPallets(a: InboundAppointment): number {
  return a.expected.reduce((s, e) => s + e.pallets, 0);
}

/**
 * Doki gotowe na ładunek: wolne i z miejscem w buforze na wszystkie palety. Bufor mieści
 * jeden ładunek, więc kolejny TIR podjeżdża, gdy reach trucki rozwiozą większość
 * poprzedniego – nie stoi pod rampą z towarem, którego nie ma gdzie zdjąć.
 */
export function readyDocks(world: WorldState, pallets: number): Id[] {
  return freeDocks(world).filter((id) => bufferRoom(world, id) >= pallets);
}

/** Wybór automatu: zwykle pierwszy wolny dok, czasem losowy inny. */
export function chooseDock(rng: Rng, free: Id[]): Id {
  if (free.length > 1 && rng.chance(RANDOM_DOCK_SHARE)) return free[rng.int(1, free.length - 1)];
  return free[0];
}

/** Kolejka po rejestracji: najpierw punktualni, potem bardzo spóźnieni; w grupie według przyjazdu. */
function queue(world: WorldState): InboundAppointment[] {
  const late = (a: InboundAppointment) => (a.arrivedAt ?? 0) - a.slotStart > VERY_LATE_SECONDS;
  return Object.values(world.appointments)
    .filter((a) => a.status === 'yard' && (a.truck?.stage === 'waiting' || a.truck?.stage === 'parked'))
    .sort((a, b) => Number(late(a)) - Number(late(b)) || (a.arrivedAt ?? 0) - (b.arrivedAt ?? 0) || (a.id < b.id ? -1 : 1));
}

/**
 * Automat podstawia TIR-y pod wolne doki według kolejki. Wczesny TIR dostaje dok tylko wtedy,
 * gdy po nim zostanie dość wolnych doków dla wcześniejszych awizacji, które zaraz przyjadą;
 * inaczej czeka na parkingu (punktualni nie mogą stać przez niego na placu). Dok dostaje
 * tylko wtedy, gdy w buforze przy nim zmieszczą się wszystkie jego palety.
 */
function dispatch(world: WorldState, rng: Rng): void {
  const turns = dockTurns(world);
  for (const a of queue(world)) {
    if (a.plannedDockId) {
      // Serie dostaw: pod swój dok po poprzedniku z tego doku, bez czekania na pusty bufor
      // (rozładunek i tak ruszy dopiero po rozlokowaniu poprzedniej dostawy – inbound.ts).
      const d = dockFor(world, a, turns);
      if (d) sendToDock(world, a, d);
      continue;
    }
    const free = readyDocks(world, truckPallets(a));
    if (free.length === 0) continue;
    // Doki potrzebne są też wcześniejszym, którzy już czekają na placu (przyjechali po nim).
    if (free.length - earlierExpected(world, a, true).length < 1) continue;
    sendToDock(world, a, chooseDock(rng, free));
  }
}

/** Trasa pod dok: aleją placu, na plac manewrowy (ustawienie do cofania), tyłem do rampy. */
function sendToDock(world: WorldState, a: InboundAppointment, dockId: Id): void {
  const truck = a.truck!;
  const y = world.layout.yard;
  const berth = y.dockBerth[dockId];
  const approach = y.dockApproach[dockId];
  const phases: MotionPhase[] = [];
  let t = world.time;
  const here = pose(truck);

  // Z parkingu najpierw tyłem na pas wjazdowy alei placu.
  if (truck.stage === 'parked') {
    const out = polylineDrive([here, { x: y.laneInX, y: here.y }], t, REVERSE_MPS, { reverse: true });
    phases.push(out);
    t = out.end;
  }
  const start = truck.stage === 'parked' ? { x: y.laneInX, y: here.y } : here;
  // Podjazd z boku, zawrócenie kabiną od hali i cofanie prosto do rampy.
  const swing = { x: berth.x - 2, y: berth.y + 10 };
  const forward = polylineDrive([start, { x: y.laneInX, y: swing.y }, swing, approach], t, DRIVE_MPS, { turnSeconds: TURN_SECONDS });
  phases.push(forward);
  const back = polylineDrive([approach, berth], forward.end, REVERSE_MPS, { reverse: true, turnSeconds: TURN_SECONDS });
  phases.push(back);

  truck.motion = { phases };
  truck.stage = 'toDock';
  truck.parkingSpot = null;
  a.dockId = dockId;
}

/** Odjazd: spod rampy na plac manewrowy (wtedy dok się zwalnia), potem aleją placu na drogę. */
function startLeaving(world: WorldState, a: InboundAppointment, truck: YardTruck): void {
  const y = world.layout.yard;
  const approach = y.dockApproach[a.dockId!];
  const pull = polylineDrive([pose(truck), approach], world.time, DRIVE_MPS);
  const away = polylineDrive([approach, { x: y.laneOutX, y: approach.y }, { x: y.laneOutX, y: y.gate.y + 10 }, y.exit], pull.end, DRIVE_MPS, {
    turnSeconds: TURN_SECONDS,
  });
  truck.motion = { phases: [pull, away] };
  truck.stage = 'leaving';
  truck.stageUntil = pull.end;
}

// --- portiernia w rękach gracza (etap 10a) ---

export function gateModeOf(world: WorldState): GateMode {
  return world.gateMode ?? 'auto';
}

/**
 * Decyzja po rejestracji, gdy portier nie jest automatem. „Ręcznie” – TIR stoi przy szlabanie
 * (kolejka za nim też), aż gracz wskaże dok, parking albo parking zewnętrzny. „Wszyscy na
 * parking” – na wolne stanowisko, a gdy parking pełny, na zewnętrzny. „Nikogo nie wpuszczaj” –
 * na parking zewnętrzny; wezwany przez gracza wraca jednak na parking (po to go wezwał).
 */
function gateDecision(world: WorldState, id: Id, truck: YardTruck, mode: GateMode, changes: ChangeTracker, warned: Set<Id>): void {
  const plate = truckPlate(world.seed, id);
  if (mode === 'manual') {
    truck.registeredAt = world.time;
    changes.notice(`TIR ${plate} zarejestrowany – czeka przy portierni na Twoją decyzję (zakładka „Plac”).`);
    return;
  }
  if (mode === 'turnAway' && !truck.called) {
    sendAway(world, truck);
    return;
  }
  const spot = freeParkingSpot(world);
  if (spot !== null) {
    sendToParking(world, truck, spot);
    return;
  }
  sendAway(world, truck);
  noticeOnce(changes, warned, `${id}-ext`, `Parking pełny – portier odesłał TIR ${plate} na parking zewnętrzny.`);
}

/** Tryb portiera zmieniony z „ręcznie”: TIR-y czekające przy szlabanie wracają do obsługi (jak po rejestracji). */
function releaseRegistered(world: WorldState): void {
  for (const { t } of gateTrucks(world)) {
    if (t.stage !== 'gate' || t.registeredAt == null) continue;
    t.registeredAt = null;
    t.stageUntil = world.time;
  }
}

function sendToParking(world: WorldState, truck: YardTruck, spot: number): void {
  truck.parkingSpot = spot;
  truck.stage = 'toParking';
  const p = world.layout.yard.parking[spot];
  truck.motion = { phases: [polylineDrive([pose(truck), { x: world.layout.yard.laneInX, y: p.y }, p], world.time, DRIVE_MPS, { turnSeconds: TURN_SECONDS })] };
}

export type GateTarget = { kind: 'parking' } | { kind: 'external' } | { kind: 'dock'; dockId: Id };

/** Gracz decyduje o TIR-ze zarejestrowanym przy portierni: pod dok, na parking albo na parking zewnętrzny. */
export function gateSend(world: WorldState, truckId: Id, target: GateTarget): CommandResult {
  const a = world.appointments[truckId];
  const r = a ? undefined : world.routes[truckId];
  const truck = a?.truck ?? r?.truck;
  if (!truck) return { ok: false, reason: 'Nie ma takiego TIR-a.' };
  const plate = truckPlate(world.seed, truckId);
  if (truck.stage !== 'gate' || truck.registeredAt == null) return { ok: false, reason: `TIR ${plate} nie czeka przy portierni na decyzję.` };

  if (target.kind === 'parking') {
    const spot = freeParkingSpot(world);
    if (spot === null) return { ok: false, reason: 'Parking jest pełny.' };
    sendToParking(world, truck, spot);
  } else if (target.kind === 'external') {
    sendAway(world, truck);
  } else {
    const dock = world.layout.docks.find((d) => d.id === target.dockId);
    if (!dock) return { ok: false, reason: `Nie ma doku ${target.dockId}.` };
    if (world.closedDocks.includes(dock.id)) return { ok: false, reason: `Dok ${dock.id} jest zamknięty.` };
    if (a) {
      if (dock.kind !== 'inbound') return { ok: false, reason: 'Dostawę można podstawić tylko pod dok przyjęć.' };
      if (!freeDocks(world).includes(dock.id)) return { ok: false, reason: `Dok ${dock.id} jest zajęty.` };
      sendToDock(world, a, dock.id);
    } else if (r) {
      if (dock.kind !== 'outbound') return { ok: false, reason: 'TIR po trasę można podstawić tylko pod dok wysyłek.' };
      if (r.dockId && r.dockId !== dock.id) return { ok: false, reason: `Trasa ${r.id} ma już bramę ${r.dockId}.` };
      if (!r.dockId && !freeOutboundDocks(world).includes(dock.id)) return { ok: false, reason: `Brama ${dock.id} jest zajęta.` };
      r.dockId = dock.id;
      sendToOutboundDock(world, r);
    }
  }
  truck.registeredAt = null;
  advanceGateQueue(world);
  return { ok: true };
}

/**
 * Gracz podstawia TIR-a trasy z parkingu pod bramę WZ: pod bramę, którą trasa już ma, a gdy
 * jeszcze jej nie ma – pod wskazaną wolną (pole trasy może być przed inną bramą albo w buforze).
 */
export function sendRouteTruck(world: WorldState, routeId: Id, dockId: Id): CommandResult {
  const r = world.routes[routeId];
  if (!r?.truck) return { ok: false, reason: 'Nie ma takiego TIR-a.' };
  if (r.truck.stage !== 'parked') return { ok: false, reason: `TIR trasy ${r.id} nie stoi na parkingu.` };
  const dock = world.layout.docks.find((d) => d.id === dockId);
  if (!dock || dock.kind !== 'outbound') return { ok: false, reason: 'TIR po trasę można podstawić tylko pod dok wysyłek.' };
  if (world.closedDocks.includes(dockId)) return { ok: false, reason: `Dok ${dockId} jest zamknięty.` };
  if (r.dockId && r.dockId !== dockId) return { ok: false, reason: `Trasa ${r.id} ma już bramę ${r.dockId}.` };
  if (!r.dockId && !freeOutboundDocks(world).includes(dockId)) return { ok: false, reason: `Brama ${dockId} jest zajęta.` };
  r.dockId = dockId;
  sendToOutboundDock(world, r);
  return { ok: true };
}

export function setGateMode(world: WorldState, mode: GateMode): void {
  world.gateMode = mode;
}

// --- komendy gracza ---

/** Gracz wskazuje dok TIR-owi, który po rejestracji czeka na placu (w obu trybach). */
export function assignDock(world: WorldState, appointmentId: Id, dockId: Id): CommandResult {
  const a = world.appointments[appointmentId];
  if (!a) return { ok: false, reason: 'Nie ma takiej awizacji.' };
  const stage = a.truck?.stage;
  if (a.status !== 'yard' || (stage !== 'waiting' && stage !== 'parked')) {
    if (stage === 'gateQueue' || stage === 'arriving' || stage === 'gate') return { ok: false, reason: `TIR ${a.id} jeszcze się rejestruje.` };
    if (stage === 'toParking') return { ok: false, reason: `TIR ${a.id} właśnie jedzie na parking – chwilę.` };
    return { ok: false, reason: `TIR ${a.id} nie czeka na placu.` };
  }
  if (!world.layout.yard.dockBerth[dockId]) return { ok: false, reason: `Nie ma doku przyjęć ${dockId}.` };
  if (world.closedDocks.includes(dockId)) return { ok: false, reason: `Dok ${dockId} jest zamknięty.` };
  if (!freeDocks(world).includes(dockId)) return { ok: false, reason: `Dok ${dockId} jest zajęty.` };
  sendToDock(world, a, dockId);
  return { ok: true };
}

/** Gracz wzywa TIR-a z parkingu zewnętrznego (w obu trybach, także bez wolnego miejsca). */
export function callTruck(world: WorldState, appointmentId: Id): CommandResult {
  if (!world.appointments[appointmentId] && !world.routes[appointmentId]) return { ok: false, reason: 'Nie ma takiego TIR-a.' };
  const truck = world.appointments[appointmentId]?.truck ?? world.routes[appointmentId]?.truck;
  if (truck?.stage !== 'external') return { ok: false, reason: `TIR ${truckPlate(world.seed, appointmentId)} nie czeka na parkingu zewnętrznym.` };
  recall(world, truck, appointmentId);
  return { ok: true };
}

/** Otwiera lub zamyka dok. Zamknięty dok kończy obsługę obecnego TIR-a, ale nie dostaje nowego. */
export function setDockOpen(world: WorldState, dockId: Id, open: boolean): void {
  const closed = world.closedDocks.filter((id) => id !== dockId);
  world.closedDocks = open ? closed : [...closed, dockId];
}

export function setDispatchMode(world: WorldState, mode: WorldState['dispatchMode']): void {
  world.dispatchMode = mode;
}
