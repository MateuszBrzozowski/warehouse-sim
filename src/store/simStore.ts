// Stan interfejsu: świat i ostatnia migawka z symulacji + komendy do workera.
// Komponenty tylko czytają; zmian dokonują wyłącznie przez komendy.

import { create } from 'zustand';
import type { Speed } from '../sim/engine';
import type { Equipment, GateMode, Id, ManualControl, InboundAppointment, Permit, ReplenishWork, Route, Shift, Task, TaskType, Wave, WaveMode } from '../sim/model/types';
import type { GateTarget } from '../sim/systems/yard';
import type { PaperworkPlace } from '../sim/systems/paperwork';
import type { OrderSummary, SimCommand, SimEvent, SimSnapshot, SimWorldData } from '../sim/protocol';

// Jeden worker na całą aplikację. Tworzony na poziomie modułu, a nie w efekcie
// Reacta, żeby StrictMode (podwójne montowanie) nie uruchomił dwóch symulacji.
const worker = new Worker(new URL('../sim/worker.ts', import.meta.url), { type: 'module' });

function send(cmd: SimCommand): void {
  worker.postMessage(cmd);
}

export interface Notice {
  id: number;
  level: 'info' | 'error';
  text: string;
}

interface SimStore {
  snapshot: SimSnapshot | null;
  /** performance.now() w chwili odebrania migawki – do animacji między migawkami. */
  snapshotReceivedAt: number;
  world: SimWorldData | null;
  vehicles: Equipment[];
  tasks: Task[];
  appointments: InboundAppointment[];
  waves: Wave[];
  routes: Route[];
  orders: OrderSummary[];
  notice: Notice | null;
  setPaused: (paused: boolean) => void;
  togglePause: () => void;
  setSpeed: (speed: Speed) => void;
  setDemo: (enabled: boolean) => void;
  movePallet: (palletId: Id, toLocationId: Id, vehicleId?: Id) => void;
  assignDock: (appointmentId: Id, dockId: Id) => void;
  setDockOpen: (dockId: Id, open: boolean) => void;
  setDispatchMode: (mode: 'auto' | 'manual') => void;
  setOvertaking: (enabled: boolean) => void;
  callTruck: (appointmentId: Id) => void;
  setGateMode: (mode: GateMode) => void;
  gateSend: (truckId: Id, target: GateTarget) => void;
  sendRouteTruck: (routeId: Id, dockId: Id) => void;
  startLoad: (routeId: Id, vehicleId: Id) => void;
  stopLoad: (routeId: Id, vehicleId: Id) => void;
  startCheck: (appointmentId: Id, vehicleId: Id) => void;
  startPutaway: (appointmentId: Id, vehicleId: Id) => void;
  stopPutaway: (vehicleId: Id) => void;
  retargetPutaway: (palletId: Id, toLocationId: Id) => void;
  setReplenishing: (vehicleId: Id, aisles: string[], work: ReplenishWork[]) => void;
  replenishNow: (taskId: Id, vehicleId: Id) => void;
  bumpReplenish: (taskId: Id) => void;
  holdReplenish: (taskId: Id, held: boolean) => void;
  movePaperwork: (id: Id, toIndex: number) => void;
  startPaperwork: (id: Id, place: PaperworkPlace) => void;
  setManual: (manual: ManualControl) => void;
  startUnload: (appointmentId: Id, vehicleId: Id) => void;
  stopUnload: (appointmentId: Id, vehicleId: Id) => void;
  holdUnload: (appointmentId: Id) => void;
  resumeUnload: (appointmentId: Id) => void;
  setVehicleRoles: (vehicleId: Id, roles: TaskType[]) => void;
  setPickZone: (vehicleId: Id, zone: string | null) => void;
  setOneTask: (vehicleId: Id, aisle: string | null) => void;
  setAisleLimits: (aisles: string[], limit: { kp?: number; rt?: number }) => void;
  releaseWave: (waveId: Id) => void;
  releaseRoute: (routeId: Id) => void;
  setRoutePaused: (routeId: Id, paused: boolean) => void;
  bumpRoutePick: (routeId: Id) => void;
  departNow: (routeId: Id) => void;
  prioritizePaperwork: (routeId: Id, level: 'urgent' | 'next') => void;
  assignOperator: (workerId: Id, target: Id | 'office' | null) => void;
  moveWorkerShift: (workerId: Id, shift: Shift) => void;
  orderAgency: (permit: Permit, shift: Shift, count: number) => void;
  dismissWorker: (workerId: Id) => void;
  setInboundWindows: (windows: number[]) => void;
  hireCandidate: (candidateId: Id, shift: Shift) => void;
  assignRouteDock: (routeId: Id, dockId: Id) => void;
  setWaveMode: (mode: WaveMode) => void;
  setPickAhead: (routes: number) => void;
  setPickThresholds: (locationId: Id, min: number, max: number) => void;
  setPickFaces: (locationId: Id, faces: number) => void;
  dismissNotice: () => void;
}

export const useSimStore = create<SimStore>((set, get) => ({
  snapshot: null,
  snapshotReceivedAt: 0,
  world: null,
  vehicles: [],
  tasks: [],
  appointments: [],
  waves: [],
  routes: [],
  orders: [],
  notice: null,
  setPaused: (paused) => send({ type: 'setPaused', paused }),
  togglePause: () => {
    const s = get().snapshot;
    if (s) send({ type: 'setPaused', paused: !s.paused });
  },
  setSpeed: (speed) => send({ type: 'setSpeed', speed }),
  setDemo: (enabled) => send({ type: 'setDemo', enabled }),
  movePallet: (palletId, toLocationId, vehicleId) => send({ type: 'movePallet', palletId, toLocationId, vehicleId }),
  assignDock: (appointmentId, dockId) => send({ type: 'assignDock', appointmentId, dockId }),
  setDockOpen: (dockId, open) => send({ type: 'setDockOpen', dockId, open }),
  setDispatchMode: (mode) => send({ type: 'setDispatchMode', mode }),
  setOvertaking: (enabled) => send({ type: 'setOvertaking', enabled }),
  callTruck: (appointmentId) => send({ type: 'callTruck', appointmentId }),
  setGateMode: (mode) => send({ type: 'setGateMode', mode }),
  gateSend: (truckId, target) => send({ type: 'gateSend', truckId, target }),
  sendRouteTruck: (routeId, dockId) => send({ type: 'sendRouteTruck', routeId, dockId }),
  startLoad: (routeId, vehicleId) => send({ type: 'startLoad', routeId, vehicleId }),
  stopLoad: (routeId, vehicleId) => send({ type: 'stopLoad', routeId, vehicleId }),
  startCheck: (appointmentId, vehicleId) => send({ type: 'startCheck', appointmentId, vehicleId }),
  startPutaway: (appointmentId, vehicleId) => send({ type: 'startPutaway', appointmentId, vehicleId }),
  stopPutaway: (vehicleId) => send({ type: 'stopPutaway', vehicleId }),
  retargetPutaway: (palletId, toLocationId) => send({ type: 'retargetPutaway', palletId, toLocationId }),
  setReplenishing: (vehicleId, aisles, work) => send({ type: 'setReplenishing', vehicleId, aisles, work }),
  replenishNow: (taskId, vehicleId) => send({ type: 'replenishNow', taskId, vehicleId }),
  bumpReplenish: (taskId) => send({ type: 'bumpReplenish', taskId }),
  holdReplenish: (taskId, held) => send({ type: 'holdReplenish', taskId, held }),
  movePaperwork: (id, toIndex) => send({ type: 'movePaperwork', id, toIndex }),
  startPaperwork: (id, place) => send({ type: 'startPaperwork', id, place }),
  setManual: (manual) => send({ type: 'setManual', manual }),
  startUnload: (appointmentId, vehicleId) => send({ type: 'startUnload', appointmentId, vehicleId }),
  stopUnload: (appointmentId, vehicleId) => send({ type: 'stopUnload', appointmentId, vehicleId }),
  holdUnload: (appointmentId) => send({ type: 'holdUnload', appointmentId }),
  resumeUnload: (appointmentId) => send({ type: 'resumeUnload', appointmentId }),
  setVehicleRoles: (vehicleId, roles) => send({ type: 'setVehicleRoles', vehicleId, roles }),
  setPickZone: (vehicleId, zone) => send({ type: 'setPickZone', vehicleId, zone }),
  setOneTask: (vehicleId, aisle) => send({ type: 'setOneTask', vehicleId, aisle }),
  setAisleLimits: (aisles, limit) => send({ type: 'setAisleLimits', aisles, ...limit }),
  releaseWave: (waveId) => send({ type: 'releaseWave', waveId }),
  releaseRoute: (routeId) => send({ type: 'releaseRoute', routeId }),
  setRoutePaused: (routeId, paused) => send({ type: 'setRoutePaused', routeId, paused }),
  bumpRoutePick: (routeId) => send({ type: 'bumpRoutePick', routeId }),
  departNow: (routeId) => send({ type: 'departNow', routeId }),
  prioritizePaperwork: (routeId, level) => send({ type: 'prioritizePaperwork', routeId, level }),
  assignOperator: (workerId, target) => send({ type: 'assignOperator', workerId, target }),
  moveWorkerShift: (workerId, shift) => send({ type: 'moveWorkerShift', workerId, shift }),
  orderAgency: (permit, shift, count) => send({ type: 'orderAgency', permit, shift, count }),
  dismissWorker: (workerId) => send({ type: 'dismissWorker', workerId }),
  setInboundWindows: (windows) => send({ type: 'setInboundWindows', windows }),
  hireCandidate: (candidateId, shift) => send({ type: 'hireCandidate', candidateId, shift }),
  assignRouteDock: (routeId, dockId) => send({ type: 'assignRouteDock', routeId, dockId }),
  setWaveMode: (mode) => send({ type: 'setWaveMode', mode }),
  setPickAhead: (routes) => send({ type: 'setPickAhead', routes }),
  setPickThresholds: (locationId, min, max) => send({ type: 'setPickThresholds', locationId, min, max }),
  setPickFaces: (locationId, faces) => send({ type: 'setPickFaces', locationId, faces }),
  dismissNotice: () => set({ notice: null }),
}));

let noticeSeq = 0;

/** Nakłada delty na świat. Nowy obiekt świata = indeksy w worldIndex przeliczą się same. */
function applyChanges(world: SimWorldData, changes: NonNullable<SimSnapshot['changes']>): SimWorldData {
  const pallets = { ...world.pallets };
  for (const p of changes.pallets) pallets[p.id] = p;
  for (const id of changes.removedPallets) delete pallets[id];
  const locations = { ...world.locations };
  for (const l of changes.locations) locations[l.id] = l;
  return { ...world, pallets, locations };
}

worker.onmessage = (event: MessageEvent<SimEvent>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'snapshot': {
      const { world } = useSimStore.getState();
      const s = msg.snapshot;
      useSimStore.setState({
        snapshot: s,
        snapshotReceivedAt: performance.now(),
        vehicles: s.vehicles,
        tasks: s.tasks,
        appointments: s.appointments,
        waves: s.waves,
        routes: s.routes,
        orders: s.orders,
        ...(world && s.changes ? { world: applyChanges(world, s.changes) } : {}),
      });
      break;
    }
    case 'world':
      useSimStore.setState({ world: msg.world });
      break;
    case 'notice':
      useSimStore.setState({ notice: { id: ++noticeSeq, level: msg.level, text: msg.text } });
      break;
  }
};

// Seed z adresu (?seed=123) ułatwia odtworzenie konkretnej gry przy debugowaniu.
const seedParam = Number(new URLSearchParams(location.search).get('seed'));
const seed = Number.isFinite(seedParam) && seedParam > 0 ? seedParam : Date.now() % 2 ** 31;
// ?debug: start z pełnym automatem (schowany przed graczem, zostaje do prób i debugowania).
// Od 3.12.2026 gra startuje na pełno: ruch ×4 (ok. 2000 palet na dobę), flota pod ten ruch
// i człowiek na każdym wózku na każdej zmianie. ?ruch=1 – mniejszy ruch (i flota), ?obsada=domyslna – mniej ludzi.
const params = new URLSearchParams(location.search);
const scaleParam = Number(params.get('ruch'));
send({
  type: 'init',
  seed,
  auto: params.has('debug'),
  trafficScale: Number.isFinite(scaleParam) && scaleParam > 0 ? scaleParam : 4,
  fullCrew: params.get('obsada') !== 'domyslna',
  // ?fale=naczas / auto / reczne – start z danym puszczaniem tras (przy ?debug: odtworzenie prób na trasach „na czas”).
  waveMode: ({ naczas: 'onTime', auto: 'auto', reczne: 'manual' } as const)[params.get('fale') ?? ''],
});
