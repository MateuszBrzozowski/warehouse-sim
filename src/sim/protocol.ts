// Kontrakt między UI a Web Workerem. UI nigdy nie zmienia stanu bezpośrednio:
// wysyła komendę, a efekt zobaczy w następnej migawce.

import type { PickForecast } from './wms/pickForecast';
import type { ReplenishItem } from './wms/replenishQueue';
import type { DayKpi, DayMoney } from './economy/ledger';
import type { GateTarget } from './systems/yard';
import type { PaperworkPlace } from './systems/paperwork';
import type { AisleLimit, Candidate, DayBook, Equipment, GateMode, Id, ManualControl, InboundAppointment, Layout, Location, OrderStatus, Pallet, Permit, ReplenishWork, Route, Shift, SimTime, Sku, Task, TaskType, Wave, WaveKind, WaveMode, Worker } from './model/types';
import type { Speed } from './engine';

export type SimCommand =
  | { type: 'init'; seed: number; auto?: boolean; trafficScale?: number; fullCrew?: boolean; waveMode?: WaveMode }
  | { type: 'setPaused'; paused: boolean }
  | { type: 'setSpeed'; speed: Speed }
  | { type: 'movePallet'; palletId: Id; toLocationId: Id; vehicleId?: Id }
  | { type: 'setDemo'; enabled: boolean }
  | { type: 'assignDock'; appointmentId: Id; dockId: Id }
  | { type: 'setDockOpen'; dockId: Id; open: boolean }
  | { type: 'setDispatchMode'; mode: 'auto' | 'manual' }
  | { type: 'setOvertaking'; enabled: boolean }
  | { type: 'callTruck'; appointmentId: Id }
  | { type: 'setGateMode'; mode: GateMode }
  | { type: 'gateSend'; truckId: Id; target: GateTarget }
  | { type: 'sendRouteTruck'; routeId: Id; dockId: Id }
  | { type: 'startLoad'; routeId: Id; vehicleId: Id }
  | { type: 'stopLoad'; routeId: Id; vehicleId: Id }
  | { type: 'startCheck'; appointmentId: Id; vehicleId: Id }
  | { type: 'startPutaway'; appointmentId: Id; vehicleId: Id }
  | { type: 'stopPutaway'; vehicleId: Id }
  | { type: 'retargetPutaway'; palletId: Id; toLocationId: Id }
  | { type: 'setReplenishing'; vehicleId: Id; aisles: string[]; work: ReplenishWork[] }
  | { type: 'replenishNow'; taskId: Id; vehicleId: Id }
  | { type: 'bumpReplenish'; taskId: Id }
  | { type: 'holdReplenish'; taskId: Id; held: boolean }
  | { type: 'startPaperwork'; id: Id; place: PaperworkPlace }
  | { type: 'setManual'; manual: ManualControl }
  | { type: 'startUnload'; appointmentId: Id; vehicleId: Id }
  | { type: 'stopUnload'; appointmentId: Id; vehicleId: Id }
  | { type: 'holdUnload'; appointmentId: Id }
  | { type: 'resumeUnload'; appointmentId: Id }
  | { type: 'setVehicleRoles'; vehicleId: Id; roles: TaskType[] }
  | { type: 'setPickZone'; vehicleId: Id; zone: string | null }
  | { type: 'setOneTask'; vehicleId: Id; aisle: string | null }
  | { type: 'setAisleLimits'; aisles: string[]; kp?: number; rt?: number }
  | { type: 'releaseWave'; waveId: Id }
  | { type: 'releaseRoute'; routeId: Id }
  | { type: 'setRoutePaused'; routeId: Id; paused: boolean }
  | { type: 'bumpRoutePick'; routeId: Id }
  | { type: 'departNow'; routeId: Id }
  | { type: 'prioritizePaperwork'; routeId: Id; level: 'urgent' | 'next' }
  | { type: 'movePaperwork'; id: Id; toIndex: number }
  | { type: 'assignRouteDock'; routeId: Id; dockId: Id }
  | { type: 'setWaveMode'; mode: WaveMode }
  | { type: 'setPickAhead'; routes: number }
  | { type: 'setPickThresholds'; locationId: Id; min: number; max: number }
  | { type: 'setPickFaces'; locationId: Id; faces: number }
  | { type: 'assignOperator'; workerId: Id; target: Id | 'office' | null }
  | { type: 'moveWorkerShift'; workerId: Id; shift: Shift }
  | { type: 'orderAgency'; permit: Permit; shift: Shift; count: number }
  | { type: 'dismissWorker'; workerId: Id }
  | { type: 'setInboundWindows'; windows: number[] }
  | { type: 'hireCandidate'; candidateId: Id; shift: Shift };

/** Zamówienie sklepu w migawce: bez pełnych linii, tylko sumy (linii są tysiące dziennie). */
export interface OrderSummary {
  id: Id;
  storeId: Id;
  routeId: Id;
  status: OrderStatus;
  lines: number;
  cartons: number;
  picked: number;
  /** Kartony czekające na dobranie. */
  short: number;
  /** Kartony, które nie pojechały. */
  missing: number;
  /** Brak w magazynie: zamówione, a niezarezerwowane przy alokacji (po puszczeniu fali). */
  noStock: number;
  /** Przyczyny „nie pojechało” (po odjeździe): brak w magazynie, brak na półce, nie zdążyli. */
  lost: { noStock: number; shelf: number; late: number };
  /** Produkty z problemem (brak w magazynie, do dobrania albo nie pojechały) – do listy w UI. */
  problems: ProductProblem[];
}

/** Linia zamówienia z problemem: co, ile zamówiono i zebrano, czego brakuje i dlaczego. */
export interface ProductProblem {
  skuId: Id;
  cartons: number;
  picked: number;
  short: number;
  noStock: number;
  lost: { noStock: number; shelf: number; late: number } | null;
  /** Uzupełnienie tego towaru: brak, czeka na reach trucka, w drodze. */
  replenish: 'none' | 'open' | 'onTheWay';
  /** Pełne palety tego towaru w rezerwie (bez zadania) – czy jest skąd uzupełnić. */
  reservePallets: number;
}

/** Prognoza klienta na jeden dzień wyjazdów. */
export interface ForecastDay {
  day: number;
  waves: Record<WaveKind, number> | null;
}

/** Raport dnia: liczniki, pieniądze i wskaźniki (economy/ledger.ts). */
export interface DayReport {
  book: DayBook;
  money: DayMoney;
  kpi: DayKpi;
}

/** Ekonomia w migawce: saldo i raporty ostatnich dni (bieżący – do tej chwili – na końcu). */
export interface EconomySummary {
  balance: number;
  days: DayReport[];
}

/** Migawka wysyłana co ~150 ms. */
export interface SimSnapshot {
  /** Kolejka uzupełnień (etap 10c): w drodze, potem czekające w kolejności WMS. */
  replenishQueue: ReplenishItem[];
  time: SimTime;
  /** Czas z ułamkiem kroku – od niego UI liczy płynną animację. */
  displayTime: SimTime;
  seed: number;
  paused: boolean;
  speed: Speed;
  stepCount: number;
  demo: boolean;
  vehicles: Equipment[];
  /** Ludzie (pusta lista = świat bez wymogu obsady). */
  workers: Worker[];
  /** Osoby pracujące teraz w biurze – tyle tras z początku kolejki idzie naraz. */
  officeDesks: number;
  /** Prognoza klienta na najbliższe dni wyjazdów (kartony na falę; null = niedziela, bez wyjazdów). */
  forecast: ForecastDay[];
  /** Okna przyjęć (TIR-y na godzinę) dziś i od jutra (gdy gracz zmienił). */
  inboundWindows: number[];
  inboundWindowsNext: number[] | null;
  /** Rynek pracy: kandydaci na dziś. */
  candidates: Candidate[];
  tasks: Task[];
  /** Awizacje (plan dostaw) – kilkanaście dziennie, wysyłane w całości. */
  appointments: InboundAppointment[];
  /** Dyspozytor placu: automat albo ręczny przydział doków. */
  dispatchMode: 'auto' | 'manual';
  trafficScale: number;
  /** Portiernia: co się dzieje z TIR-em po rejestracji (etap 10a). */
  gateMode: GateMode;
  /** Procesy przejęte przez gracza (etap 10a). */
  manual: ManualControl;
  /** Limity alej ustawione przez gracza (brak wpisu = domyślne). */
  aisleLimits: Record<string, AisleLimit>;
  /** Omijanie stojących wózków lewym pasem (przełącznik gracza). */
  overtaking: boolean;
  /** Zamknięte doki przyjęć. */
  closedDocks: Id[];
  /** Fale kompletacji, trasy i zamówienia sklepów (kilkadziesiąt dziennie, wysyłane w całości). */
  waves: Wave[];
  routes: Route[];
  orders: OrderSummary[];
  /** Puszczanie tras: automat, „na czas” (z limitem tras w kompletacji) albo ręcznie. */
  waveMode: WaveMode;
  /** Tryb „na czas”: ile tras naraz w kompletacji. */
  pickAhead: number;
  /** Kolejka do biura wysyłek: pierwsza trasa = jej dokumenty robią się teraz. */
  paperworkQueue: Id[];
  /** Liczenie kompletacji: praca w podstrefach, „skończą o”, ilu KP potrzeba (wms/pickForecast.ts). */
  pickForecast: PickForecast;
  /** Ekonomia: saldo i raporty dni. */
  economy: EconomySummary;
  /** Ruch w hali: kto trzyma który odcinek i kto na które czeka (podgląd „Odcinki”). */
  traffic: { holder: Record<Id, Id>; waiting: Record<Id, string[]> } | null;
  /** Palety i lokacje zmienione od poprzedniej migawki; palety usunięte ze świata osobno. */
  changes: { pallets: Pallet[]; locations: Location[]; removedPallets: Id[] } | null;
}

/**
 * Świat wysyłany raz po starcie: układ hali, lokacje, katalog i palety.
 * Dalej UI dostaje tylko delty w migawkach.
 */
export interface SimWorldData {
  layout: Layout;
  locations: Record<Id, Location>;
  skus: Record<Id, Sku>;
  pallets: Record<Id, Pallet>;
}

export type SimEvent =
  | { type: 'snapshot'; snapshot: SimSnapshot }
  | { type: 'world'; world: SimWorldData }
  | { type: 'notice'; level: 'info' | 'error'; text: string };
