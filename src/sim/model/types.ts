// Model danych symulatora magazynu.
// Cały stan gry to zwykłe obiekty z identyfikatorami, trzymane w mapach po `id`,
// żeby dało się go w całości zapisać, wczytać i przesłać między Web Workerem a UI.
// Zasada: każda zmiana w świecie gry przechodzi przez zadanie (Task), jak w prawdziwym WMS.

import type { TrafficState } from '../traffic/claims';

export type Id = string;
export type SimTime = number; // sekundy czasu gry od startu

export type SkuCategory = 'beverages' | 'dry' | 'chemistry' | 'aerosols' | 'paper' | 'cosmetics';

export interface Sku {
  id: Id; // indeks towarowy, np. "100234"
  name: string; // "Sok jabłkowy Sadowit 1 l"
  category: SkuCategory;
  unitsPerCarton: number;
  cartonsPerLayer: number;
  layersPerPallet: number;
  cartonWeightKg: number;
  palletHeightCm: number; // pełna paleta razem z nośnikiem
  abcClass: 'A' | 'B' | 'C';
  avgDailyCartons: number; // średnie zejście z magazynu – podstawa ABC i zapasu
  shelfLifeDays: number;
  hazardous: boolean; // chemia, aerozole – tylko strefa C
}

/** Wysokość palety EUR bez towaru. */
export const PALLET_BASE_HEIGHT_CM = 15;
/** Waga pustej palety EUR. */
export const PALLET_BASE_WEIGHT_KG = 25;

export interface PalletLine {
  skuId: Id;
  cartons: number;
  batch: string;
  bestBefore: string; // ISO, np. "2027-03-31"
}

// inbound = na naczepie albo w buforze przed kontrolą, checked = sprawdzona, czeka na rozlokowanie.
export type PalletStatus = 'inbound' | 'checked' | 'quarantine' | 'stored' | 'picking' | 'outbound' | 'shipped';

export interface Pallet {
  id: Id; // SSCC
  skuId: Id | null; // null = paleta wysyłkowa, mieszana
  lines: PalletLine[];
  heightCm: number;
  weightKg: number;
  status: PalletStatus;
  locationId: Id | null; // gdzie stoi
  carriedBy: Id | null; // kto ją wiezie
  /** Paleta wysyłkowa (albo pełna paleta producenta) na polu trasy: zamówienie sklepu, do którego jedzie. */
  orderId?: Id;
}

// handover = stanowisko przekazania palety (P&D) między podstrefami kompletacji, przy czole regału.
export type LocationType = 'pick' | 'reserve' | 'buffer' | 'dock' | 'staging' | 'quarantine' | 'handover';

export interface Location {
  id: Id; // "B-07-023-2-1" = strefa-aleja-kolumna-poziom-pozycja
  zone: string;
  aisle: number;
  column: number;
  level: number; // 0 = kompletacja
  position: number;
  type: LocationType;
  maxHeightCm: number;
  maxWeightKg: number;
  beamHeightCm: number; // wysokość, na której stoi paleta (0 = podłoga)
  x: number; // pozycja na planie hali (metry)
  y: number;
  palletIds: Id[];
  /** Ile palet mieści lokacja (domyślnie 1; naczepa – cały ładunek). */
  capacity?: number;
  /** Punkt dojazdu dla lokacji spoza gniazd regału (np. naczepa przy doku). */
  access?: { x: number; y: number; heading: number };
  /** Drugi punkt dojazdu (P&D: z końcówki alei k-1, gdy `access` jest w alei k) – wózek bierze bliższy. */
  accessAlt?: { x: number; y: number; heading: number };
  reservedByTaskId: Id | null; // zadanie, które tu coś odłoży – nikt inny nie może zająć
  blocked: boolean; // np. uderzony regał
  pickSku?: { skuId: Id; min: number; max: number }; // tylko lokacje kompletacyjne
}

export interface OrderLine {
  skuId: Id;
  cartons: number;
  picked: number;
  /** Kartony, których zabrakło na lokacji – czekają na dobranie. */
  short: number;
  /** Kartony, które ostatecznie nie pojechały (trasa odjechała przed dobraniem). */
  missing: number;
  /**
   * Alokacja: ile kartonów WMS zarezerwował dla tej linii ze stanu magazynu (półki i rezerwa)
   * przy puszczeniu fali. Reszta (cartons − allocated) to brak w magazynie. Brak pola = jeszcze
   * nie alokowano (fala nie puszczona).
   */
  allocated?: number;
  /** Przyczyny „nie pojechało” (po odjeździe trasy): brak w magazynie, brak na półce, nie zdążyli. */
  lost?: { noStock: number; shelf: number; late: number };
}

export type OrderStatus = 'new' | 'released' | 'picking' | 'picked' | 'loaded' | 'shipped';

export interface Order {
  id: Id; // "ZS-00012"
  storeId: Id; // nazwa sklepu, np. "Sklep 112 Łowicz"
  routeId: Id; // trasa = jedna ciężarówka do kilku sklepów
  lines: OrderLine[];
  status: OrderStatus;
}

// planned = czeka na falę, released = fala puszczona (kompletacja), departed = odjechała.
export type RouteStatus = 'planned' | 'released' | 'departed';

export interface Route {
  id: Id; // "TR-0003"
  name: string; // "Łódź Północ"
  waveId: Id;
  /**
   * Brama WZ dla TIR-a trasy – przydzielana dopiero, gdy TIR jedzie pod rampę (od 3.12 osobno od pola).
   * Naczepa pod bramą to lokacja o tym id.
   */
  dockId: Id | null;
  /**
   * Pole odkładcze trasy: przed bramą ("WZ-03", pole przed bramą WZ-03) albo w buforze wysyłkowym
   * ("WB-07"). Daje je WMS przy puszczeniu trasy – bez pola nie ma kompletacji.
   */
  fieldId?: Id | null;
  cutoff: SimTime;
  stopOrder: Id[]; // kolejność sklepów na trasie (ładujemy odwrotnie)
  orderIds: Id[];
  status: RouteStatus;
  departedAt: SimTime | null;
  /** Gracz wstrzymał kompletację: niezaczętych palet nikt nie bierze, zaczęte jadą do końca. */
  paused?: boolean;
  /** „Na początek” (etap 10d): kiedy gracz dał trasę na początek kolejki kompletacji. */
  pickBumpedAt?: SimTime;
  /** TIR trasy: awizowany 1,5 h przed cut-off, przyjeżdża o truckEta przez portiernię. */
  truck?: YardTruck | null;
  /** Faktyczny przyjazd TIR-a pod portiernię (losowany w planie dnia); brak = punktualnie, 1,5 h przed cut-off. */
  truckEta?: SimTime;
  /** Kiedy TIR trasy zarejestrował się na portierni (spóźnienie przewoźnika – pod kary w etapie 9). */
  truckArrivedAt?: SimTime | null;
  /** Trasa kontraktu, z której powstała. */
  contractKey?: string;
  /** Gracz kazał odjechać teraz („Odjazd teraz”): TIR jedzie z tym, co ma, reszta to brak. */
  departRequested?: boolean;
  /** Ile palet pojechało na naczepie (zapisywane przy odjeździe). */
  loadedPallets?: number;
  /**
   * Dokumenty po załadunku (systems/paperwork.ts): ile sekund zostało z ilu; priority = „Następna”
   * (staje zaraz za obsługiwaną). Trasa z dokumentami nie dostaje już zadań kompletacji ani załadunku.
   */
  paperwork?: Paperwork;
  /** Załadunek skończony, a gracz jeszcze nie zlecił dokumentów WZ (etap 10a, biuro ręcznie). */
  loadDone?: boolean;
  /**
   * Pole odkładcze oddane (2.12): wszystko załadowane, pole puste. TIR może jeszcze stać pod dokiem
   * (dokumenty), ale pole dostaje już kolejna trasa i kompletuje na nie; jej TIR podjedzie po odjeździe tego.
   */
  fieldReleased?: boolean;
  /** Kiedy TIR trasy stanął pod dokiem i kiedy skończono załadunek (karta TIR-a, etap 10a). */
  dockedAt?: SimTime | null;
  loadedAt?: SimTime | null;
}

/**
 * Puszczanie tras: auto – automat puszcza całą falę w chwili spływu zamówień (próby i testy);
 * onTime – „na czas”: WMS wpuszcza trasy według cut-off, najwyżej pickAhead naraz w kompletacji
 * (4.12, pomiar: 4–7× mniej spóźnień niż cała fala); manual – puszcza tylko gracz.
 */
export type WaveMode = 'auto' | 'onTime' | 'manual';

// planned = czeka na godzinę puszczenia, released = zadania kompletacji wydane, done = wszystkie trasy odjechały.
export type WaveStatus = 'planned' | 'released' | 'done';

/** Fala z kontraktu: poranna (wyjazdy 3–6), dzienna (10–13), południowa (14–16), wieczorna (19–22). */
export type WaveKind = 'morning' | 'day' | 'noon' | 'evening';

/** Fala: trasy jednej fali kontraktu z jednego dnia, puszczane do kompletacji razem (w chwili spływu zamówień). */
export interface Wave {
  id: Id; // "FA-0002"
  routeIds: Id[];
  releaseAt: SimTime; // spływ zamówień – wtedy automat ją puszcza
  status: WaveStatus;
  kind?: WaveKind;
  /** Dzień gry (od 1), w którym trasy fali wyjeżdżają. */
  departDay?: number;
}

/** Trasa w kontrakcie: stałe sklepy, fala i godzina wyjazdu – jeździ tak co dzień (pon–sob). */
export interface ContractRoute {
  key: string;
  name: string;
  wave: WaveKind;
  /** Wyjazd (cut-off) w sekundach od północy. */
  departSecond: number;
  stores: string[];
}

/** Kontrakt z klientem: rozkład tras i bazowa ilość towaru na dzień (waga 1). */
export interface Contract {
  routes: ContractRoute[];
  baseCartons: number;
  /** Losowanie ilości dni (dayVolume) – osobna sekwencja. */
  rngState: number;
}

/** Ilość towaru dnia wyjazdów: mnożnik bazowej ilości (prawdziwy) i prognoza klienta. */
export interface DayVolume {
  day: number;
  factor: number;
  forecast: number;
}

// planned = zaplanowana, yard = TIR na placu, atDock = przy rampie, czeka na paleciak,
// unloading = rozładunek i kontrola, checked = wszystko sprawdzone, papiery PZ, closed = TIR odjechał.
export type AppointmentStatus = 'planned' | 'yard' | 'atDock' | 'unloading' | 'checked' | 'closed';

export interface InboundAppointment {
  id: Id; // awizacja, np. "AW-0007"
  carrier: string;
  slotStart: SimTime; // początek zarezerwowanego okna
  eta: SimTime; // kiedy TIR naprawdę przyjedzie (spóźnienia) – gracz tego nie widzi, dopóki nie przyjedzie
  arrivedAt: SimTime | null;
  dockId: Id | null;
  expected: { skuId: Id; pallets: number }[];
  palletIds: Id[]; // palety z tej dostawy (powstają, gdy TIR staje na doku)
  checkingPalletId: Id | null; // paleta w kontroli
  checkDoneAt: SimTime | null;
  departAt: SimTime | null; // odjazd po dokumentach PZ
  dockedAt: SimTime | null; // kiedy TIR dobił do rampy (kolejka do paleciaków)
  unloadHeld: boolean; // gracz wstrzymał rozładunek – automat nie da paleciaka
  status: AppointmentStatus;
  truck: YardTruck | null; // TIR na placu (od wjazdu do odjazdu)
  /** Dokumenty PZ we wspólnym biurze (etap 10a, gracz zleca je ręcznie) – jak Route.paperwork. */
  paperwork?: Paperwork;
  /** Kiedy naczepa została opróżniona i kiedy sprawdzono ostatnią paletę (karta TIR-a, etap 10a). */
  unloadedAt?: SimTime | null;
  checkedAt?: SimTime | null;
  /** Przyjechał przed otwarciem przyjęć i czekał poza terenem – zjeżdża po otwarciu (kiedy otwarto). */
  heldUntilOpen?: SimTime;
  /** Seria dostaw (3.12.2026): dok z kolejności awizacji dnia i numer serii (16 awizacji = seria). */
  plannedDockId?: Id;
  series?: number;
}

/** Dokumenty w biurze (PZ albo WZ): ile sekund zostało z ilu; priority = „Następna”. */
export interface Paperwork {
  remaining: number;
  total: number;
  priority?: 'next';
}

/**
 * Procesy przejęte przez gracza (etap 10a). Brak flagi = schowany automat (testy, próby).
 * palletTrucks – paleciaki dostają TIR-a tylko na polecenie („rozładuj”, „załaduj”);
 * check – kontrolę przyjęcia robi paleciak wskazany przez gracza;
 * paperwork – dokumenty PZ i WZ trafiają do biura dopiero po kliknięciu gracza.
 */
export interface ManualControl {
  palletTrucks?: boolean;
  check?: boolean;
  paperwork?: boolean;
  /** putaway – reach truck rozlokowuje tylko dostawę, do której przydzielił go gracz (etap 10b). */
  putaway?: boolean;
  /** replenish – uzupełnienia (i pełne palety na pole) wozi tylko reach truck z rolą „uzupełniaj” (etap 10c). */
  replenish?: boolean;
  /** picking – podstrefy kompletatorom daje tylko gracz, automat ich nie przerzuca (etap 10d). */
  picking?: boolean;
  /** crew – ludzi przesadza tylko gracz; automat sadza jedynie przychodzących na zmianę, potem ich nie rusza. */
  crew?: boolean;
}

/**
 * Etapy TIR-a na placu: wjazd → rejestracja na portierni → czeka (przy portierni)
 * → jedzie na parking / stoi na parkingu → jedzie pod dok (cofa do rampy) → przy rampie
 * → odjeżdża → odjechał.
 */
export type TruckStage =
  | 'gateQueue' // w kolejce do portierni (przed nim ktoś się rejestruje)
  | 'arriving'
  | 'gate'
  | 'waiting'
  | 'toParking'
  | 'parked'
  | 'toDock'
  | 'docked'
  | 'leaving'
  | 'gone'
  | 'toExternal' // odesłany z portierni, odjeżdża na parking zewnętrzny
  | 'external' // na parkingu zewnętrznym (poza mapą), czeka na wezwanie
  | 'returning'; // wezwany, jedzie z parkingu zewnętrznego

export type GateMode = 'auto' | 'manual' | 'parkAll' | 'turnAway';

export interface YardTruck {
  stage: TruckStage;
  motion: Motion | null;
  x: number;
  y: number;
  heading: number;
  parkingSpot: number | null; // indeks stanowiska w layout.yard.parking
  stageUntil: SimTime | null; // koniec rejestracji; przy odjeździe – chwila zwolnienia doku; przy powrocie – chwila wjazdu
  externalSince?: SimTime | null; // od kiedy czeka na parkingu zewnętrznym
  called?: boolean; // wezwany z parkingu zewnętrznego – po kontroli na bramie wjeżdża bez pytania
  queuedAt?: SimTime; // kiedy stanął w kolejce do portierni (kolejność obsługi)
  /** Zarejestrowany na portierni, czeka przy szlabanie na decyzję gracza (portier „ręcznie”). */
  registeredAt?: SimTime | null;
}

export type TaskType =
  | 'unload'
  | 'check'
  | 'putaway'
  | 'replenish'
  | 'pick'
  | 'fullPallet' // pełna paleta producenta z rezerwy prosto na pole trasy (linia na całą paletę)
  | 'wrap'
  | 'load'
  | 'count'
  | 'move';

export interface PickStop {
  locationId: Id; // lokacja kompletacyjna
  skuId: Id;
  cartons: number;
  done?: boolean; // kompletator już tu był (kartony zdjęte albo brak zapisany)
}

export type TaskStatus = 'open' | 'assigned' | 'inProgress' | 'done' | 'cancelled';

export type Skill = 'udt' | 'checker' | 'leader';

export type EquipmentType = 'palletTruck' | 'reachTruck' | 'orderPicker' | 'counterbalance';

export interface Task {
  id: Id;
  type: TaskType;
  priority: number;
  palletId?: Id;
  fromLocationId?: Id;
  toLocationId?: Id;
  orderId?: Id;
  /** Kompletacja: przystanki w kolejności ścieżki – skąd i ile kartonów zdjąć. */
  picks?: PickStop[];
  /** Kompletacja według alej: aleja tej części palety ("A-07"). */
  aisle?: string;
  /** Dalsze części palety (następne aleje) – po odstawieniu na P&D powstanie zadanie na pierwszą. */
  legs?: { aisle: string; picks: PickStop[] }[];
  /** Miejsce na polu trasy, na które ostatecznie pojedzie paleta (zarezerwowane od pierwszej części). */
  fieldSpotId?: Id;
  /**
   * Dobranie na paletę, która już stoi na polu: kompletator dokłada kartony na tę paletę sklepu
   * (przekłada je i owija od nowa), zamiast odstawiać obok osobną, małą paletę.
   */
  mergeIntoPalletId?: Id;
  requires: { equipment?: EquipmentType; skill?: Skill };
  /** Wózek wskazany przez gracza – zadanie czeka na niego, inne go nie biorą. */
  preferredVehicleId?: Id;
  /** Dostawa, z której jest zadanie rozładunku – robi je tylko paleciak przypisany do tego TIR-a. */
  appointmentId?: Id;
  /** Trasa, na której TIR-a jest załadunek – robi go tylko paleciak przypisany do tego TIR-a. */
  routeId?: Id;
  /** Rozlokowanie: dostawa, z której jest paleta – w trybie ręcznym robi je tylko reach truck przydzielony do niej. */
  putawayOf?: Id;
  /** Rozlokowanie: miejsce wskazał gracz („nie sugeruj się WMS-em”) – WMS go nie zmienia. */
  manualTarget?: boolean;
  /** Uzupełnianie ręcznie (etap 10c): gracz wstrzymał pozycję albo dał ją na początek kolejki (kiedy). */
  held?: boolean;
  bumpedAt?: SimTime;
  /** Kompletacja: dobranie braku (kompletator zastał pustą półkę) – w kolejce podstrefy przed resztą. */
  topUp?: boolean;
  assignedTo: Id | null;
  createdAt: SimTime;
  status: TaskStatus;
  /** Kompletacja: kiedy część palety ruszyła i ile miała trwać wg szacunku – do pomiaru tempa podstrefy. */
  startedAt?: SimTime;
  estimateS?: number;
}

export type Shift = 'morning' | 'afternoon' | 'night'; // 6–14, 14–22, 22–6

/** Uprawnienia pracownika: wózki, które może prowadzić (UDT), i biuro wysyłek. */
export type Permit = 'RT' | 'PT' | 'KP' | 'office';

export type Employment = 'own' | 'agency';

/** Kandydat do pracy (rynek pracy): kim jest, co umie i ile już przepracował w magazynach. */
export interface Candidate {
  id: Id;
  name: string;
  permits: Permit[];
  productivityCap: number;
  daysWorked: number;
}

/** off = poza zmianą, onDuty = w pracy, break = na przerwie. */
export type WorkerState = 'off' | 'onDuty' | 'break';

export interface Worker {
  id: Id;
  name: string;
  employment: Employment;
  permits: Permit[];
  shift: Shift;
  /** Przeniesienie na inną zmianę w trakcie pracy: obowiązuje po bieżącej zmianie… */
  nextShift?: Shift;
  /** …od tej chwili (pierwszy początek nowej zmiany po 11 h odpoczynku). */
  nextShiftAt?: SimTime;
  /** Tempo czynności ręcznych na głównym stanowisku (permits[0]; 1 = norma); rośnie z wprawą do productivityCap. */
  productivity: number;
  productivityCap: number;
  daysWorked: number;
  /**
   * Wprawa: przepracowane dni na danym typie wózka (albo w biurze). Tempo na stanowisku rośnie
   * z wprawą na nim (worldgen/staff.ts, tempoOn). Brak wpisu – jak ogólny staż (stare światy, testy).
   */
  skillDays?: Partial<Record<Permit, number>>;
  /** Sekundy na każdym typie stanowiska w bieżącej zmianie – po zmianie dają dzień wprawy. */
  stationSeconds?: Partial<Record<Permit, number>>;
  errorRate: number; // etap 10
  state: WorkerState;
  /** Wózek, na którym siedzi (null = bez wózka). */
  equipmentId: Id | null;
  /** Siedzi w biurze wysyłek. */
  atDesk?: boolean;
  /** Stanowisko ustawił gracz – automat go nie przesadza. */
  manual?: boolean;
  /** Schodzi ze zmiany: kończy bieżące zadanie i oddaje wózek. */
  leaving?: boolean;
  /** Od kiedy przychodzi do pracy (agencja, nowo zatrudniony, przeniesiony na inną zmianę). */
  arrivesAt?: SimTime;
  /** Zwolniony – kończy bieżącą zmianę i odchodzi. */
  released?: boolean;
  /** Agencja: zamówiony na jedną zmianę – po niej odchodzi. */
  oneShift?: boolean;
  /** Stanowisko ustawione przez gracza, gdy wózek kończył zadanie: zmiana po zadaniu (null = zejść z wózka). */
  pendingStation?: Id | 'office' | null;
  /** Początek bieżącej zmiany tej osoby (do planu przerw i zmęczenia). */
  shiftStartedAt?: SimTime;
  breaksTaken: number;
  breakUntil?: SimTime;
  lastBreakAt?: SimTime;
  /** Od kiedy jego wózek stoi bez zadania (postój bez pracy przed porą przerwy zalicza się jako przerwa). */
  idleSince?: SimTime;
}

export type EquipmentStatus = 'available' | 'inUse' | 'charging' | 'broken' | 'service';

// --- Ruch: plan w czasie ---
// Każda czynność wózka to faza z czasem startu i końca. Silnik i UI liczą pozycję
// z tego samego planu (sampleMotion), więc animacja jest płynna przy każdym przyspieszeniu.

export interface MotionPoint {
  x: number;
  y: number;
  t: SimTime;
  /** Przesunięcie w prawo od osi pasa (m): na alejach głównych ruch prawostronny, w wąskich 0. */
  lat?: number;
  /** Odcinek od poprzedniego punktu do tego wózek jedzie tyłem (jeden tor – bez zawracania). */
  rev?: boolean;
}

export type PhaseKind = 'drive' | 'scan' | 'lift' | 'lower' | 'forks' | 'wait' | 'pick' | 'wrap';

/** Co dzieje się w świecie w chwili zakończenia fazy (pick = zdjęcie kartonów z lokacji kompletacyjnej). */
export type PhaseEvent = 'take' | 'put' | 'done' | 'pick';

export interface MotionPhase {
  kind: PhaseKind;
  start: SimTime;
  end: SimTime;
  x: number; // pozycja na początku fazy (dla jazdy: pierwszy punkt)
  y: number;
  heading: number; // radiany, 0 = w prawo; dla jazdy liczony z odcinka
  forkFrom: number; // wysokość wideł w cm na początku i końcu fazy
  forkTo: number;
  loaded: boolean; // czy na widłach jest paleta
  points?: MotionPoint[]; // tylko jazda
  locationId?: Id; // lokacja, której dotyczy faza (cel jazdy, skan, pobranie)
  aisleKey?: string; // przy czekaniu: na wjazd do której alei wózek czeka
  waitFor?: Id; // przy czekaniu: wózek, który trzyma potrzebny odcinek
  lat?: number; // przy czekaniu w pół pasa: przesunięcie w prawo od osi (jak MotionPoint.lat)
  reverse?: boolean; // jazda tyłem: przód pojazdu skierowany przeciwnie do kierunku ruchu
  stopIndex?: number; // kompletacja: który przystanek z Task.picks
  /** Omijanie stojącego (lewym pasem): odcinki własnego pasa trzymane do końca manewru (miejsce powrotu). */
  overtakeCells?: string[];
  /** Jazda pod prąd własnej alei do pierwszego zbioru (systems/againstAisle.ts): cała droga to jedna grupa odcinków. */
  against?: boolean;
  event?: PhaseEvent;
}

export interface Motion {
  phases: MotionPhase[];
}

/** Rodzaj pracy RT z kolejki uzupełnień: uzupełnianie półek albo pełna paleta na pole trasy. */
export type ReplenishWork = 'replenish' | 'fullPallet';

export interface Equipment {
  id: Id;
  type: EquipmentType;
  batteryPct: number;
  speedMps: number;
  liftSpeedMps?: number;
  maxLiftCm?: number;
  status: EquipmentStatus;
  x: number;
  y: number;
  heading: number;
  forkCm: number;
  home: { x: number; y: number }; // miejsce postoju, gdy nie ma pracy
  motion: Motion | null;
  motionIndex: number; // pierwsza faza planu, której koniec jeszcze nie został obsłużony
  taskId: Id | null;
  carryingPalletId: Id | null;
  tasksDone: number;
  /** Paleciak: TIR, przy którym pracuje (rozładowuje tylko jego). */
  assignedAppointmentId?: Id | null;
  /** Paleciak: trasa, której TIR-a ładuje (tylko jego – jeden paleciak na TIR-a). */
  assignedRouteId?: Id | null;
  /** Paleciak: dostawa, której palety kontroluje jego operator (etap 10a, kontrola ręcznie). */
  checkingAppointmentId?: Id | null;
  /** …paleta, którą właśnie sprawdza, i kiedy skończy (kilku kontrolujących = kilka palet naraz). */
  checkPalletId?: Id | null;
  checkDoneAt?: SimTime | null;
  /**
   * Paleciak, który rozładowuje i kontroluje tego samego TIR-a (2.12): `after` – kontroluje po
   * rozładowaniu całej naczepy, `live` – każdą paletę zaraz po odstawieniu, przed następną.
   */
  checkMode?: 'after' | 'live' | null;
  /** Reach truck: dostawa, którą rozlokowuje na polecenie gracza (etap 10b). */
  putawayAppointmentId?: Id | null;
  /** Dlaczego wolny wózek stoi (2.12): np. „aleja A-03 pełna (KP-04, RT-02)”, „brak pracy”. Liczone przy przydziale zadań. */
  idleReason?: string | null;
  /** Reach truck: robota od gracza (4.12, zakładka „Wózki RT”) – rodzaje pracy i aleje (pusta lista = cała hala). */
  replenishing?: boolean;
  replenishWork?: ReplenishWork[];
  replenishAisles?: string[];
  /** Robota, do której wózek wróci po rozlokowaniu dostawy (gracz pożyczył go z uzupełniania). */
  replenishSaved?: { work: ReplenishWork[]; aisles: string[] } | null;
  /** Reach truck i paleciak: rodzaje zadań, które wykonuje (brak = wszystkie). */
  roles?: TaskType[];
  /** Wózek kompletacyjny: aleje kompletacji ("A-07", wms/pickZones.ts); brak = nie kompletuje. */
  pickAisles?: string[];
  /** Aleje dał gracz – automat ich nie zmienia. */
  pickAislesManual?: boolean;
  /**
   * „Jedno zadanie” (5.12, gracz): kompletator bierze jedną część palety w tej alei i wraca do
   * swoich alej. Do startu bierze pracę tylko stąd; gdy nie weźmie w ONE_TASK_WAIT_S – rezygnuje.
   */
  oneTask?: { aisle: string; since: SimTime } | null;
  /** Pracownik na wózku (gdy świat wymaga obsady – WorldState.crewRequired). */
  operatorId?: Id | null;
}

// --- Układ hali (statyczna geometria, w metrach; x w prawo, y w dół planu) ---

/** Prostokąt na planie hali, w metrach. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Gniazdo regału widziane z góry: jedna belka między słupami, która mieści
 * wszystkie poziomy i pozycje. Na planie rysujemy i klikamy gniazda, a lokacje
 * (konkretne miejsca paletowe) pokazujemy w panelu.
 */
export interface RackBay extends Rect {
  id: Id; // "B-07-023" = strefa-aleja-kolumna
  zone: string;
  aisle: number;
  // Strona alei patrząc w kierunku przepływu (od przyjęć do wysyłek):
  // lewa = kolumny nieparzyste, prawa = parzyste.
  side: 'left' | 'right';
  column: number;
  locationIds: Id[];
  // Punkt w alei na wprost gniazda, w którym staje wózek, żeby sięgnąć widłami.
  accessX: number;
  accessY: number;
  /** Kierunek wózka w punkcie dostępu, gdy nie w poprzek alei (stanowisko P&D przy czole regału). */
  accessHeading?: number;
  /** Drugi punkt dostępu (P&D: z końcówki alei k-1) – też węzeł postoju w grafie. */
  accessAlt?: { x: number; y: number; heading: number };
}

/** Pas jazdy: odcinek poziomy albo pionowy, po którym mogą jeździć wózki. */
export interface DriveLane {
  id: Id;
  kind: 'aisle' | 'main'; // aleja robocza (wąska, wolniej) albo główna
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  aisleKey?: string; // "B-07" – wąska aleja robocza
  /** Ograniczenie prędkości (m/s), gdy inne niż wynika z rodzaju alei (aleja przeładunkowa). */
  speedMps?: number;
  /** Aleja jednokierunkowa: 1 = tylko w stronę rosnącego x (w prawo), -1 = tylko w lewo. */
  oneWay?: 1 | -1;
  /**
   * Jeden tor na osi, jazda w obie strony (pas przy doku przyjęć: między paletami miejsca
   * na jeden wózek). Bez zawracania – w drugą stronę wózek jedzie tyłem.
   */
  singleTrack?: boolean;
}

export type AreaKind = 'inboundBuffer' | 'quarantine' | 'staging' | 'charging' | 'returns' | 'office';

/** Strefa podłogowa bez regałów. */
export interface Area extends Rect {
  id: Id;
  kind: AreaKind;
  label: string;
  /** Wysokość napisu w strefie (ułamek od góry, domyślnie środek) – sąsiednie wąskie strefy na przemian. */
  labelAt?: number;
}

export interface Dock extends Rect {
  id: Id; // "PZ-03", "WZ-12"
  kind: 'inbound' | 'outbound';
  number: number;
}

export interface Pose {
  x: number;
  y: number;
  heading: number;
}

/** Wymiary TIR-a do jazdy i rysowania (m). */
export interface TruckSize {
  cabM: number; // ciągnik
  trailerM: number; // naczepa 13,6 m
  widthM: number;
}

/**
 * Plac przed halą (po lewej, za ścianą z dokami PZ): droga, portiernia, aleja placu,
 * parking i plac manewrowy. Pozycja TIR-a to środek zestawu (ciągnik + naczepa).
 */
export interface YardLayout {
  bounds: Rect;
  entry: { x: number; y: number }; // tu TIR pojawia się z drogi
  exit: { x: number; y: number }; // tu znika
  gate: { x: number; y: number }; // stanowisko przy portierni (rejestracja)
  gateBox: Rect; // budka portierni
  laneX: number; // oś alei placu
  laneInX: number; // pas wjazdowy (na północ, prawa strona)
  laneOutX: number; // pas wyjazdowy (na południe)
  parking: Pose[]; // stanowiska parkingu
  dockApproach: Record<Id, { x: number; y: number }>; // plac manewrowy na wprost doku (PZ i WZ)
  dockBerth: Record<Id, Pose>; // TIR przy rampie (tyłem naczepy do ściany)
  /**
   * Droga do doków WZ: od skrzyżowania na alei placu (za portiernią) w prawo pod halą, potem
   * w górę wzdłuż prawej ściany. Dwa pasy, ruch prawostronny.
   */
  serviceRoad: ServiceRoad;
  /** Utwardzony teren poza placem przyjęć: pas pod halą i podjazdy pod doki WZ. */
  aprons: Rect[];
  truck: TruckSize;
}

export interface ServiceRoad {
  y: number; // oś drogi pod halą (skrzyżowanie z aleją placu)
  x: number; // oś drogi wzdłuż prawej ściany
  topY: number; // koniec drogi przy prawej ścianie (nad pierwszym dokiem WZ)
  eastY: number; // pas na wschód (pod halą, prawa strona = dalej od hali)
  westY: number; // pas na zachód
  northX: number; // pas na północ (wzdłuż prawej ściany, prawa strona = dalej od hali)
  southX: number; // pas na południe
}

export interface Layout {
  width: number;
  depth: number;
  bays: Record<Id, RackBay>;
  areas: Area[];
  docks: Dock[];
  lanes: DriveLane[];
  parking: { x: number; y: number }; // miejsce postoju reach trucków (ładowarnia)
  dockParking: { x: number; y: number }; // postój paleciaków przy dokach przyjęć
  yard: YardLayout;
  /** Miejsca postoju poszczególnych wózków (każdy wózek ma swoje), według typu sprzętu. */
  homes: Partial<Record<EquipmentType, { x: number; y: number; heading?: number }[]>>;
}

// --- Ekonomia (economy/ledger.ts): liczniki zdarzeń dnia; pieniądze liczy się z nich i ze stawek ---

/** Księga jednego dnia gry (doba kalendarzowa 0–24). */
export interface DayBook {
  day: number;
  /** Palety przyjęte (dostawa sprawdzona w całości). */
  inPallets: number;
  /** Palety w magazynie na początku doby – opłata za składowanie. */
  storagePallets: number;
  /** Palety, które pojechały do sklepów (na naczepach odjechanych tras). */
  outPallets: number;
  orderedCartons: number;
  shippedCartons: number;
  /** Kartony, które nie pojechały: brak w magazynie (bez kary), brak na półce i nie zdążyli (kara). */
  lost: { noStock: number; shelf: number; late: number };
  /** Trasy odjechane tego dnia. */
  routes: number;
  /** Trasy spóźnione z winy magazynu i ich rozpoczęte kwadranse spóźnienia. */
  routesLate: number;
  lateQuarters: number;
  lateMinutes: number;
  /** Trasy po cut-off, ale w czasie, który zjadł spóźniony TIR przewoźnika (bez kary). */
  carrierLate: number;
  /** Przestój TIR-ów z naszej winy: ile TIR-ów i ile rozpoczętych godzin ponad czas wolny (etap 10a). */
  demurrageTrucks: number;
  demurrageHours: number;
  /** Trasy na czas i kompletne (OTIF; braki w magazynie i spóźnienie przewoźnika się nie liczą). */
  otif: number;
  /** Sekundy obecności ludzi: własnych, z agencji, w porze nocnej (22–6), na wózkach kompletacyjnych. */
  labor: { ownS: number; agencyS: number; nightS: number; pickS: number };
  /** Flota: ile wózków danego typu było tego dnia (leasing za dobę) i ile sekund pracowały (prąd). */
  fleet: Partial<Record<EquipmentType, { units: number; busyS: number }>>;
}

export interface Economy {
  /** Saldo na starcie gry (przejęcie magazynu). */
  startBalance: number;
  days: Record<number, DayBook>;
}

// Pełny stan świata – to, co zapisujemy do IndexedDB i wysyłamy jako migawkę.
export interface WorldState {
  time: SimTime;
  seed: number;
  rngState: number; // bieżący stan generatora, żeby po wczytaniu gra szła dalej tak samo
  layout: Layout;
  skus: Record<Id, Sku>;
  pallets: Record<Id, Pallet>;
  locations: Record<Id, Location>;
  orders: Record<Id, Order>;
  routes: Record<Id, Route>;
  waves: Record<Id, Wave>;
  /** Puszczanie tras do kompletacji (WaveMode). */
  waveMode: WaveMode;
  /** Tryb „na czas”: ile tras naraz może być w kompletacji (brak = DEFAULT_PICK_AHEAD). */
  pickAhead?: number;
  appointments: Record<Id, InboundAppointment>;
  tasks: Record<Id, Task>;
  workers: Record<Id, Worker>;
  equipment: Record<Id, Equipment>;
  nextTaskNo: number; // licznik do numerów zadań
  nextSsccNo: number; // licznik do numerów SSCC nowych palet
  nextAppointmentNo: number; // licznik do numerów awizacji
  inboundPlannedDay: number; // dla którego dnia gry (od 1) jest już plan dostaw
  /** Okna przyjęć: ile TIR-ów dostawców magazyn przyjmuje w każdej godzinie (24 liczby). */
  inboundWindows?: number[];
  /** Zmiana okien od gracza – wchodzi od następnego dnia (dostawcy już się zapisali). */
  inboundWindowsNext?: number[];
  nextOrderNo: number; // liczniki do numerów zamówień, tras i fal
  nextRouteNo: number;
  nextWaveNo: number;
  /** Kontrakt z klientem (stałe trasy); brak = bez automatycznego planu wysyłek (testy). */
  contract?: Contract;
  /** Ilości towaru na kolejne dni wyjazdów (worldgen/contract.ts, dayVolume). */
  volumes?: Record<number, DayVolume>;
  /** Fale już wygenerowane (albo pominięte): klucze „dzień:fala”. */
  plannedWaves?: string[];
  /** Dyspozytor placu: automat przydziela doki sam, w trybie ręcznym robi to gracz. */
  dispatchMode: 'auto' | 'manual';
  /** Skala ruchu (próby wydajności, `?ruch=` w adresie): tyle razy więcej tras, towaru i dostaw. */
  trafficScale?: number;
  /**
   * Portiernia (etap 10a): co się dzieje z TIR-em po rejestracji. „auto” – schowany automat
   * (wpuszcza, gdy jest miejsce); „manual” – czeka przy szlabanie na decyzję gracza;
   * „parkAll” – każdy na parking (pełny = zewnętrzny); „turnAway” – każdy na parking zewnętrzny.
   * Brak = „auto” (testy, próby).
   */
  gateMode?: GateMode;
  /** Procesy przejęte przez gracza (paleciaki, kontrola, biuro); brak = automat. */
  manual?: ManualControl;
  /** Limity alej ustawione przez gracza (4.12): KP przypisanych i RT z pracą naraz; brak = domyślne. */
  aisleLimits?: Record<string, AisleLimit>;
  /** Zamknięte doki przyjęć – nie dostają nowych TIR-ów. */
  closedDocks: Id[];
  /** Ruch w hali: kto trzyma który odcinek i kto czeka (traffic/claims.ts). Tworzony przy pierwszym kroku. */
  traffic?: TrafficState;
  /** Omijanie stojących wózków lewym pasem (przełącznik gracza); brak = włączone. */
  overtaking?: boolean;
  /** Zmierzone tempo kompletacji w grupach alej (dawne podstrefy): czas rzeczywisty / szacunek (wms/pickForecast.ts). */
  pickPace?: Record<string, number>;
  /** Kolejka do biura wysyłek (systems/paperwork.ts): pierwsza trasa = jej dokumenty robią się teraz. */
  paperworkQueue?: Id[];
  /** Ludzie (systems/staff.ts): wózek pracuje tylko z operatorem, biuro tylko z obsadą. Brak = jak dawniej. */
  crewRequired?: boolean;
  nextWorkerNo?: number;
  /** Losowanie ludzi (agencja, kandydaci) – osobna sekwencja, żeby nie przesuwać losowania reszty gry. */
  staffRngState?: number;
  /** Rynek pracy: kandydaci do zatrudnienia (odświeżani codziennie o 6:00) i dzień, z którego są. */
  candidates?: Candidate[];
  candidatesDay?: number;
  /** Ekonomia: księgi dni (economy/ledger.ts). Brak = jeszcze nic nie zaksięgowano. */
  economy?: Economy;
}

/** Limit alei (4.12): ilu KP może mieć ją przypisaną i ile RT naraz ma w niej uzupełnianie albo pełną paletę. */
export interface AisleLimit {
  kp?: number;
  rt?: number;
}
