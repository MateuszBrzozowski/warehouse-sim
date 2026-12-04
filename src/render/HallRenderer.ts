// Plan hali w PixiJS. Niezależny od Reacta: komponent tylko tworzy go,
// podaje dane i niszczy. Świat rysujemy w metrach w kontenerze skalowanym
// przez kamerę, a etykiety w warstwie ekranowej, żeby zawsze były ostre.
//
// Sterowanie: kółko – zoom do kursora; przytrzymane kółko – przesuwanie;
// lewy klik – zaznaczenie gniazda albo wózka.

import { groupOfAisle, PICK_SUBZONES } from '../sim/wms/pickZones';
import { aisleLanes } from '../sim/pathing/aisles';
import { Application, Container, Graphics, Text } from 'pixi.js';
import type { Equipment, Id, InboundAppointment, Layout, RackBay, Route, YardTruck } from '../sim/model/types';
import { drawPosition, sampleMotion } from '../sim/movement/motion';
import { truckPlate } from '../sim/plates';
import { specFor } from '../sim/movement/equipment';
import { INBOUND_ZONE, OUTBOUND_BUFFER_ZONE, OUTBOUND_ZONE } from '../sim/worldgen/warehouse';
import { Camera } from './camera';
import { mapAnchor } from './mapAnchor';
import { MotionHistory, nextFrameTime, type PlaybackState } from './playback';
import { drawCells, type TrafficView } from './cellOverlay';
import { buildCells, type CellNet } from '../sim/traffic/cells';
import { buildLayoutGraph } from '../sim/pathing/graph';
import { ZONE_NAMES, readPalette, type Palette } from './palette';

const CLICK_TOLERANCE_PX = 5;
const FOCUS_SCALE = 18; // px/m przy „Idź do lokacji”
const AISLE_LABEL_MIN_SCALE = 6;
const DOCK_LABEL_MIN_SCALE = 7;
const VEHICLE_LABEL_MIN_SCALE = 4;
/** Wózek na swoim postoju: numer od tego przybliżenia (piksele na metr). */
const PARKED_LABEL_MIN_SCALE = 22;
/** Zapas wokół obrysu wózka przy kliknięciu (m) – prostokąt, nie koło: PT przy rampie nie zasłania doku. */
const VEHICLE_HIT_MARGIN_M = 0.15;
/** Zapas wokół obrysu TIR-a przy trafieniu kliknięciem (m) – na parkingu stoją gęsto, więc mały. */
const TRUCK_HIT_MARGIN_M = 0.4;

interface Label {
  text: Text;
  wx: number;
  wy: number;
  minScale: number;
  /** Podpis podstrefy – chowany razem z ramkami. */
  subzone?: boolean;
}

/** Ramki i podpisy podstref: fiolet – nie myli się z kolorami stref, szarymi drogami ani zielenią odcinków. */
const SUBZONE_LINE_COLOR = '#7c4dff';

/** Status alei kompletacji na planie: nic nie trzeba, ktoś przypisany, praca bez nikogo. */
export type AisleStatus = 'idle' | 'staffed' | 'nobody';
const AISLE_STATUS_COLOR: Record<AisleStatus, string | null> = { idle: null, staffed: '#3fa66b', nobody: '#e0392b' };
/** Pół szerokości pasa alei na planie (m): sama aleja i fronty regałów, bez styku z sąsiednią. */
const AISLE_BAND_HALF_M = 2.4;

export interface HallRendererOptions {
  onBayClick: (bayId: Id | null) => void;
  onVehicleClick: (vehicleId: Id) => void;
  /** Dwuklik w wózek: kamera na nim i za nim. */
  onVehicleDoubleClick: (vehicleId: Id) => void;
  /** Klik w TIR-a: id awizacji (dostawa) albo trasy (wysyłka). */
  onTruckClick: (truckId: Id) => void;
  /** Klik w podstrefę kompletacji (alejka albo podpis, nie gniazdo). */
  /** Klik w aleję kompletacji (`aisle`) albo w podpis grupy alej (`group`) – otwiera tablet. */
  onPickAreaClick?: (hit: { aisle: string } | { group: string }) => void;
  /** Klik w dok (kwadrat PZ albo WZ przy ścianie): id doku i miejsce kliknięcia na ekranie. */
  onDockClick?: (dockId: Id, sx: number, sy: number) => void;
  /** Klik w biuro (obszar „Biuro i socjal”): miejsce kliknięcia na ekranie. */
  onOfficeClick?: (sx: number, sy: number) => void;
}

/** Naczepa 13,6 m mieści 33 palety EUR. */
const TRAILER_PALLETS = 33;

export interface YardState {
  appointments: InboundAppointment[];
  /** Trasy – TIR-y wysyłkowe (pusta naczepa do załadunku). */
  routes: Route[];
  /** Ile palet jest jeszcze na naczepie przy danym doku. */
  trailerPallets: Record<Id, number>;
  closedDocks: Id[];
  selectedAppointmentId: Id | null;
  /** Seed świata – z niego tablice rejestracyjne TIR-ów. */
  seed: number;
  /** Etap trasy na doku WZ (kolor i litera), gdy jej TIR stoi pod rampą. */
  routeDockStages?: Record<Id, RouteDockStage>;
}

/** strefy = kolor strefy; zapełnienie = ten sam kolor, tym mocniejszy, im więcej palet w gnieździe. */
export type ColorMode = 'zones' | 'fill';

/** Zegar symulacji z ostatniej migawki – z niego liczymy czas każdej klatki. */
export interface SimClock {
  displayTime: number;
  receivedAt: number; // performance.now()
  speed: number;
  paused: boolean;
}

export type FocusTarget = { bayId: Id } | { x: number; y: number };

const SKU_MARK_COLOR = '#2fbf71';
/** Rozlokowanie ręczne: gniazdo kompletacyjne towaru (fiolet) i miejsce proponowane przez WMS (niebieski). */
const PUTAWAY_PICK_COLOR = '#c13cff';
const PUTAWAY_PROPOSAL_COLOR = '#2f6fdf';
const TRUCK_COLOR = '#f2b705';
const CAB_COLOR = '#c0392b';
const PALLET_TRUCK_COLOR = '#3fb5c9';
const ORDER_PICKER_COLOR = '#9b6fd6';
const EMPTY_PICK_COLOR = '#e03b2f';
/** Jedno miejsce towaru puste, towar jest obok – ostrzeżenie, łagodniejsze niż czerwony alarm. */
const LOW_PICK_COLOR = '#e0a83a';
const TRUCK_DARK = '#3a3f47';
const PALLET_COLOR = '#b07d4f';
const ROUTE_COLOR = '#2f6fdf';
const SELECTED_ROUTE_COLOR = '#f2a93b';
/**
 * Etap dostawy na doku PZ (2.12): kolor kwadratu doku i litera przy numerze.
 * C – TIR czeka na rozładunek, R – rozładunek, K – kontrola, P – dokumenty PZ.
 * Etap trasy na doku WZ (3.12) – liczy go widok (ui/routeDockStage.ts), TIR stoi pod rampą:
 * W – czeka, kompletacja trwa, nikt nie ładuje; Z – ładują, kompletacja jeszcze trwa;
 * G – wszystko skompletowane, nikt nie ładuje (trzeba dać paleciak); Ł – wszystko skompletowane,
 * trwa załadunek; D – dokumenty WZ (do zlecenia albo w biurze).
 */
export type RouteDockStage = 'W' | 'Z' | 'G' | 'Ł' | 'D';
type DockStage = 'C' | 'R' | 'K' | 'P' | RouteDockStage;
const DOCK_STAGE_COLORS: Record<DockStage, string> = {
  C: '#9aa3ad',
  R: '#16357a',
  K: '#8e44ad',
  P: '#e6b800',
  W: '#9aa3ad',
  Z: '#1f8a8a',
  G: '#d94a3d',
  Ł: '#16357a',
  D: '#e6b800',
};
/** Palety w pasie bufora: czeka na kontrolę (fiolet), sprawdzona – czeka na rozlokowanie (zieleń). */
const BUFFER_CHECK_COLOR = '#8e44ad';
const BUFFER_PUTAWAY_COLOR = '#22a045';
/** Reach truck już jedzie po paletę (rozlokowanie w trakcie). */
const BUFFER_TAKEN_COLOR = '#c8ced6';
/** Jedno miejsce na paletę w pasie bufora (m). */
export interface BufferSpot {
  x: number;
  y: number;
  w: number;
  h: number;
}

function dockStageOf(a: InboundAppointment): DockStage | null {
  if (!a.dockId) return null;
  if (a.status === 'atDock') return 'C';
  if (a.status === 'unloading') return a.unloadedAt ? 'K' : 'R';
  if (a.status === 'checked') return 'P';
  return null;
}

/** Dwa kliknięcia w wózek w tym czasie (ms) to dwuklik. */
const DOUBLE_CLICK_MS = 400;

interface VehicleSprite {
  root: Container;
  pallet: Graphics;
  label: Text;
}

export class HallRenderer {
  private readonly options: HallRendererOptions;
  private readonly palette: Palette;
  private readonly camera = new Camera();
  private app: Application | null = null;
  private destroyed = false;
  private removeInput: (() => void) | null = null;

  private readonly world = new Container();
  private readonly floor = new Graphics();
  private readonly bays = new Graphics();
  private readonly skuMarks = new Graphics();
  private readonly emptyPickMarks = new Graphics();
  private readonly highlight = new Graphics();
  /** Rozlokowanie ręczne (etap 10b): gniazdo kompletacyjne towaru i miejsce proponowane przez WMS. */
  private readonly putawayMarks = new Graphics();
  private putawayPickBayIds: Id[] = [];
  private putawayProposalBayId: Id | null = null;
  private readonly routes = new Graphics();
  /** Przerywane ramki podstref kompletacji. */
  private readonly subzoneLines = new Graphics();
  /** Statusy alej kompletacji (przełącznik „Statusy alej”): kolor całej alei. */
  private readonly aisleStatusLayer = new Graphics();
  /** Obwódka alei pod kursorem – sygnał, że klik otworzy tablet. */
  private readonly aisleHoverLayer = new Graphics();
  private aisleStatus = new Map<string, AisleStatus>();
  private showAisleStatus = false;
  private hoverAisle: string | null = null;
  /** Trasa zaznaczonego wózka – widoczna zawsze, także przy wyłączonych „Trasach”. */
  private readonly selectedRoute = new Graphics();
  /** Wózek, za którym jedzie kamera (dwuklik); przesunięcie widoku albo „Pokaż całą halę” kończy. */
  private followId: Id | null = null;
  private readonly cellLayer = new Graphics();
  private readonly laneLines = new Graphics();
  private showCells = false;
  private showSubzones = true;
  private cellNet: CellNet | null = null;
  private trafficView: TrafficView | null = null;
  private readonly yardFloor = new Graphics();
  private readonly dockState = new Graphics();
  private dockStages = new Map<Id, DockStage>();
  /** Numery doków (podpisy) – przy PZ dochodzi litera etapu. */
  private dockLabels = new Map<Id, { text: Text; number: number }>();
  private readonly bufferMarks = new Graphics();
  private bufferCheck: BufferSpot[] = [];
  private bufferPutaway: BufferSpot[] = [];
  private bufferTaken: BufferSpot[] = [];
  /** Doki, przy których TIR czeka na decyzję gracza o dokumentach (etap 10a) – migają. */
  private readonly dockAlerts = new Graphics();
  private dockAlertIds: Id[] = [];
  private readonly trucks = new Graphics();
  private readonly vehicleLayer = new Container();
  private readonly vehicleRing = new Graphics();
  private readonly labelLayer = new Container();
  private readonly vehicleLabelLayer = new Container();
  private labels: Label[] = [];
  private tooltip: Text | null = null;

  private layout: Layout | null = null;
  private bayList: RackBay[] = [];
  private selectedBayId: Id | null = null;
  private colorMode: ColorMode = 'zones';
  private bayFill: Record<Id, number> = {};
  private skuBayIds: Id[] = [];
  /** Gniazda z miejscem kompletacyjnym wybranego towaru – fioletowa poświata zamiast zielonej. */
  private skuPickBayIds: Id[] = [];
  private emptyPickBayIds: Id[] = [];
  /** Zapchane stanowiska P&D: komplet palet i nikt po nie nie jedzie (etap 10d). */
  private jammedHandoverBayIds: Id[] = [];
  private lowPickBayIds: Id[] = [];
  private pendingFocus: FocusTarget | null = null;
  private userMovedCamera = false;

  private vehicles: Equipment[] = [];
  private clock: SimClock | null = null;
  private playback: PlaybackState = { lastFrame: null };
  private motionHistory = new MotionHistory();
  private sprites = new Map<Id, VehicleSprite>();
  private selectedVehicleId: Id | null = null;
  /** Pozycje wózków z ostatniej klatki – do trafiania kliknięciem. */
  private vehiclePositions = new Map<Id, { x: number; y: number; heading: number; halfL: number; halfW: number }>();

  constructor(options: HallRendererOptions) {
    this.options = options;
    this.palette = readPalette();
  }

  async mount(el: HTMLElement): Promise<void> {
    const app = new Application();
    try {
      await app.init({
        resizeTo: el,
        antialias: true,
        autoDensity: true,
        resolution: window.devicePixelRatio || 1,
        background: this.palette.background,
      });
    } catch (err) {
      console.error('Nie udało się uruchomić PixiJS', err);
      return;
    }
    // StrictMode albo szybkie odmontowanie: destroy() przyszło w trakcie init.
    if (this.destroyed) {
      app.destroy(true, { children: true });
      return;
    }

    this.app = app;
    el.appendChild(app.canvas);
    // Znaczniki towaru nad gniazdami: cienka ramka i lekka poświata (4.12 – gruba obwódka spod spodu była brzydka).
    this.world.addChild(
      this.yardFloor,
      this.floor,
      this.laneLines,
      this.dockState,
      this.trucks,
      this.dockAlerts,
      this.bays,
      this.skuMarks,
      this.aisleStatusLayer,
      this.subzoneLines,
      this.aisleHoverLayer,
      this.emptyPickMarks,
      this.bufferMarks,
      this.highlight,
      this.putawayMarks,
      this.routes,
      this.selectedRoute,
      this.cellLayer,
      this.vehicleRing,
      this.vehicleLayer,
    );
    app.stage.addChild(this.world, this.labelLayer, this.vehicleLabelLayer);

    this.tooltip = new Text({
      text: '',
      style: { fontFamily: 'system-ui, sans-serif', fontSize: 12, fill: this.palette.text },
    });
    this.tooltip.visible = false;
    app.stage.addChild(this.tooltip);

    this.removeInput = this.bindInput(app.canvas);
    app.renderer.on('resize', () => {
      if (!this.userMovedCamera) this.fitToHall(false);
      else this.applyCamera();
    });
    app.ticker.add(() => {
      this.updateDockAlerts();
      this.updateVehicles();
      this.followCamera();
      // Okienka doku i TIR-a jadą razem z mapą i z TIR-em.
      mapAnchor.frame();
    });
    mapAnchor.setView({
      worldToScreen: (x, y) => this.camera.worldToScreen(x, y),
      truckPosition: (id) => {
        const q = this.truckPositions.get(id);
        return q ? this.camera.worldToScreen(q.x, q.y) : undefined;
      },
    });

    this.redrawLayout();
    this.redrawHighlight();
    this.redrawSkuMarks();
    this.redrawEmptyPicks();
    if (this.pendingFocus) this.focus(this.pendingFocus);
  }

  destroy(): void {
    if (this.app) mapAnchor.setView(null);
    this.destroyed = true;
    this.removeInput?.();
    this.removeInput = null;
    this.app?.destroy(true, { children: true });
    this.app = null;
  }

  /** Szare linie pasów jazdy: widoczne / ukryte. */
  setShowLanes(show: boolean): void {
    this.laneLines.visible = show;
  }

  /** Trasy wózków (to, co zostało do przejechania): widoczne / ukryte. */
  setShowRoutes(show: boolean): void {
    this.routes.visible = show;
  }

  /** Ramki i podpisy podstref (grup alej) kompletacji: widoczne / ukryte. */
  setShowSubzones(show: boolean): void {
    this.showSubzones = show;
    this.subzoneLines.visible = show;
    this.applyCamera();
  }

  /** Statusy alej (kolor całej alei): widoczne / ukryte. */
  setShowAisleStatus(show: boolean): void {
    this.showAisleStatus = show;
    this.redrawAisleStatus();
  }

  /** Status każdej alei kompletacji (liczony w UI z przydziału KP i pracy). */
  setAisleStatus(status: Map<string, AisleStatus>): void {
    this.aisleStatus = status;
    if (this.showAisleStatus) this.redrawAisleStatus();
  }

  /** Pas alei na planie: aleja z frontami regałów po obu stronach (osie alej co 5,4 m). */
  private aisleBand(key: string): { x: number; y: number; w: number; h: number } | null {
    if (!this.layout) return null;
    const a = aisleLanes(this.layout).find((l) => l.key === key);
    return a ? { x: a.x1, y: a.y - AISLE_BAND_HALF_M, w: a.x2 - a.x1, h: 2 * AISLE_BAND_HALF_M } : null;
  }

  private redrawAisleStatus(): void {
    const g = this.aisleStatusLayer;
    g.clear();
    if (!this.showAisleStatus) return;
    for (const [key, st] of this.aisleStatus) {
      const color = AISLE_STATUS_COLOR[st];
      const b = color ? this.aisleBand(key) : null;
      if (b && color) g.rect(b.x, b.y, b.w, b.h).fill({ color, alpha: 0.28 });
    }
  }

  private setHoverAisle(key: string | null): void {
    if (key === this.hoverAisle) return;
    this.hoverAisle = key;
    const g = this.aisleHoverLayer;
    g.clear();
    const b = key ? this.aisleBand(key) : null;
    if (b) g.rect(b.x, b.y, b.w, b.h).fill({ color: '#ffd23f', alpha: 0.1 }).stroke({ width: 0.35, color: '#ffd23f', alpha: 0.95 });
  }

  /** Podgląd odcinków ruchu: włączony / wyłączony. */
  setShowCells(show: boolean): void {
    this.showCells = show;
    this.redrawCells();
  }

  /** Zajętość odcinków z migawki. */
  setTraffic(view: TrafficView | null): void {
    this.trafficView = view;
    if (this.showCells) this.redrawCells();
  }

  private redrawCells(): void {
    if (!this.showCells || !this.layout) {
      this.cellLayer.clear();
      return;
    }
    this.cellNet ??= buildCells(buildLayoutGraph(this.layout));
    drawCells(this.cellLayer, this.cellNet, this.trafficView);
  }

  setLayout(layout: Layout): void {
    this.layout = layout;
    this.cellNet = null;
    this.bayList = Object.values(layout.bays);
    this.userMovedCamera = false;
    this.redrawLayout();
  }

  setSelection(bayId: Id | null): void {
    this.selectedBayId = bayId;
    this.redrawHighlight();
  }

  setColorMode(mode: ColorMode, bayFill: Record<Id, number>): void {
    this.colorMode = mode;
    this.bayFill = bayFill;
    this.redrawBays();
  }

  /** Gniazda, w których leży wybrany towar (zielona obwódka). */
  /** Wskazywanie miejsca palecie z bufora: obwódka gniazda kompletacyjnego jej towaru i propozycji WMS. */
  setPutawayMarks(pickBayIds: Id[], proposalBayId: Id | null): void {
    this.putawayPickBayIds = pickBayIds;
    this.putawayProposalBayId = proposalBayId;
    this.redrawPutawayMarks();
  }

  private redrawPutawayMarks(): void {
    this.putawayMarks.clear();
    if (!this.layout) return;
    const frame = (id: Id, color: string, m: number) => {
      const b = this.layout!.bays[id];
      if (b) this.putawayMarks.rect(b.x - m, b.y - m, b.w + 2 * m, b.h + 2 * m).stroke({ width: 0.4, color });
    };
    if (this.putawayProposalBayId) frame(this.putawayProposalBayId, PUTAWAY_PROPOSAL_COLOR, 0.45);
    for (const id of this.putawayPickBayIds) frame(id, PUTAWAY_PICK_COLOR, 0.6);
  }

  setSkuBays(bayIds: Id[], pickBayIds: Id[] = []): void {
    this.skuBayIds = bayIds;
    this.skuPickBayIds = pickBayIds;
    this.redrawSkuMarks();
  }

  /**
   * Puste miejsca kompletacyjne: czerwona obwódka – towaru nie ma na żadnym jego miejscu (kompletatorzy
   * nic nie zbiorą); pomarańczowa – jedno miejsce puste, ale towar stoi na sąsiednim.
   */
  setEmptyPickBays(bayIds: Id[], lowBayIds: Id[] = []): void {
    this.emptyPickBayIds = bayIds;
    this.lowPickBayIds = lowBayIds;
    this.redrawEmptyPicks();
  }

  /** Zapchane P&D (wszystkie miejsca zajęte, nikt nie podejmuje palety) – czerwona obwódka. */
  setJammedHandovers(bayIds: Id[]): void {
    this.jammedHandoverBayIds = bayIds;
    this.redrawEmptyPicks();
  }

  setVehicles(vehicles: Equipment[], clock: SimClock): void {
    this.vehicles = vehicles;
    this.clock = clock;
    for (const v of vehicles) this.motionHistory.update(v.id, v.motion);
  }

  /** Stan placu: TIR-y (z planem ruchu), ładunek na naczepach, zamknięte doki, zaznaczony TIR. */
  setYardState(state: YardState): void {
    const stages = new Map<Id, DockStage>();
    for (const a of state.appointments) {
      const s = dockStageOf(a);
      if (s) stages.set(a.dockId!, s);
    }
    for (const [dockId, s] of Object.entries(state.routeDockStages ?? {})) stages.set(dockId, s);
    const key = (m: Map<Id, DockStage>) => [...m].map(([d, s]) => `${d}:${s}`).sort().join(',');
    const docksChanged = state.closedDocks.join(',') !== this.yardState.closedDocks.join(',') || key(stages) !== key(this.dockStages);
    this.yardState = state;
    this.dockStages = stages;
    for (const a of state.appointments) if (a.truck) this.motionHistory.update(`truck:${a.id}`, a.truck.motion);
    for (const r of state.routes) if (r.truck) this.motionHistory.update(`truck:${r.id}`, r.truck.motion);
    if (docksChanged) this.redrawDockState();
  }

  /** Palety w pasach bufora przyjęć (2.12): miejsca z paletą do kontroli i z paletą do rozlokowania. */
  setBufferMarks(check: BufferSpot[], putaway: BufferSpot[], taken: BufferSpot[] = []): void {
    this.bufferCheck = check;
    this.bufferPutaway = putaway;
    this.bufferTaken = taken;
    this.redrawBufferMarks();
  }

  private redrawBufferMarks(): void {
    this.bufferMarks.clear();
    const mark = (spots: BufferSpot[], color: string) => {
      for (const r of spots) this.bufferMarks.rect(r.x + 0.1, r.y + 0.08, r.w - 0.2, r.h - 0.16).stroke({ width: 0.16, color });
    };
    mark(this.bufferCheck, BUFFER_CHECK_COLOR);
    mark(this.bufferPutaway, BUFFER_PUTAWAY_COLOR);
    mark(this.bufferTaken, BUFFER_TAKEN_COLOR);
  }

  private yardState: YardState = { appointments: [], routes: [], trailerPallets: {}, closedDocks: [], selectedAppointmentId: null, seed: 0 };
  private truckPositions = new Map<Id, { x: number; y: number; heading: number }>();
  /** TIR pod kursorem (animowana obwódka – widać, w co się kliknie). */
  private hoverTruckId: Id | null = null;
  /** TIR z otwartym okienkiem (stała obwódka). */
  private selectedTruckId: Id | null = null;

  setSelectedTruck(id: Id | null): void {
    this.selectedTruckId = id;
  }

  /** Plac: asfalt, aleja i droga, portiernia, stanowiska parkingu, plac manewrowy. */
  private redrawYard(): void {
    const g = this.yardFloor;
    g.clear();
    const y = this.layout?.yard;
    if (!y || y.bounds.w === 0) return;
    const p = this.palette;
    const b = y.bounds;
    g.rect(b.x, b.y, b.w, b.h).fill({ color: '#8a919b', alpha: 0.18 }).stroke({ width: 0.3, color: p.muted, alpha: 0.5 });
    // Utwardzenie poza placem przyjęć: pas pod halą i podjazdy pod doki WZ.
    for (const a of y.aprons) g.rect(a.x, a.y, a.w, a.h).fill({ color: '#8a919b', alpha: 0.18 });
    // Plac manewrowy przed dokami PZ.
    const berths = Object.values(y.dockBerth);
    const approaches = Object.values(y.dockApproach);
    if (berths.length) {
      const minY = Math.min(...berths.map((q) => q.y)) - 4;
      const maxY = Math.max(...berths.map((q) => q.y)) + 14;
      const minX = Math.min(...approaches.map((q) => q.x)) - y.truck.cabM - 2;
      g.rect(minX, minY, -minX - 0.3, maxY - minY).fill({ color: '#8a919b', alpha: 0.12 });
    }
    // Aleja placu: dwa pasy (wjazd po prawej, na północ; wyjazd po lewej), przerywana linia środkowa.
    const half = Math.abs(y.laneInX - y.laneX) * 2;
    g.rect(y.laneX - half, 6, 2 * half, b.y + b.h - 6).fill({ color: '#6b7480', alpha: 0.22 });
    for (let yy = 8; yy < b.y + b.h; yy += 6) g.moveTo(y.laneX, yy).lineTo(y.laneX, yy + 3);
    g.stroke({ width: 0.2, color: '#ffffff', alpha: 0.7 });
    // Strzałki kierunku na obu pasach.
    for (let yy = 30; yy < b.y + b.h - 20; yy += 40) {
      g.poly([y.laneInX, yy, y.laneInX - 0.7, yy + 1.6, y.laneInX + 0.7, yy + 1.6]).fill({ color: '#ffffff', alpha: 0.7 });
      g.poly([y.laneOutX, yy + 1.6, y.laneOutX - 0.7, yy, y.laneOutX + 0.7, yy]).fill({ color: '#ffffff', alpha: 0.7 });
    }
    // Droga do doków WZ: od skrzyżowania w prawo pod halą, potem w górę wzdłuż prawej ściany.
    const r = y.serviceRoad;
    if (r.x !== 0) {
      g.rect(y.laneX + half, r.y - half, r.x - y.laneX, 2 * half).fill({ color: '#6b7480', alpha: 0.22 });
      g.rect(r.x - half, r.topY, 2 * half, r.y - r.topY - half).fill({ color: '#6b7480', alpha: 0.22 });
      for (let xx = y.laneX + half + 2; xx < r.x - half - 2; xx += 6) g.moveTo(xx, r.y).lineTo(xx + 3, r.y);
      for (let yy = r.y - half - 2; yy > r.topY + 2; yy -= 6) g.moveTo(r.x, yy).lineTo(r.x, yy - 3);
      g.stroke({ width: 0.2, color: '#ffffff', alpha: 0.7 });
      // Strzałki: na wschód i na północ (dojazd), na zachód i na południe (powrót).
      for (let xx = y.laneX + 20; xx < r.x - 20; xx += 40) {
        g.poly([xx + 1.6, r.eastY, xx, r.eastY - 0.7, xx, r.eastY + 0.7]).fill({ color: '#ffffff', alpha: 0.7 });
        g.poly([xx, r.westY, xx + 1.6, r.westY - 0.7, xx + 1.6, r.westY + 0.7]).fill({ color: '#ffffff', alpha: 0.7 });
      }
      for (let yy = r.y - 20; yy > r.topY + 10; yy -= 40) {
        g.poly([r.northX, yy, r.northX - 0.7, yy + 1.6, r.northX + 0.7, yy + 1.6]).fill({ color: '#ffffff', alpha: 0.7 });
        g.poly([r.southX, yy + 1.6, r.southX - 0.7, yy, r.southX + 0.7, yy]).fill({ color: '#ffffff', alpha: 0.7 });
      }
    }
    // Portiernia i dwa szlabany: wjazd i wyjazd.
    g.rect(y.gateBox.x, y.gateBox.y, y.gateBox.w, y.gateBox.h).fill({ color: '#e0892b', alpha: 0.8 }).stroke({ width: 0.2, color: p.text });
    const barY = y.gate.y + 5;
    g.moveTo(y.laneX - half, barY).lineTo(y.laneX - 0.2, barY).stroke({ width: 0.45, color: '#d94a3d' });
    g.moveTo(y.laneX + 0.2, barY).lineTo(y.laneX + half, barY).stroke({ width: 0.45, color: '#d94a3d' });
    // Stanowiska parkingu.
    const L = y.truck.cabM + y.truck.trailerM + 1;
    const W = y.truck.widthM + 1.6;
    for (const s of y.parking) {
      g.rect(s.x - L / 2, s.y - W / 2, L, W).stroke({ width: 0.15, color: p.text, alpha: 0.45 });
    }
  }

  /** Doki do mignięcia: TIR czeka, aż gracz zleci dokumenty PZ albo WZ. */
  setDockAlerts(dockIds: Id[]): void {
    this.dockAlertIds = dockIds;
    if (dockIds.length === 0) this.dockAlerts.clear();
  }

  /** Miganie doków (co klatkę): rozjaśnienie kwadratu doku i żółta ramka, pulsujące ok. raz na sekundę. */
  private updateDockAlerts(): void {
    if (!this.layout || this.dockAlertIds.length === 0) return;
    const g = this.dockAlerts;
    g.clear();
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 160);
    for (const id of this.dockAlertIds) {
      const d = this.layout.docks.find((x) => x.id === id);
      if (!d) continue;
      g.rect(d.x, d.y, d.w, d.h).fill({ color: '#ffffff', alpha: 0.15 + 0.55 * pulse });
      g.rect(d.x - 0.4, d.y - 0.4, d.w + 0.8, d.h + 0.8).stroke({ width: 0.6, color: '#ffd400', alpha: 0.4 + 0.6 * pulse });
    }
  }

  /** Zamknięte doki – szare, przekreślone. Doki PZ z TIR-em – kolor etapu i litera przy numerze. */
  private redrawDockState(): void {
    const g = this.dockState;
    g.clear();
    if (!this.layout) return;
    for (const d of this.layout.docks) {
      const stage = this.dockStages.get(d.id);
      const label = this.dockLabels.get(d.id);
      if (label) label.text.text = stage ? `${label.number} ${stage}` : String(label.number);
      if (this.yardState.closedDocks.includes(d.id)) {
        g.rect(d.x, d.y, d.w, d.h).fill({ color: '#8a8f98' });
        g.moveTo(d.x, d.y).lineTo(d.x + d.w, d.y + d.h).stroke({ width: 0.25, color: '#ffffff' });
      } else if (stage) {
        g.rect(d.x, d.y, d.w, d.h).fill({ color: DOCK_STAGE_COLORS[stage] });
      }
    }
  }

  /** TIR-y na placu: ciągnik + naczepa z ładunkiem, co klatkę według planu ruchu. */
  private updateTrucks(t: number): void {
    const g = this.trucks;
    g.clear();
    this.truckPositions.clear();
    const y = this.layout?.yard;
    if (!y) return;
    const c = this.camera;
    const { cabM, trailerM, widthM } = y.truck;
    const L = cabM + trailerM;
    const seen = new Set<Id>();

    // Wnętrze naczepy widać tylko pod dokiem (otwarte drzwi). Na placu i w drodze naczepa jest
    // zamknięta, żeby z wyglądu nie dało się poznać, czy TIR wiezie dostawę, czy przyjechał po trasę –
    // gracz ma to przeczytać przy rejestracji (etap 10a).
    const items: { id: Id; truck: YardTruck; fill: number }[] = [];
    for (const a of this.yardState.appointments) {
      if (!a.truck) continue;
      const total = a.expected.reduce((n, l) => n + l.pallets, 0);
      const onTrailer = a.truck.stage === 'docked' ? (this.yardState.trailerPallets[a.dockId ?? ''] ?? 0) : 0;
      items.push({ id: a.id, truck: a.truck, fill: total ? Math.min(1, onTrailer / total) : 0 });
    }
    // Naczepa trasy zapełnia się przy załadunku (od czoła, w głąb).
    for (const r of this.yardState.routes) {
      if (!r.truck) continue;
      const loaded = r.truck.stage === 'docked' ? (this.yardState.trailerPallets[r.dockId ?? ''] ?? 0) : 0;
      items.push({ id: r.id, truck: r.truck, fill: Math.min(1, loaded / TRAILER_PALLETS) });
    }

    for (const { id, truck, fill } of items) {
      const a = { id };
      // Poza mapą: odjechał albo stoi na parkingu zewnętrznym / jedzie stamtąd.
      if (truck.stage === 'gone' || truck.stage === 'external' || truck.stage === 'returning') continue;
      const motion = this.motionHistory.planAt(`truck:${a.id}`, truck.motion, t);
      const s = motion ? sampleMotion(motion, t) : { x: truck.x, y: truck.y, heading: truck.heading };
      seen.add(a.id);
      this.truckPositions.set(a.id, { x: s.x, y: s.y, heading: s.heading });
      const cos = Math.cos(s.heading);
      const sin = Math.sin(s.heading);
      // Prostokąt w układzie pojazdu (u wzdłuż, v w poprzek; przód = +u) → wielokąt na planie.
      const box = (u0: number, u1: number, v0: number, v1: number) =>
        [
          [u0, v0],
          [u1, v0],
          [u1, v1],
          [u0, v1],
        ].flatMap(([u, v]) => [s.x + u * cos - v * sin, s.y + u * sin + v * cos]);
      const rear = -L / 2;
      const trailerEnd = rear + trailerM;
      // Naczepa i ładunek (palety ubywają od tyłu, od strony rampy).
      g.poly(box(rear, trailerEnd, -widthM / 2, widthM / 2)).fill({ color: '#eef0f3' }).stroke({ width: 0.12, color: '#5b626b' });
      if (fill > 0) {
        g.poly(box(trailerEnd - trailerM * fill + 0.2, trailerEnd - 0.2, -widthM / 2 + 0.25, widthM / 2 - 0.25)).fill({
          color: PALLET_COLOR,
          alpha: 0.9,
        });
      }
      // Ciągnik widziany z góry: kabina tuż przed naczepą (siodło jest pod naczepą),
      // dach z owiewką, szyba z przodu i lusterka po bokach.
      const cabStart = L / 2 - Math.min(2.4, cabM);
      g.poly(box(trailerEnd, cabStart, -widthM / 2 + 0.35, widthM / 2 - 0.35)).fill({ color: TRUCK_DARK }); // szczelina z podwoziem
      g.poly(box(cabStart, L / 2, -widthM / 2, widthM / 2)).fill({ color: CAB_COLOR }).stroke({ width: 0.08, color: TRUCK_DARK });
      g.poly(box(cabStart + 0.15, L / 2 - 0.55, -widthM / 2 + 0.3, widthM / 2 - 0.3)).fill({ color: '#e05a4a' }); // dach
      g.poly(box(L / 2 - 0.45, L / 2 - 0.1, -widthM / 2 + 0.2, widthM / 2 - 0.2)).fill({ color: '#bcd7f2' }); // szyba
      g.poly(box(L / 2 - 0.6, L / 2 - 0.35, -widthM / 2 - 0.25, -widthM / 2)).fill({ color: TRUCK_DARK }); // lusterka
      g.poly(box(L / 2 - 0.6, L / 2 - 0.35, widthM / 2, widthM / 2 + 0.25)).fill({ color: TRUCK_DARK });

      // Bez tablicy nad ciężarówką (3.12, gracz: zasłaniała i myliła kliknięcia) – tablica jest na karcie TIR-a.
      // Obwódka: pod kursorem pulsuje (w co kliknę), z otwartym okienkiem – stała.
      const hover = a.id === this.hoverTruckId;
      if (hover || a.id === this.selectedTruckId) {
        const pad = 0.45;
        const pulse = hover ? 0.55 + 0.45 * Math.sin(performance.now() / 160) : 1;
        g.poly(box(-L / 2 - pad, L / 2 + pad, -widthM / 2 - pad, widthM / 2 + pad)).stroke({
          width: Math.max(0.18, 2.2 / c.scale),
          color: hover ? '#ffd23f' : '#4aa3ff',
          alpha: pulse,
        });
      }
    }
    if (this.hoverTruckId && !seen.has(this.hoverTruckId)) this.hoverTruckId = null;
  }

  /** TIR pod kursorem: punkt w obrysie (z małym zapasem), przy kilku – ten, którego oś jest najbliżej. */
  private truckAt(sx: number, sy: number): Id | null {
    const y = this.layout?.yard;
    if (!y) return null;
    const p = this.camera.screenToWorld(sx, sy);
    const halfL = (y.truck.cabM + y.truck.trailerM) / 2 + TRUCK_HIT_MARGIN_M;
    const halfW = y.truck.widthM / 2 + TRUCK_HIT_MARGIN_M;
    let best: Id | null = null;
    let bestV = Infinity;
    for (const [id, q] of this.truckPositions) {
      const dx = p.x - q.x;
      const dy = p.y - q.y;
      const u = dx * Math.cos(q.heading) + dy * Math.sin(q.heading);
      const v = Math.abs(-dx * Math.sin(q.heading) + dy * Math.cos(q.heading));
      if (Math.abs(u) <= halfL && v <= halfW && v < bestV) {
        best = id;
        bestV = v;
      }
    }
    return best;
  }

  setSelectedVehicle(id: Id | null): void {
    this.selectedVehicleId = id;
  }

  focus(target: FocusTarget): void {
    if (!this.app || !this.layout) {
      this.pendingFocus = target;
      return;
    }
    let x: number;
    let y: number;
    if ('bayId' in target) {
      const bay = this.layout.bays[target.bayId];
      if (!bay) return;
      x = bay.x + bay.w / 2;
      y = bay.y + bay.h / 2;
    } else {
      ({ x, y } = target);
    }
    this.pendingFocus = null;
    this.followId = null;
    const scale = Math.max(this.camera.scale, FOCUS_SCALE);
    this.camera.centerOn(x, y, this.app.screen.width, this.app.screen.height, scale);
    this.userMovedCamera = true;
    this.applyCamera();
  }

  /** Kamera na wózku i za nim, aż gracz przesunie widok albo pokaże całą halę. */
  followVehicle(id: Id): void {
    if (!this.app) return;
    this.followId = id;
    const at = this.vehiclePositions.get(id);
    const scale = Math.max(this.camera.scale, FOCUS_SCALE);
    if (at) this.camera.centerOn(at.x, at.y, this.app.screen.width, this.app.screen.height, scale);
    else this.camera.scale = scale;
    this.userMovedCamera = true;
    this.applyCamera();
  }

  /** Pokazuje całą halę. userAction = true, gdy kliknął gracz (wtedy resize znowu dopasowuje). */
  fitToHall(userAction = true): void {
    if (!this.app || !this.layout) return;
    // Hala z placem po lewej, drogą pod halą i podjazdami pod doki WZ po prawej.
    const yard = this.layout.yard;
    const left = Math.min(0, yard.bounds.x);
    const right = Math.max(this.layout.width, ...yard.aprons.map((a) => a.x + a.w));
    const bottom = Math.max(this.layout.depth, ...yard.aprons.map((a) => a.y + a.h));
    const fitScale = this.camera.fit(
      { x: left, y: 0, w: right - left, h: bottom },
      this.app.screen.width,
      this.app.screen.height,
    );
    this.camera.minScale = fitScale * 0.5;
    if (userAction) {
      this.userMovedCamera = false;
      this.followId = null;
    }
    this.applyCamera();
  }

  // --- rysowanie hali ---

  private redrawLayout(): void {
    if (!this.app || !this.layout) return;
    const { layout, palette: p } = this;

    this.floor.clear();
    this.floor.rect(0, 0, layout.width, layout.depth).fill(p.floor).stroke({ width: 0.6, color: p.wall });
    for (const a of layout.areas) {
      this.floor.rect(a.x, a.y, a.w, a.h).fill({ color: p.areas[a.kind], alpha: 0.14 });
      this.floor.rect(a.x, a.y, a.w, a.h).stroke({ width: 0.25, color: p.areas[a.kind], alpha: 0.6 });
    }
    // Tory jazdy (prawe pasy) z grafu: delikatne linie, którędy naprawdę jeżdżą wózki.
    this.laneLines.clear();
    const graph = (this.cellNet ??= buildCells(buildLayoutGraph(layout))).graph;
    for (const t of graph.tracks) {
      if (t.nodes.length < 2) continue;
      const a = graph.nodes[t.nodes[0]];
      const b = graph.nodes[t.nodes[t.nodes.length - 1]];
      this.laneLines.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 0.12, color: p.muted, alpha: 0.35 });
    }
    for (const [axis, { from, to }] of graph.deadEnds) {
      const f = graph.nodes[from];
      const m = graph.nodes[axis];
      const e = graph.nodes[to];
      this.laneLines.moveTo(f.x, f.y).lineTo(m.x, m.y).lineTo(e.x, e.y).stroke({ width: 0.12, color: p.muted, alpha: 0.35 });
    }
    for (const d of layout.docks) {
      this.floor.rect(d.x, d.y, d.w, d.h).fill(d.kind === 'inbound' ? p.dockInbound : p.dockOutbound);
    }

    this.redrawBays();
    this.redrawSubzones();
    this.redrawSkuMarks();
    this.redrawEmptyPicks();
    this.redrawYard();
    this.buildLabels();
    this.redrawDockState(); // po podpisach – litera etapu przy numerze doku
    this.redrawBufferMarks();
    if (!this.userMovedCamera) this.fitToHall(false);
    else this.applyCamera();
  }

  private redrawBays(): void {
    if (!this.app) return;
    const p = this.palette;
    // Wszystkie gniazda w jednym obiekcie Graphics – jeden draw call zamiast tysięcy.
    // Wąska szczelina między gniazdami pokazuje słupy regału po przybliżeniu.
    this.bays.clear();
    for (const b of this.bayList) {
      const color = p.zones[b.zone] ?? p.muted;
      // Bufor i pola odkładcze na podłodze zawsze pokazują zajętość: puste miejsca są ledwo widoczne.
      // Stanowiska P&D (przekazanie palet między podstrefami) – też według zajętości, ale wyraźniej.
      const handover = isHandoverZone(b.zone);
      const byFill = this.colorMode === 'fill' || b.zone === INBOUND_ZONE || b.zone === OUTBOUND_ZONE || b.zone === OUTBOUND_BUFFER_ZONE || handover;
      const alpha = byFill ? (handover ? 0.35 : 0.12) + (handover ? 0.65 : 0.88) * (this.bayFill[b.id] ?? 0) : 1;
      this.bays.rect(b.x + 0.06, b.y, b.w - 0.12, b.h).fill({ color, alpha });
    }
  }

  private redrawEmptyPicks(): void {
    this.emptyPickMarks.clear();
    if (!this.layout) return;
    const mark = (ids: Id[], color: string, width: number) => {
      for (const id of ids) {
        const b = this.layout!.bays[id];
        if (!b) continue;
        this.emptyPickMarks.rect(b.x + 0.1, b.y + 0.05, b.w - 0.2, b.h - 0.1).stroke({ width, color });
      }
    };
    mark(this.lowPickBayIds, LOW_PICK_COLOR, 0.25);
    mark(this.emptyPickBayIds, EMPTY_PICK_COLOR, 0.35);
    // Zapchane P&D – grubsza obwódka wokół gniazda, żeby była widoczna także z daleka.
    for (const id of this.jammedHandoverBayIds) {
      const b = this.layout.bays[id];
      if (b) this.emptyPickMarks.rect(b.x - 0.3, b.y - 0.3, b.w + 0.6, b.h + 0.6).stroke({ width: 0.5, color: EMPTY_PICK_COLOR });
    }
  }

  private redrawSkuMarks(): void {
    this.skuMarks.clear();
    if (!this.layout) return;
    // Ramka przy samym gnieździe i półprzezroczyste wypełnienie – widać przy całej hali, a nie zasłania
    // sąsiednich gniazd. Kompletacja fioletowa, rezerwa zielona.
    const mark = (id: Id, color: string) => {
      const b = this.layout!.bays[id];
      if (!b) return;
      const m = 0.1;
      this.skuMarks
        .rect(b.x - m, b.y - m, b.w + 2 * m, b.h + 2 * m)
        .fill({ color, alpha: 0.35 })
        .stroke({ width: 0.22, color, alignment: 1 });
    };
    const picks = new Set(this.skuPickBayIds);
    for (const id of this.skuBayIds) if (!picks.has(id)) mark(id, SKU_MARK_COLOR);
    for (const id of picks) mark(id, PUTAWAY_PICK_COLOR);
  }

  private redrawHighlight(): void {
    this.highlight.clear();
    const bay = this.selectedBayId ? this.layout?.bays[this.selectedBayId] : undefined;
    if (!bay) return;
    const m = 0.35;
    this.highlight
      .rect(bay.x - m, bay.y - m, bay.w + 2 * m, bay.h + 2 * m)
      .fill(this.palette.accent)
      .stroke({ width: 0.15, color: this.palette.text });
  }

  /**
   * Prostokąty podstref kompletacji (A1–A4, B1–B3): od czoła do czoła regałów strefy (z zapasem),
   * a w pionie od środka rzędu regałów między podstrefami – sąsiednie podstrefy mają wspólną
   * granicę, dokładnie tam, gdzie jedna się kończy, a druga zaczyna.
   */
  private subzoneRects(): { id: string; zone: string; x: number; y: number; w: number; h: number; first: boolean }[] {
    const out: { id: string; zone: string; x: number; y: number; w: number; h: number; first: boolean }[] = [];
    const rowTop = new Map<string, number>();
    const rowBottom = new Map<string, number>();
    const zoneX = new Map<string, { min: number; max: number }>();
    for (const b of this.bayList) {
      if (b.zone !== 'A' && b.zone !== 'B') continue;
      const k = `${b.zone}-${b.aisle}`;
      rowTop.set(k, Math.min(rowTop.get(k) ?? Infinity, b.y));
      rowBottom.set(k, Math.max(rowBottom.get(k) ?? -Infinity, b.y + b.h));
      const z = zoneX.get(b.zone) ?? { min: Infinity, max: -Infinity };
      z.min = Math.min(z.min, b.x);
      z.max = Math.max(z.max, b.x + b.w);
      zoneX.set(b.zone, z);
    }
    const pad = 1;
    for (const sub of PICK_SUBZONES) {
      const zx = zoneX.get(sub.zone);
      if (!zx) continue;
      const top = rowTop.get(`${sub.zone}-${sub.from}`);
      const bottom = rowBottom.get(`${sub.zone}-${sub.to}`);
      if (top === undefined || bottom === undefined) continue;
      // Granica z sąsiednią podstrefą: środek podwójnego rzędu regałów między nimi.
      const above = rowBottom.get(`${sub.zone}-${sub.from - 1}`);
      const below = rowTop.get(`${sub.zone}-${sub.to + 1}`);
      const y1 = above !== undefined ? (above + top) / 2 : top - pad;
      const y2 = below !== undefined ? (bottom + below) / 2 : bottom + pad;
      out.push({ id: sub.id, zone: sub.zone, x: zx.min - pad, y: y1, w: zx.max - zx.min + 2 * pad, h: y2 - y1, first: above === undefined });
    }
    return out;
  }

  /** Aleja kompletacji pod punktem ekranu: najbliższa oś alei do 3 m, wzdłuż między jej końcami. */
  private pickAisleAt(sx: number, sy: number): string | null {
    if (!this.layout) return null;
    const { x, y } = this.camera.screenToWorld(sx, sy);
    // Najbliższa oś alei (gniazda mają pierwszeństwo, więc tu trafia klik w alejkę albo jej brzeg).
    let best: string | null = null;
    let bestDy = 3;
    for (const a of aisleLanes(this.layout)) {
      const dy = Math.abs(y - a.y);
      if (dy < bestDy && x >= a.x1 && x <= a.x2 && groupOfAisle(a.key)) {
        best = a.key;
        bestDy = dy;
      }
    }
    return best;
  }

  /** Podstrefa pod punktem ekranu (kliknięcie w alejkę albo podpis – nie w gniazdo). */
  private subzoneAt(sx: number, sy: number): string | null {
    const p = this.camera.screenToWorld(sx, sy);
    for (const r of this.subzoneRects()) {
      // Podpis stoi na lewo od ramki – też się liczy.
      if (p.x >= r.x - 4 && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) return r.id;
    }
    return null;
  }

  /** Delikatne przerywane ramki podstref kompletacji; granica między sąsiednimi rysowana raz. */
  private redrawSubzones(): void {
    const g = this.subzoneLines;
    g.clear();
    const dash = 1.4;
    const gap = 1.0;
    const line = (x1: number, y1: number, x2: number, y2: number) => {
      const len = Math.hypot(x2 - x1, y2 - y1);
      const dx = (x2 - x1) / len;
      const dy = (y2 - y1) / len;
      for (let s = 0; s < len; s += dash + gap) {
        const e = Math.min(len, s + dash);
        g.moveTo(x1 + dx * s, y1 + dy * s).lineTo(x1 + dx * e, y1 + dy * e);
      }
    };
    for (const r of this.subzoneRects()) {
      if (r.first) line(r.x, r.y, r.x + r.w, r.y);
      line(r.x + r.w, r.y, r.x + r.w, r.y + r.h);
      line(r.x + r.w, r.y + r.h, r.x, r.y + r.h);
      line(r.x, r.y + r.h, r.x, r.y);
    }
    g.stroke({ width: 0.3, color: SUBZONE_LINE_COLOR, alpha: 0.85 });
  }

  private buildLabels(): void {
    for (const l of this.labels) l.text.destroy();
    this.labelLayer.removeChildren();
    this.labels = [];
    if (!this.layout) return;

    const add = (text: string, wx: number, wy: number, minScale: number, size: number, color: string, bold = false) => {
      const t = new Text({
        text,
        style: { fontFamily: 'system-ui, sans-serif', fontSize: size, fill: color, fontWeight: bold ? '600' : '400' },
      });
      t.anchor.set(0.5);
      this.labelLayer.addChild(t);
      this.labels.push({ text: t, wx, wy, minScale });
      return t;
    };

    for (const a of this.layout.areas) {
      add(a.label, a.x + a.w / 2, a.y + a.h * (a.labelAt ?? 0.5), 0, 13, this.palette.muted);
    }

    // Strefy regałów i numery alei liczymy z samych gniazd.
    const zones = new Map<string, { minX: number; maxX: number; minY: number }>();
    const aisles = new Map<string, { zone: string; aisle: number; x: number; y: number }>();
    for (const b of this.bayList) {
      if (isHandoverZone(b.zone)) continue; // stanowiska P&D – bez podpisu strefy i alei
      const z = zones.get(b.zone) ?? { minX: Infinity, maxX: -Infinity, minY: Infinity };
      z.minX = Math.min(z.minX, b.x);
      z.maxX = Math.max(z.maxX, b.x + b.w);
      z.minY = Math.min(z.minY, b.y);
      zones.set(b.zone, z);

      const key = `${b.zone}-${b.aisle}`;
      const a = aisles.get(key) ?? { zone: b.zone, aisle: b.aisle, x: Infinity, y: b.accessY };
      a.x = Math.min(a.x, b.x);
      aisles.set(key, a);
    }

    for (const [zone, z] of zones) {
      if (zone === INBOUND_ZONE || zone === OUTBOUND_ZONE || zone === OUTBOUND_BUFFER_ZONE) continue; // podpisane jako strefy „Bufor przyjęć”, „Pola wysyłek”, „Bufor wysyłek”
      add(ZONE_NAMES[zone] ?? `Strefa ${zone}`, (z.minX + z.maxX) / 2, z.minY - 2.5, 0, 13, this.palette.text, true);
    }
    for (const a of aisles.values()) {
      const label = `${a.zone}-${String(a.aisle).padStart(2, '0')}`;
      add(label, a.x + 2.5, a.y, AISLE_LABEL_MIN_SCALE, 11, this.palette.muted);
    }
    // Podstrefy kompletacji: nazwa na lewo od ramki, na wysokości jej środka (klik – kto tam pracuje).
    for (const r of this.subzoneRects()) {
      add(r.id, r.x - 2, r.y + r.h / 2, 0, 12, SUBZONE_LINE_COLOR, true);
      this.labels[this.labels.length - 1].subzone = true;
    }
    this.dockLabels.clear();
    for (const d of this.layout.docks) {
      const t = add(String(d.number), d.x + d.w / 2, d.y + d.h / 2, DOCK_LABEL_MIN_SCALE, 10, '#ffffff', true);
      this.dockLabels.set(d.id, { text: t, number: d.number });
    }
    const yard = this.layout.yard;
    if (yard.bounds.w > 0) {
      add('Plac', yard.bounds.x + yard.bounds.w / 2, yard.bounds.y + 3, 0, 13, this.palette.text, true);
      add('Portiernia', yard.gateBox.x + yard.gateBox.w / 2, yard.gateBox.y - 1.5, 0, 11, this.palette.muted);
      if (yard.parking.length) {
        add('Parking TIR', yard.parking[0].x, yard.parking[0].y - 5, 0, 12, this.palette.muted);
        yard.parking.forEach((s, i) => add(`P${i + 1}`, s.x - 12, s.y, DOCK_LABEL_MIN_SCALE, 10, this.palette.muted));
      }
    }
  }

  private applyCamera(): void {
    const c = this.camera;
    this.world.position.set(c.x, c.y);
    this.world.scale.set(c.scale);
    for (const l of this.labels) {
      const visible = c.scale >= l.minScale && (!l.subzone || this.showSubzones);
      l.text.visible = visible;
      if (visible) {
        const s = c.worldToScreen(l.wx, l.wy);
        l.text.position.set(Math.round(s.x), Math.round(s.y));
      }
    }
  }

  // --- wózki ---

  /** Czas symulacji dla bieżącej klatki – z małym opóźnieniem, żeby obraz się nie cofał (render/playback.ts). */
  private frameTime(): number {
    const c = this.clock;
    if (!c) return 0;
    return nextFrameTime(this.playback, c, performance.now());
  }

  private spriteFor(v: Equipment): VehicleSprite {
    const id = v.id;
    let sprite = this.sprites.get(id);
    if (sprite) return sprite;

    // Rysunek w układzie wózka: przód (widły) w stronę +x, środek w (0, 0).
    const { lengthM: L, widthM: W } = specFor(v.type);
    const body = new Graphics();
    const pallet = new Graphics();
    if (v.type === 'palletTruck') {
      // Paleciak: korpus z platformą operatora i długie, niskie widły, bez masztu.
      body.rect(-L / 2, -W / 2, L * 0.4, W).fill(PALLET_TRUCK_COLOR).stroke({ width: 0.06, color: TRUCK_DARK });
      body.rect(-L / 2 + 0.1, -W / 2 + 0.12, 0.35, W - 0.24).fill(TRUCK_DARK); // platforma operatora
      body.rect(-L / 2 + L * 0.4, -0.3, L * 0.6, 0.16).fill(TRUCK_DARK);
      body.rect(-L / 2 + L * 0.4, 0.14, L * 0.6, 0.16).fill(TRUCK_DARK);
      pallet.rect(-L / 2 + L * 0.4, -0.4, 1.2, 0.8).fill(PALLET_COLOR).stroke({ width: 0.05, color: TRUCK_DARK });
    } else if (v.type === 'orderPicker') {
      // Wózek kompletacyjny: korpus z wysoką platformą kompletatora i paleta wysyłkowa na długich widłach.
      body.rect(-L / 2, -W / 2, L * 0.45, W).fill(ORDER_PICKER_COLOR).stroke({ width: 0.06, color: TRUCK_DARK });
      body.rect(-L / 2 + 0.15, -W / 2 + 0.15, 0.6, W - 0.3).fill(TRUCK_DARK); // platforma kompletatora
      body.rect(-L / 2 + L * 0.45, -0.32, L * 0.55, 0.14).fill(TRUCK_DARK);
      body.rect(-L / 2 + L * 0.45, 0.18, L * 0.55, 0.14).fill(TRUCK_DARK);
      pallet.rect(-L / 2 + L * 0.45 + 0.2, -0.4, 1.2, 0.8).fill(PALLET_COLOR).stroke({ width: 0.05, color: TRUCK_DARK });
    } else {
      body.rect(-L / 2, -W / 2, L * 0.62, W).fill(TRUCK_COLOR).stroke({ width: 0.06, color: TRUCK_DARK });
      body.rect(-L / 2 + 0.15, -W / 2 + 0.15, 0.55, W - 0.3).fill(TRUCK_DARK); // kabina operatora
      body.rect(-L / 2 + L * 0.62, -W / 2 + 0.1, 0.12, W - 0.2).fill(TRUCK_DARK); // maszt
      // widły
      body.rect(L / 2 - L * 0.26, -0.38, 1.15, 0.12).fill(TRUCK_DARK);
      body.rect(L / 2 - L * 0.26, 0.26, 1.15, 0.12).fill(TRUCK_DARK);
      pallet.rect(L / 2 - L * 0.28, -0.6, 1.2, 1.2).fill(PALLET_COLOR).stroke({ width: 0.05, color: TRUCK_DARK });
    }
    pallet.visible = false;

    const root = new Container();
    root.addChild(body, pallet);
    this.vehicleLayer.addChild(root);

    const label = new Text({
      text: id,
      style: { fontFamily: 'system-ui, sans-serif', fontSize: 11, fill: this.palette.text, fontWeight: '600' },
    });
    label.anchor.set(0.5, 1);
    this.vehicleLabelLayer.addChild(label);

    sprite = { root, pallet, label };
    this.sprites.set(id, sprite);
    return sprite;
  }

  private updateVehicles(): void {
    const t = this.frameTime();
    const c = this.camera;
    this.updateTrucks(t);
    this.routes.clear();
    this.selectedRoute.clear();
    this.vehicleRing.clear();
    this.vehiclePositions.clear();

    for (const v of this.vehicles) {
      const sprite = this.spriteFor(v);
      const motion = this.motionHistory.planAt(v.id, v.motion, t);
      const s = motion
        ? sampleMotion(motion, t)
        : { x: v.x, y: v.y, heading: v.heading, forkCm: v.forkCm, loaded: v.carryingPalletId !== null, lateral: 0, phase: null };
      // Na alejach głównych wózek jedzie prawą stroną: rysujemy go obok osi pasa.
      const at = drawPosition(s);
      sprite.root.position.set(at.x, at.y);
      sprite.root.rotation = s.heading;
      sprite.pallet.visible = s.loaded;
      // Wózek bez człowieka (etap 8) – wyblakły; undefined = świat bez wymogu obsady.
      sprite.root.alpha = v.operatorId === null ? 0.4 : 1;
      const spec = specFor(v.type);
      this.vehiclePositions.set(v.id, { x: at.x, y: at.y, heading: s.heading, halfL: spec.lengthM / 2, halfW: spec.widthM / 2 });

      // Trasa, która jeszcze została do przejechania (zaznaczonego wózka – zawsze i grubsza).
      if (v.motion) {
        const selected = v.id === this.selectedVehicleId;
        const g = selected ? this.selectedRoute : this.routes;
        let started = false;
        for (const phase of v.motion.phases) {
          if (phase.end <= t) continue;
          // Koniec zadania (odłożona paleta): dalej jest tylko zwykły powrót na postój, który
          // pierwsze nowe zadanie przerwie – nie rysujemy go jako trasy wózka.
          if (phase.event === 'done') break;
          if (phase.kind !== 'drive' || !phase.points) continue;
          for (const p of phase.points) {
            if (p.t <= t) continue;
            if (!started) {
              g.moveTo(at.x, at.y);
              started = true;
            }
            g.lineTo(p.x, p.y);
          }
        }
        if (started) g.stroke(selected ? { width: 0.5, color: SELECTED_ROUTE_COLOR, alpha: 0.9 } : { width: 0.3, color: ROUTE_COLOR, alpha: 0.65 });
      }

      if (v.id === this.selectedVehicleId) {
        this.vehicleRing.circle(at.x, at.y, 2.2).stroke({ width: 0.3, color: ROUTE_COLOR });
      }

      // Na postoju wózki stoją co 2 m (KP) – numer dopiero przy dużym przybliżeniu, żeby się nie zlewały.
      const parked = Math.hypot(at.x - v.home.x, at.y - v.home.y) < 0.5;
      const visible = c.scale >= (parked ? PARKED_LABEL_MIN_SCALE : VEHICLE_LABEL_MIN_SCALE);
      sprite.label.visible = visible;
      if (visible) {
        const p = c.worldToScreen(at.x, at.y);
        const fork = s.forkCm > 50 ? ` · ${(s.forkCm / 100).toFixed(1).replace('.', ',')} m` : '';
        const wait = s.phase?.kind === 'wait' ? ` · czeka${s.phase.aisleKey ? ` na wjazd do ${s.phase.aisleKey}` : ''}${s.phase.waitFor ? ` (${s.phase.waitFor})` : ''}` : '';
        sprite.label.text = `${v.id}${fork}${wait}`;
        sprite.label.position.set(Math.round(p.x), Math.round(p.y - 1.6 * c.scale - 4));
      }
    }
  }

  /** Kamera za śledzonym wózkiem (po narysowaniu wózków – znamy ich pozycje w tej klatce). */
  private followCamera(): void {
    if (!this.followId || !this.app) return;
    const at = this.vehiclePositions.get(this.followId);
    if (!at) return;
    this.camera.centerOn(at.x, at.y, this.app.screen.width, this.app.screen.height, this.camera.scale);
    this.applyCamera();
  }

  // --- wejście: zoom, przesuwanie, kliknięcie, podpowiedź ---

  /** Dok pod kursorem (z zapasem 0,5 m – kwadraty są małe). */
  private dockAt(sx: number, sy: number): Id | null {
    if (!this.layout) return null;
    const p = this.camera.screenToWorld(sx, sy);
    const m = 0.5;
    for (const d of this.layout.docks) {
      if (p.x >= d.x - m && p.x <= d.x + d.w + m && p.y >= d.y - m && p.y <= d.y + d.h + m) return d.id;
    }
    return null;
  }

  /** Czy kursor jest nad biurem (obszar „Biuro i socjal”). */
  private officeAt(sx: number, sy: number): boolean {
    if (!this.layout) return false;
    const p = this.camera.screenToWorld(sx, sy);
    return this.layout.areas.some((a) => a.kind === 'office' && p.x >= a.x && p.x <= a.x + a.w && p.y >= a.y && p.y <= a.y + a.h);
  }

  private bayAt(sx: number, sy: number): RackBay | null {
    const p = this.camera.screenToWorld(sx, sy);
    for (const b of this.bayList) {
      if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return b;
    }
    return null;
  }

  private vehicleAt(sx: number, sy: number): Id | null {
    const p = this.camera.screenToWorld(sx, sy);
    // Punkt w obrysie wózka (z małym zapasem); przy kilku – ten, którego środek jest najbliżej.
    let best: Id | null = null;
    let bestD = Infinity;
    for (const [id, v] of this.vehiclePositions) {
      const dx = p.x - v.x;
      const dy = p.y - v.y;
      const u = Math.abs(dx * Math.cos(v.heading) + dy * Math.sin(v.heading));
      const w = Math.abs(-dx * Math.sin(v.heading) + dy * Math.cos(v.heading));
      if (u > v.halfL + VEHICLE_HIT_MARGIN_M || w > v.halfW + VEHICLE_HIT_MARGIN_M) continue;
      const d = Math.hypot(dx, dy);
      if (d < bestD) {
        best = id;
        bestD = d;
      }
    }
    return best;
  }

  private bindInput(canvas: HTMLCanvasElement): () => void {
    const local = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    // Przesuwanie: wciśnięte kółko (środkowy przycisk). Lewy przycisk tylko klika.
    let pan: { pointerId: number; last: { x: number; y: number } } | null = null;
    let click: { pointerId: number; x: number; y: number } | null = null;
    let lastVehicleClick: { id: Id; at: number } | null = null;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      this.camera.zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015));
      this.userMovedCamera = true;
      this.applyCamera();
      this.updateTooltip(p.x, p.y);
    };

    const onDown = (e: PointerEvent) => {
      const p = local(e);
      if (e.button === 1) {
        e.preventDefault(); // bez tego przeglądarka włącza autoprzewijanie
        pan = { pointerId: e.pointerId, last: p };
        canvas.setPointerCapture(e.pointerId);
        canvas.style.cursor = 'grabbing';
        if (this.tooltip) this.tooltip.visible = false;
      } else if (e.button === 0) {
        click = { pointerId: e.pointerId, ...p };
      }
    };

    // Koniec przesuwania także bez pointerup: puszczenie kółka przy wciśniętym innym przycisku
    // przeglądarka zgłasza tylko jako pointermove (zmiana `buttons`), a utrata przechwycenia
    // (np. Alt+Tab w trakcie) – jako lostpointercapture. Bez tego `pan` zostawał na zawsze.
    const endPan = () => {
      if (!pan) return;
      if (canvas.hasPointerCapture(pan.pointerId)) canvas.releasePointerCapture(pan.pointerId);
      pan = null;
      canvas.style.cursor = '';
    };

    const onMove = (e: PointerEvent) => {
      const p = local(e);
      if (pan && e.pointerId === pan.pointerId && (e.buttons & 4) === 0) endPan();
      if (pan && e.pointerId === pan.pointerId) {
        this.camera.pan(p.x - pan.last.x, p.y - pan.last.y);
        pan.last = p;
        this.userMovedCamera = true;
        this.followId = null;
        this.applyCamera();
        return;
      }
      this.updateTooltip(p.x, p.y);
    };

    const onUp = (e: PointerEvent) => {
      const p = local(e);
      if (pan && e.button === 1 && e.pointerId === pan.pointerId) {
        endPan();
        this.updateTooltip(p.x, p.y);
        return;
      }
      // Ostatni przycisk puszczony, a przesuwanie wciąż trwa (kółko puszczone wcześniej) – kończymy.
      if (pan && e.pointerId === pan.pointerId && (e.buttons & 4) === 0) endPan();
      if (click && e.button === 0 && e.pointerId === click.pointerId) {
        if (Math.hypot(p.x - click.x, p.y - click.y) <= CLICK_TOLERANCE_PX) {
          const vehicle = this.vehicleAt(p.x, p.y);
          const truck = vehicle ? null : this.truckAt(p.x, p.y);
          const now = performance.now();
          const double = vehicle !== null && lastVehicleClick?.id === vehicle && now - lastVehicleClick.at < DOUBLE_CLICK_MS;
          lastVehicleClick = vehicle ? { id: vehicle, at: now } : null;
          if (vehicle && double) this.options.onVehicleDoubleClick(vehicle);
          else if (vehicle) this.options.onVehicleClick(vehicle);
          else if (truck) this.options.onTruckClick(truck);
          else if (this.options.onDockClick && this.dockAt(p.x, p.y)) this.options.onDockClick(this.dockAt(p.x, p.y)!, p.x, p.y);
          else if (this.options.onOfficeClick && !this.bayAt(p.x, p.y) && this.officeAt(p.x, p.y)) this.options.onOfficeClick(p.x, p.y);
          else {
            // Gniazdo ma pierwszeństwo; poza gniazdem (alejka, podpis) – podstrefa kompletacji.
            const bay = this.bayAt(p.x, p.y);
            const aisle = bay ? null : this.pickAisleAt(p.x, p.y);
            const sub = bay || aisle || !this.showSubzones ? null : this.subzoneAt(p.x, p.y);
            if (aisle && this.options.onPickAreaClick) this.options.onPickAreaClick({ aisle });
            else if (sub && this.options.onPickAreaClick) this.options.onPickAreaClick({ group: sub });
            else this.options.onBayClick(bay?.id ?? null);
          }
        }
        click = null;
      }
    };

    // Środkowy klik w niektórych systemach wkleja schowek albo otwiera link – blokujemy.
    const onAuxClick = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    };

    const onLostCapture = () => endPan();

    const onLeave = () => {
      this.hoverTruckId = null;
      this.setHoverAisle(null);
      if (this.tooltip) this.tooltip.visible = false;
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('lostpointercapture', onLostCapture);
    canvas.addEventListener('auxclick', onAuxClick);
    canvas.addEventListener('mousedown', onMouseDown);
    return () => {
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('lostpointercapture', onLostCapture);
      canvas.removeEventListener('auxclick', onAuxClick);
      canvas.removeEventListener('mousedown', onMouseDown);
    };
  }

  private updateTooltip(sx: number, sy: number): void {
    if (!this.tooltip) return;
    const vehicle = this.vehicleAt(sx, sy);
    const truck = vehicle ? null : this.truckAt(sx, sy);
    const dock = vehicle || truck ? null : this.dockAt(sx, sy);
    const bay = vehicle || truck || dock ? null : this.bayAt(sx, sy);
    const office = !vehicle && !truck && !dock && !bay && this.officeAt(sx, sy);
    // Aleja kompletacji pod kursorem (nie gniazdo) – podświetlona, klik otworzy tablet.
    const aisle = vehicle || truck || dock || bay || office ? null : this.pickAisleAt(sx, sy);
    this.setHoverAisle(aisle);
    this.hoverTruckId = truck;
    // TIR: tablica, nie numer dostawy/trasy – po co przyjechał, gracz czyta przy rejestracji.
    const text =
      vehicle ?? (truck ? `TIR ${truckPlate(this.yardState.seed, truck)}` : null) ?? (dock ? `Dok ${dock}` : null) ?? bay?.id ?? (office ? 'Biuro – kolejka dokumentów' : null);
    this.tooltip.visible = text !== null;
    if (this.app) this.app.canvas.style.cursor = text || aisle ? 'pointer' : '';
    if (!text) return;
    this.tooltip.text = text;
    this.tooltip.position.set(Math.round(sx + 14), Math.round(sy + 14));
  }
}

/** Strefa adresowa stanowisk P&D (PA, PB, PC). */
function isHandoverZone(zone: string): boolean {
  return zone === 'PA' || zone === 'PB' || zone === 'PC';
}
