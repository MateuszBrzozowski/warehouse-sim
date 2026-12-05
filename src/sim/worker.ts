// Wejście Web Workera: trzyma silnik, przyjmuje komendy z UI,
// odmierza czas rzeczywisty i co SNAPSHOT_INTERVAL_MS wysyła migawkę.

import { Engine } from './engine';
import { buildLayoutGraph } from './pathing/graph';
import type { Order, WorldState } from './model/types';
import type { ForecastDay, OrderSummary, ProductProblem, SimCommand, SimEvent, SimSnapshot } from './protocol';
import { FORECAST_DAYS, forecastCartons, isShippingDay } from './worldgen/contract';
import { readClock } from './time';
import { noStockOf } from './wms/allocation';
import { describeAisles, setAisleLimits, setOneTask, setPickZone } from './wms/pickZones';
import { pickForecast, type PickForecast } from './wms/pickForecast';
import { createDemoSystem } from './systems/demo';
import { createEconomySystem, economySummary } from './economy/ledger';
import { createInboundSystem, holdUnload, resumeUnload, setInboundWindows, startCheck, startUnload, stopUnload } from './systems/inbound';
import { assignRouteDock, createOutboundSystem, departNow, releaseRoute, releaseWave, setPickAhead, setRoutePaused, setWaveMode, DEFAULT_PICK_AHEAD, startLoad, stopLoad } from './systems/outbound';
import { movePaperwork, prioritizePaperwork, startPaperwork } from './systems/paperwork';
import { createReplenishmentSystem, setPickFaces, setPickThresholds } from './systems/replenishment';
import { assignOperator, createStaffSystem, dismissWorker, hireCandidate, moveWorkerShift, officeDesks, orderAgency } from './systems/staff';
import { createMoveTask } from './systems/tasks';
import { retargetPutaway, startPutaway, stopPutaway } from './systems/putawayManual';
import { bumpRoutePick } from './systems/pickManual';
import { bumpReplenish, holdReplenish, replenishNow, setReplenishing } from './systems/replenishManual';
import { replenishQueue } from './wms/replenishQueue';
import { createVehicleSystem, setVehicleRoles } from './systems/vehicles';
import { overtakingEnabled, setOvertaking } from './systems/overtake';
import { assignDock, callTruck, createYardSystem, gateModeOf, gateSend, sendRouteTruck, setDispatchMode, setDockOpen, setGateMode } from './systems/yard';
import { prepareGameStart } from './worldgen/gameStart';
import { fullFleetCrew, hireInitialStaff } from './worldgen/staff';
import { createInitialWorld } from './worldgen/world';

const TICK_INTERVAL_MS = 50;
const SNAPSHOT_INTERVAL_MS = 150;

let engine: Engine | null = null;
let demo = false;
let lastTick = performance.now();
let lastSnapshot = 0;

/** Prognoza kompletacji: przeliczana co FORECAST_EVERY_S czasu gry albo po komendzie gracza. */
const FORECAST_EVERY_S = 5;
let forecast: { world: WorldState; time: number; value: PickForecast } | null = null;
let forecastDirty = true;

function currentForecast(world: WorldState): PickForecast {
  if (forecastDirty || !forecast || forecast.world !== world || Math.abs(world.time - forecast.time) >= FORECAST_EVERY_S) {
    forecast = { world, time: world.time, value: pickForecast(world) };
    forecastDirty = false;
  }
  return forecast.value;
}

/** Prognoza klienta od dziś na FORECAST_DAYS dni (tylko dni, które plan już wylosował – bez zmian w świecie). */
function forecastDays(world: WorldState): ForecastDay[] {
  if (!world.contract) return [];
  const today = readClock(world.time).day;
  const out: ForecastDay[] = [];
  for (let d = today; d < today + FORECAST_DAYS; d++) {
    const v = world.volumes?.[d];
    if (!v) break;
    out.push({
      day: d,
      waves: isShippingDay(d)
        ? {
            morning: forecastCartons(world, 'morning', d),
            day: forecastCartons(world, 'day', d),
            noon: forecastCartons(world, 'noon', d),
            evening: forecastCartons(world, 'evening', d),
          }
        : null,
    });
  }
  return out;
}

function snapshot(e: Engine): SimSnapshot {
  return {
    pickForecast: currentForecast(e.world),
    replenishQueue: replenishQueue(e.world),
    economy: economySummary(e.world),
    time: e.world.time,
    displayTime: e.getDisplayTime(),
    seed: e.world.seed,
    paused: e.isPaused(),
    speed: e.getSpeed(),
    stepCount: e.getStepCount(),
    demo,
    vehicles: Object.values(e.world.equipment),
    workers: Object.values(e.world.workers),
    officeDesks: officeDesks(e.world),
    candidates: e.world.candidates ?? [],
    forecast: forecastDays(e.world),
    inboundWindows: e.world.inboundWindows ?? [],
    inboundWindowsNext: e.world.inboundWindowsNext ?? null,
    traffic: e.world.traffic
      ? { holder: { ...e.world.traffic.holder }, waiting: Object.fromEntries(Object.entries(e.world.traffic.requests).map(([id, r]) => [id, r.cells])) }
      : null,
    tasks: Object.values(e.world.tasks),
    appointments: Object.values(e.world.appointments),
    dispatchMode: e.world.dispatchMode,
    trafficScale: e.world.trafficScale ?? 1,
    gateMode: gateModeOf(e.world),
    manual: e.world.manual ?? {},
    aisleLimits: e.world.aisleLimits ?? {},
    overtaking: overtakingEnabled(e.world),
    closedDocks: e.world.closedDocks,
    waves: Object.values(e.world.waves),
    routes: Object.values(e.world.routes),
    orders: summarizeOrders(e.world),
    waveMode: e.world.waveMode,
    pickAhead: e.world.pickAhead ?? DEFAULT_PICK_AHEAD,
    paperworkQueue: [...(e.world.paperworkQueue ?? [])],
    changes: e.changes.take(e.world),
  };
}

/** Stan uzupełnień i rezerwy dla towarów z problemem – liczone raz na migawkę. */
interface StockInfo {
  replenish: Map<string, ProductProblem['replenish']>;
  reserve: Map<string, number>;
}

function summarizeOrders(world: WorldState): OrderSummary[] {
  const orders = Object.values(world.orders);
  const wanted = new Set<string>();
  for (const o of orders) for (const l of o.lines) if (l.short > 0 || noStockOf(l) > 0) wanted.add(l.skuId);
  const info: StockInfo = { replenish: new Map(), reserve: new Map() };
  if (wanted.size > 0) {
    for (const t of Object.values(world.tasks)) {
      if (t.type !== 'replenish' || !t.palletId) continue;
      const sku = world.pallets[t.palletId]?.skuId;
      if (!sku || !wanted.has(sku)) continue;
      const state = t.status === 'open' ? 'open' : 'onTheWay';
      if (info.replenish.get(sku) !== 'onTheWay') info.replenish.set(sku, state);
    }
    for (const p of Object.values(world.pallets)) {
      if (!p.skuId || !wanted.has(p.skuId) || p.status !== 'stored' || !p.locationId) continue;
      if (world.locations[p.locationId]?.type !== 'reserve' || p.carriedBy) continue;
      info.reserve.set(p.skuId, (info.reserve.get(p.skuId) ?? 0) + 1);
    }
  }
  return orders.map((o) => summarize(o, info));
}

function summarize(o: Order, info: StockInfo): OrderSummary {
  let cartons = 0;
  let picked = 0;
  let short = 0;
  let missing = 0;
  let noStock = 0;
  const lost = { noStock: 0, shelf: 0, late: 0 };
  const problems: ProductProblem[] = [];
  for (const l of o.lines) {
    cartons += l.cartons;
    picked += l.picked;
    short += l.short;
    missing += l.missing;
    const ns = o.status === 'shipped' ? 0 : noStockOf(l);
    noStock += ns;
    if (l.lost) {
      lost.noStock += l.lost.noStock;
      lost.shelf += l.lost.shelf;
      lost.late += l.lost.late;
    }
    if (ns > 0 || l.short > 0 || l.missing > 0) {
      problems.push({
        skuId: l.skuId,
        cartons: l.cartons,
        picked: l.picked,
        short: l.short,
        noStock: ns,
        lost: l.lost ?? null,
        replenish: info.replenish.get(l.skuId) ?? 'none',
        reservePallets: info.reserve.get(l.skuId) ?? 0,
      });
    }
  }
  return { id: o.id, storeId: o.storeId, routeId: o.routeId, status: o.status, lines: o.lines.length, cartons, picked, short, missing, noStock, lost, problems };
}

function send(event: SimEvent): void {
  self.postMessage(event);
}

function sendSnapshot(): void {
  if (!engine) return;
  send({ type: 'snapshot', snapshot: snapshot(engine) });
  lastSnapshot = performance.now();
}

self.onmessage = (event: MessageEvent<SimCommand>) => {
  const cmd = event.data;
  forecastDirty = true;
  switch (cmd.type) {
    case 'init': {
      const world = createInitialWorld(cmd.seed, undefined, cmd.trafficScale ?? 1);
      hireInitialStaff(world, cmd.fullCrew ? fullFleetCrew(world) : undefined);
      prepareGameStart(world);
      // Gra gracza: portier czeka na decyzje gracza (automat schowany – testy i próby jadą na nim).
      // Z ?debug wszystko zostaje na automacie (domyślne wartości świata).
      if (!cmd.auto) {
        world.gateMode = 'parkAll'; // start: portier wpuszcza wszystkich na parking (gracz może przełączyć na „ręcznie”)
        world.dispatchMode = 'manual';
        world.manual = { palletTrucks: true, check: true, paperwork: true, putaway: true, replenish: true, picking: true, crew: true };
        world.waveMode = 'onTime'; // WMS puszcza trasy na czas; gracz zmienia limit albo przechodzi na ręczne
      }
      if (cmd.waveMode) world.waveMode = cmd.waveMode; // ?fale=… – np. automat z trasami „na czas”, jak w próbach
      const graph = buildLayoutGraph(world.layout);
      // Kolejność podsystemów: zdarzenia i WMS (przyjęcia, wysyłki, uzupełnianie, demo tworzą zadania) → wózki → ekonomia.
      engine = new Engine(world, [
        createStaffSystem(),
        createYardSystem(),
        createInboundSystem(),
        createOutboundSystem(),
        createReplenishmentSystem(),
        createDemoSystem(() => demo),
        createVehicleSystem(graph),
        createEconomySystem(),
      ]);
      lastTick = performance.now();
      const { layout, locations, skus, pallets } = world;
      send({ type: 'world', world: { layout, locations, skus, pallets } });
      break;
    }
    case 'setPaused':
      engine?.setPaused(cmd.paused);
      break;
    case 'setSpeed':
      engine?.setSpeed(cmd.speed);
      break;
    case 'setDemo':
      demo = cmd.enabled;
      break;
    case 'movePallet': {
      if (!engine) break;
      const result = createMoveTask(engine.world, cmd.palletId, cmd.toLocationId, engine.changes, { vehicleId: cmd.vehicleId });
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'assignDock': {
      if (!engine) break;
      const result = assignDock(engine.world, cmd.appointmentId, cmd.dockId);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'setDockOpen':
      if (engine) setDockOpen(engine.world, cmd.dockId, cmd.open);
      break;
    case 'setOvertaking':
      if (engine) setOvertaking(engine.world, cmd.enabled);
      break;
    case 'setDispatchMode':
      if (engine) setDispatchMode(engine.world, cmd.mode);
      break;
    case 'callTruck': {
      if (!engine) break;
      const result = callTruck(engine.world, cmd.appointmentId);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'setGateMode':
      if (engine) setGateMode(engine.world, cmd.mode);
      break;
    case 'gateSend': {
      if (!engine) break;
      const result = gateSend(engine.world, cmd.truckId, cmd.target);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'startUnload':
    case 'stopUnload':
    case 'holdUnload':
    case 'resumeUnload': {
      if (!engine) break;
      const w = engine.world;
      const result =
        cmd.type === 'startUnload'
          ? startUnload(w, cmd.appointmentId, cmd.vehicleId)
          : cmd.type === 'stopUnload'
            ? stopUnload(w, cmd.appointmentId, cmd.vehicleId)
          : cmd.type === 'holdUnload'
            ? holdUnload(w, cmd.appointmentId)
            : resumeUnload(w, cmd.appointmentId);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'releaseWave': {
      if (!engine) break;
      const result = releaseWave(engine.world, cmd.waveId, engine.changes);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'releaseRoute': {
      if (!engine) break;
      const result = releaseRoute(engine.world, cmd.routeId, engine.changes);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'departNow': {
      if (!engine) break;
      const result = departNow(engine.world, cmd.routeId);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'assignRouteDock': {
      if (!engine) break;
      const result = assignRouteDock(engine.world, cmd.routeId, cmd.dockId);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'setInboundWindows': {
      if (!engine) break;
      const result = setInboundWindows(engine.world, cmd.windows);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'assignOperator':
    case 'moveWorkerShift':
    case 'orderAgency':
    case 'dismissWorker':
    case 'hireCandidate': {
      if (!engine) break;
      const w = engine.world;
      const result =
        cmd.type === 'assignOperator'
          ? assignOperator(w, cmd.workerId, cmd.target)
          : cmd.type === 'moveWorkerShift'
            ? moveWorkerShift(w, cmd.workerId, cmd.shift)
            : cmd.type === 'orderAgency'
              ? orderAgency(w, cmd.permit, cmd.shift, cmd.count)
              : cmd.type === 'dismissWorker'
                ? dismissWorker(w, cmd.workerId)
                : hireCandidate(w, cmd.candidateId, cmd.shift);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'startLoad':
    case 'stopLoad':
    case 'startCheck':
    case 'startPaperwork':
    case 'sendRouteTruck': {
      if (!engine) break;
      const w = engine.world;
      const result =
        cmd.type === 'startLoad'
          ? startLoad(w, cmd.routeId, cmd.vehicleId)
          : cmd.type === 'stopLoad'
            ? stopLoad(w, cmd.routeId, cmd.vehicleId)
          : cmd.type === 'startCheck'
            ? startCheck(w, cmd.appointmentId, cmd.vehicleId)
            : cmd.type === 'startPaperwork'
              ? startPaperwork(w, cmd.id, cmd.place)
              : sendRouteTruck(w, cmd.routeId, cmd.dockId);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'startPutaway':
    case 'stopPutaway':
    case 'retargetPutaway': {
      if (!engine) break;
      const w = engine.world;
      const result =
        cmd.type === 'startPutaway'
          ? startPutaway(w, cmd.appointmentId, cmd.vehicleId)
          : cmd.type === 'stopPutaway'
            ? stopPutaway(w, cmd.vehicleId)
            : retargetPutaway(w, cmd.palletId, cmd.toLocationId, engine.changes);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'setReplenishing':
    case 'replenishNow':
    case 'bumpReplenish':
    case 'holdReplenish': {
      if (!engine) break;
      const w = engine.world;
      const result =
        cmd.type === 'setReplenishing'
          ? setReplenishing(w, cmd.vehicleId, cmd.aisles, cmd.work)
          : cmd.type === 'replenishNow'
            ? replenishNow(w, cmd.taskId, cmd.vehicleId)
            : cmd.type === 'bumpReplenish'
              ? bumpReplenish(w, cmd.taskId)
              : holdReplenish(w, cmd.taskId, cmd.held);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'setManual':
      if (engine) engine.world.manual = cmd.manual;
      break;
    case 'prioritizePaperwork': {
      if (!engine) break;
      const result = prioritizePaperwork(engine.world, cmd.routeId, cmd.level);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'movePaperwork': {
      if (!engine) break;
      const result = movePaperwork(engine.world, cmd.id, cmd.toIndex);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'bumpRoutePick': {
      if (!engine) break;
      const result = bumpRoutePick(engine.world, cmd.routeId);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'setRoutePaused': {
      if (!engine) break;
      const result = setRoutePaused(engine.world, cmd.routeId, cmd.paused);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'setPickThresholds': {
      if (!engine) break;
      const result = setPickThresholds(engine.world, cmd.locationId, cmd.min, cmd.max);
      if (result.ok) engine.changes.location(cmd.locationId);
      else send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'setPickFaces': {
      if (!engine) break;
      const result = setPickFaces(engine.world, cmd.locationId, cmd.faces, engine.changes);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'setWaveMode':
      if (engine) setWaveMode(engine.world, cmd.mode);
      break;
    case 'setPickAhead':
      if (engine) setPickAhead(engine.world, cmd.routes);
      break;
    case 'setPickZone': {
      if (!engine) break;
      const result = setPickZone(engine.world, cmd.vehicleId, cmd.zone);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'setOneTask': {
      if (!engine) break;
      const result = setOneTask(engine.world, cmd.vehicleId, cmd.aisle);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
    case 'setAisleLimits': {
      if (!engine) break;
      const result = setAisleLimits(engine.world, cmd.aisles, { kp: cmd.kp, rt: cmd.rt });
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      else if (result.skipped.length) send({ type: 'notice', level: 'error', text: `Pominięte ${describeAisles(result.skipped)}: przypisanych KP jest więcej niż nowy limit – najpierw komuś zabierz.` });
      break;
    }
    case 'setVehicleRoles': {
      if (!engine) break;
      const result = setVehicleRoles(engine.world, cmd.vehicleId, cmd.roles);
      if (!result.ok) send({ type: 'notice', level: 'error', text: result.reason });
      break;
    }
  }
  // Po komendzie od razu migawka, żeby UI zareagował bez czekania.
  sendSnapshot();
};

setInterval(() => {
  const now = performance.now();
  const elapsed = now - lastTick;
  lastTick = now;
  if (!engine) return;

  engine.advance(elapsed);
  for (const text of engine.changes.takeNotices()) send({ type: 'notice', level: 'info', text });
  if (now - lastSnapshot >= SNAPSHOT_INTERVAL_MS) sendSnapshot();
}, TICK_INTERVAL_MS);
