// Zakładka „Wysyłki”: fale kompletacji na dziś, trasy w falach (cut-off, dok i pole
// odkładcze, postęp kompletacji) i zamówienia sklepów na trasie. Braki z przyczynami:
// brak w magazynie (nie ma towaru – sprawa klienta i dostawcy), do dobrania (zabrakło na
// półce, uzupełnianie w drodze) i – po odjeździe – co nie pojechało i dlaczego.

import { memo, useState } from 'react';
import type { Route, RouteStatus, WaveKind } from '../sim/model/types';
import type { OrderSummary, ProductProblem, SimWorldData } from '../sim/protocol';
import { pickDeadline } from '../sim/wms/pickForecast';
import { deskFinishTimes } from '../sim/systems/paperwork';
import { isShippingDay, WAVE_KINDS, WAVE_NAMES, waveOrdersAt } from '../sim/worldgen/contract';
import { ForecastTable } from './PlanPanels';
import { dayLabel } from './planLabels';
import { plannedTruckArrival } from '../sim/systems/yard';
import { formatClock, readClock } from '../sim/time';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { truckPlate } from '../sim/plates';
import { noPalletTruckFor, noReplenish } from '../sim/wms/roles';
import { Bar, type BarTone } from './Bar';

const hhmm = (t: number) => formatClock(t).slice(0, 5);

const NEEDED_TITLE =
  'Szacunek: praca w podstrefach (przystanki, kartony, zmierzone tempo) i rozdział kompletatorów jak u automatu, najwyżej 3 w podstrefie. Trasy robione są po kolei według cut-off.';

/** „potrzeba 11 KP” – na czerwono, gdy brakuje wózków; osobno trasy, których nie uratuje nikt. */
function Needed({ needed, lost, pickers }: { needed: number; lost: number; pickers: number }) {
  return (
    <>
      <span className={needed > pickers ? 'late' : undefined}>potrzeba {needed} KP</span>
      {lost > 0 && (
        <span className="late" title="Tych tras nie da się skończyć przed cut-off nawet z kompletem kompletatorów w każdej podstrefie (najwyżej 3).">
          {' '}
          · {lost} {plural(lost, 'trasa nie zdąży', 'trasy nie zdążą', 'tras nie zdąży')}
        </span>
      )}
    </>
  );
}

/** Polska odmiana po liczebniku: 1 sklep, 2–4 sklepy, 5 sklepów (12–14 też „sklepów”). */
function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const d = n % 10;
  const t = n % 100;
  return d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many;
}

const PRODUCTS_TITLE = 'Produkty = linie zamówienia: każdy towar, który sklep zamówił, w zamówionej liczbie kartonów.';
const NO_STOCK_TITLE = 'Tego towaru nie ma w magazynie (ani na półkach, ani w rezerwie) – WMS sprawdził stan przy puszczeniu fali. Dołoży go, jeśli przyjdzie dostawa.';
const SHORT_TITLE = 'Kompletator zastał na półce za mało kartonów. Reach truck wiezie pilne uzupełnienie, potem WMS zleca dobranie.';

/**
 * Miejsca pól odkładczych według doku – liczone raz na układ hali. Przeglądanie wszystkich
 * lokacji (kilkanaście tysięcy) dla każdej trasy przy każdej migawce zacinało zakładkę.
 */
const fieldSpotIds = new WeakMap<SimWorldData['layout'], Map<string, string[]>>();

function fieldSpotsOf(world: SimWorldData, fieldId: string): string[] {
  let byField = fieldSpotIds.get(world.layout);
  if (!byField) {
    byField = new Map();
    for (const l of Object.values(world.locations)) {
      if (l.type !== 'staging') continue;
      const id = `${l.zone}-${String(l.aisle).padStart(2, '0')}`; // "WZ-03" przed bramą, "WB-07" w buforze
      if (!byField.has(id)) byField.set(id, []);
      byField.get(id)!.push(l.id);
    }
    fieldSpotIds.set(world.layout, byField);
  }
  return byField.get(fieldId) ?? [];
}

/** Palety stojące na polu odkładczym trasy (przed bramą albo w buforze). */
function palletsOnField(route: Route, world: SimWorldData): number {
  if (!route.fieldId) return 0;
  let n = 0;
  for (const id of fieldSpotsOf(world, route.fieldId)) n += world.locations[id]?.palletIds.length ?? 0;
  return n;
}

interface Totals {
  cartons: number;
  picked: number;
  short: number;
  missing: number;
  noStock: number;
  lost: { noStock: number; shelf: number; late: number };
}

function totals(orders: OrderSummary[]): Totals {
  const t: Totals = { cartons: 0, picked: 0, short: 0, missing: 0, noStock: 0, lost: { noStock: 0, shelf: 0, late: 0 } };
  for (const o of orders) {
    t.cartons += o.cartons;
    t.picked += o.picked;
    t.short += o.short;
    t.missing += o.missing;
    t.noStock += o.noStock;
    t.lost.noStock += o.lost.noStock;
    t.lost.shelf += o.lost.shelf;
    t.lost.late += o.lost.late;
  }
  return t;
}

/** „nie pojechało 56 kart.: brak w magazynie 20 · brak na półce 6 · nie zdążyli 30” (tylko niezerowe przyczyny). */
function LostText({ missing, lost }: { missing: number; lost: Totals['lost'] }) {
  const parts = [
    lost.noStock > 0 && `brak w magazynie ${lost.noStock}`,
    lost.shelf > 0 && `brak na półce ${lost.shelf}`,
    lost.late > 0 && `nie zdążyli ${lost.late}`,
  ].filter(Boolean);
  return (
    <span title="Kartony, które nie pojechały: brak w magazynie – towaru nie było; brak na półce – uzupełnianie nie zdążyło przed odjazdem; nie zdążyli – kompletacji nikt nie skończył przed cut-off.">
      nie pojechało {missing} kart.{parts.length > 0 && <>: {parts.join(' · ')}</>}
    </span>
  );
}

/** Wiersz braków trasy albo całego dnia: brak w magazynie, do dobrania, nie pojechało. */
function Problems({ t }: { t: Totals }) {
  if (t.noStock === 0 && t.short === 0 && t.missing === 0) return null;
  return (
    <span className="row late">
      {t.noStock > 0 && <span title={NO_STOCK_TITLE}>brak w magazynie {t.noStock} kart.</span>}
      {t.short > 0 && <span title={SHORT_TITLE}>do dobrania {t.short} kart.</span>}
      {t.missing > 0 && <LostText missing={t.missing} lost={t.lost} />}
    </span>
  );
}

/** Przełącznik automatu fal – tylko z ?debug w adresie (próby i debugowanie). */
const debug = typeof location !== 'undefined' && new URLSearchParams(location.search).has('debug');

/** Etap trasy w zakładce: kolejka po spływie, kompletacja, załadunek i biuro, odjechała. */
type Stage = 'queue' | 'pick' | 'dock' | 'gone';

const STAGES: { stage: Stage; title: string }[] = [
  { stage: 'pick', title: 'Kompletacja' },
  { stage: 'queue', title: 'Następne do puszczenia' },
  { stage: 'dock', title: 'Załadunek i biuro' },
  { stage: 'gone', title: 'Odjechały' },
];

/** Skompletowana (jak w WMS): zebrane albo nie ma ich w magazynie – nic już nie czeka na kompletatora. */
const pickedAll = (t: Totals) => t.picked + t.noStock >= t.cartons;

function stageOf(r: Route, t: Totals): Stage {
  if (r.status === 'departed') return 'gone';
  if (r.status === 'planned') return 'queue';
  return r.paperwork || r.loadDone || pickedAll(t) ? 'dock' : 'pick';
}

/** Najbliższy spływ zamówień z kontraktu (fala i godzina) – gdy kolejka jest pusta. */
function nextSpill(now: number): { kind: WaveKind; departDay: number; at: number } | null {
  const today = readClock(now).day;
  let best: { kind: WaveKind; departDay: number; at: number } | null = null;
  for (let d = today; d <= today + 3; d++) {
    if (!isShippingDay(d)) continue;
    for (const kind of WAVE_KINDS) {
      const at = waveOrdersAt(kind, d);
      if (at > now && (!best || at < best.at)) best = { kind, departDay: d, at };
    }
  }
  return best;
}

export function OutboundTab() {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const routes = useSimStore((s) => s.routes);
  const orders = useSimStore((s) => s.orders);
  const releaseWave = useSimStore((s) => s.releaseWave);
  const vehicles = useSimStore((s) => s.vehicles);
  const setWaveMode = useSimStore((s) => s.setWaveMode);
  const setPickAhead = useSimStore((s) => s.setPickAhead);
  const focusPoint = useSelectionStore((s) => s.focusPoint);
  const openRouteId = useSelectionStore((s) => s.selectedRouteId);
  const setOpenRouteId = useSelectionStore((s) => s.selectRoute);
  // Zwinięte sekcje; „Odjechały” domyślnie zwinięta.
  const [closed, setClosed] = useState<Record<Stage, boolean>>({ queue: false, pick: false, dock: false, gone: true });

  if (!world || !snapshot) return null;
  const now = snapshot.time;
  const today = readClock(now).day;
  const ordersByRoute = new Map<string, OrderSummary[]>();
  for (const o of orders) {
    if (!ordersByRoute.has(o.routeId)) ordersByRoute.set(o.routeId, []);
    ordersByRoute.get(o.routeId)!.push(o);
  }
  const ordersOf = (r: Route) => ordersByRoute.get(r.id) ?? [];
  const todayRoutes = routes.filter((r) => readClock(r.cutoff).day === today);
  const todayIds = new Set(todayRoutes.map((r) => r.id));
  const sum = totals(orders.filter((o) => todayIds.has(o.routeId)));
  const count = (s: RouteStatus) => todayRoutes.filter((r) => r.status === s).length;

  // Trasy według etapu, w każdym według cut-off. Odjechałe – tylko z dzisiejszym cut-off.
  const byStage: Record<Stage, { route: Route; t: Totals }[]> = { queue: [], pick: [], dock: [], gone: [] };
  for (const r of [...routes].sort((a, b) => a.cutoff - b.cutoff || (a.id < b.id ? -1 : 1))) {
    const t = totals(ordersOf(r));
    const stage = stageOf(r, t);
    if (stage === 'gone' && !todayIds.has(r.id)) continue;
    byStage[stage].push({ route: r, t });
  }
  const onTime = snapshot.waveMode === 'onTime';
  const ahead = snapshot.pickAhead;
  const spill = nextSpill(now);
  const selectedStage = byStage.queue.concat(byStage.pick, byStage.dock, byStage.gone).find((x) => x.route.id === openRouteId);
  const isOpen = (s: Stage) => !closed[s] || selectedStage?.route.id !== undefined && stageOf(selectedStage.route, selectedStage.t) === s;
  // Fale, które mają trasy w kolejce – „Puść wszystkie” w trybie ręcznym.
  const queuedWaves = [...new Set(byStage.queue.map((x) => x.route.waveId))];

  const show = (r: Route) => {
    setOpenRouteId(openRouteId === r.id ? null : r.id);
    // Pokaż pole trasy (przed bramą albo w buforze), a bez pola – bramę jej TIR-a.
    const spot = r.fieldId ? world.locations[fieldSpotsOf(world, r.fieldId)[0]] : undefined;
    const dock = r.dockId ? world.layout.docks.find((d) => d.id === r.dockId) : undefined;
    if (spot) focusPoint(spot.x + 6, spot.y);
    else if (dock) focusPoint(dock.x - 15, dock.y + dock.h / 2);
  };

  const goneLate = byStage.gone.filter((x) => x.route.departedAt !== null && x.route.departedAt > x.route.cutoff).length;
  const goneMissing = byStage.gone.reduce((s, x) => s + x.t.missing, 0);

  return (
    <section className="inbound-tab outbound-tab">
      <h3>Wysyłki – dzień {today}</h3>
      <p className="summary-line">
        {todayRoutes.length} tras · czeka {count('planned')} · w toku {count('released')} · odjechało {count('departed')} · kartony{' '}
        {sum.picked}/{sum.cartons}
      </p>
      <p className="summary-line">
        <Problems t={sum} />
      </p>
      <ForecastTable />
      <p className="summary-line" title="Dokumenty po załadunku (plomba, WZ na każdy sklep, CMR, podpis kierowcy) robią osoby w biurze – każda jedną trasę naraz, reszta czeka w kolejce.">
        Biuro dokumentów ({snapshot.officeDesks === 1 ? '1 osoba' : `${snapshot.officeDesks} os.`}):{' '}
        {snapshot.paperworkQueue.length === 0 ? (
          'wolne'
        ) : snapshot.officeDesks === 0 ? (
          <span className="warning-text">nikogo nie ma – w kolejce {snapshot.paperworkQueue.length}</span>
        ) : (
          <>
            dokumenty {snapshot.paperworkQueue.slice(0, snapshot.officeDesks).join(', ')}
            {snapshot.paperworkQueue.length > snapshot.officeDesks && <> · w kolejce {snapshot.paperworkQueue.length - snapshot.officeDesks}</>}
          </>
        )}
      </p>

      {noPalletTruckFor(vehicles, 'load') && (
        <p className="warning">Żaden paleciak nie robi załadunku – TIR-y tras będą stać pod dokami (role w karcie „Flota”).</p>
      )}
      {noReplenish(vehicles) && (
        <p className="warning">Żaden reach truck nie robi uzupełniania – półki kompletacyjne się opróżnią, a trasy pojadą niepełne (role w karcie „Flota”).</p>
      )}

      <div className="release-box">
        <div className="dispatch">
          <span>Puszczanie tras:</span>
          <div className="segmented">
            <button type="button" className={onTime ? 'is-active' : undefined} onClick={() => setWaveMode('onTime')}>
              na czas
            </button>
            <button type="button" className={snapshot.waveMode === 'manual' ? 'is-active' : undefined} onClick={() => setWaveMode('manual')}>
              ręcznie
            </button>
            {debug && (
              <button type="button" className={snapshot.waveMode === 'auto' ? 'is-active' : undefined} onClick={() => setWaveMode('auto')}>
                automat
              </button>
            )}
          </div>
        </div>
        {/* Wiersz limitu stoi zawsze (w trybie ręcznym wyszarzony) – nic pod nim nie skacze. */}
        <div className={`dispatch ahead${onTime ? '' : ' is-off'}`}>
          <span title="Ile tras naraz może być w kompletacji. Więcej naraz – kompletatorzy rozpraszają się po całej hali i trasy kończą później.">Naraz w kompl.:</span>
          <button type="button" disabled={!onTime || ahead <= 1} onClick={() => setPickAhead(ahead - 1)} aria-label="Mniej tras">
            −
          </button>
          <strong>{ahead}</strong>
          <button type="button" disabled={!onTime || ahead >= 48} onClick={() => setPickAhead(ahead + 1)} aria-label="Więcej tras">
            +
          </button>
          <span className="muted">
            {plural(ahead, 'trasa', 'trasy', 'tras')} · teraz {byStage.pick.length}
          </span>
        </div>
        <p className="hint">
          {onTime
            ? 'WMS wpuszcza trasy według cut-off, gdy w kompletacji jest mniej tras niż limit. Skompletowana trasa zwalnia miejsce. „Puść teraz” wpuszcza trasę od razu, ponad limit.'
            : snapshot.waveMode === 'manual'
              ? 'Po spływie zamówień trasy czekają na Ciebie: puść je pojedynczo albo wszystkie naraz. Pilnuj godzin cut-off.'
              : 'Automat (debug) puszcza całą falę w chwili spływu zamówień.'}
        </p>
      </div>

      {STAGES.map(({ stage, title }) => {
        const items = byStage[stage];
        const open = isOpen(stage);
        return (
          <section key={stage} className={`stage is-${stage}`}>
            <header className="stage-head">
              <button type="button" className="stage-toggle" onClick={() => setClosed({ ...closed, [stage]: open })}>
                <span className="caret">{open ? '▾' : '▸'}</span>
                <strong>{title}</strong>
                <span className="muted">({items.length})</span>
              </button>
              {stage === 'pick' && (
                <span className="muted stage-info" title={NEEDED_TITLE}>
                  <Needed needed={snapshot.pickForecast.needed} lost={snapshot.pickForecast.lost} pickers={snapshot.pickForecast.pickers} />
                </span>
              )}
              {stage === 'queue' && snapshot.waveMode === 'manual' && queuedWaves.length > 0 && (
                <button type="button" className="release" onClick={() => queuedWaves.forEach((id) => releaseWave(id))}>
                  Puść wszystkie
                </button>
              )}
              {stage === 'gone' && items.length > 0 && (
                <span className="muted stage-info">
                  {goneLate > 0 && <span className="late">{goneLate} {plural(goneLate, 'spóźniona', 'spóźnione', 'spóźnionych')}</span>}
                  {goneLate > 0 && goneMissing > 0 && ' · '}
                  {goneMissing > 0 && <span className="late">nie pojechało {goneMissing} kart.</span>}
                </span>
              )}
            </header>
            {open && (
              <ul className="routes">
                {items.map(({ route, t }, i) => (
                  <RouteItem
                    key={route.id}
                    route={route}
                    t={t}
                    stage={stage}
                    queuePlace={stage === 'queue' && onTime ? i + 1 : null}
                    orders={ordersOf(route)}
                    onTrailer={stage === 'dock' && route.dockId ? (world.locations[route.dockId]?.palletIds.length ?? 0) : 0}
                    onField={stage === 'dock' ? palletsOnField(route, world) : 0}
                    open={openRouteId === route.id}
                    onShow={show}
                    now={now}
                    queue={snapshot.paperworkQueue}
                    desks={snapshot.officeDesks}
                    finishAt={snapshot.pickForecast.routes[route.id]?.finishAt}
                  />
                ))}
                {items.length === 0 && (
                  <li className="hint empty">
                    {stage === 'queue'
                      ? spill
                        ? `Nic nie czeka. Następny spływ zamówień: fala ${WAVE_NAMES[spill.kind]} (${dayLabel(spill.departDay)}) o ${hhmm(spill.at)}.`
                        : 'Nic nie czeka.'
                      : stage === 'pick'
                        ? 'Nikt nie kompletuje żadnej trasy.'
                        : stage === 'dock'
                          ? 'Żadna trasa nie czeka na załadunek ani dokumenty.'
                          : 'Dziś jeszcze nic nie odjechało.'}
                  </li>
                )}
              </ul>
            )}
          </section>
        );
      })}
    </section>
  );
}

/** Mały pasek z procentem – w jednej linijce trasy. */
function MiniBar({ value, total, tone }: { value: number; total: number; tone: BarTone }) {
  const pct = total ? Math.round((100 * value) / total) : 0;
  return (
    <span className="bar mini" title={`${value} z ${total}`}>
      <span className="track">
        <span className={`fill is-${tone}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="pct">{pct}%</span>
    </span>
  );
}

/** Krótki stan trasy w jej linijce – co się z nią dzieje teraz. */
function RouteSummary({ route: r, t, stage, queuePlace, onTrailer, onField, now, queue, desks, finishAt }: { route: Route; t: Totals; stage: Stage; queuePlace: number | null; onTrailer: number; onField: number; now: number; queue: string[]; desks: number; finishAt: number | null | undefined }) {
  if (stage === 'queue') {
    const late = now > pickDeadline(r);
    return <span className={late ? 'late' : 'muted'}>{queuePlace !== null ? `kolejka ${queuePlace}.` : 'czeka na puszczenie'}{late && ' · już po czasie'}</span>;
  }
  if (stage === 'pick') {
    return (
      <>
        <MiniBar value={t.picked} total={t.cartons} tone="progress" />
        {r.paused ? (
          <span className="late">wstrzymana</span>
        ) : !r.fieldId ? (
          <span className="late">czeka na pole</span>
        ) : finishAt !== undefined ? (
          finishAt === null ? (
            <span className="late">brak KP</span>
          ) : (
            <span className={finishAt > pickDeadline(r) ? 'late' : 'muted'}>ok. {hhmm(finishAt)}</span>
          )
        ) : null}
      </>
    );
  }
  if (stage === 'gone') {
    const late = r.departedAt !== null ? Math.floor((r.departedAt - r.cutoff) / 60) : 0;
    return (
      <>
        <span className={late > 0 ? 'late' : 'ok'}>{r.departedAt !== null && hhmm(r.departedAt)}{late > 0 && ` (+${late} min)`}</span>
        {t.missing > 0 && <span className="late">−{t.missing} kart.</span>}
      </>
    );
  }
  // Załadunek i biuro.
  const after = now > r.cutoff ? Math.floor((now - r.cutoff) / 60) : 0;
  let text: string;
  if (r.paperwork) {
    const at = queue.indexOf(r.id);
    text = at >= 0 && at < desks ? 'dokumenty w biurze' : `biuro: ${at - desks + 1}. w kolejce`;
  } else if (r.loadDone) text = 'czeka na dokumenty WZ';
  else if (r.dockId && r.truck?.stage === 'docked') {
    text = `${r.dockId} naczepa ${onTrailer}/${onTrailer + onField}`;
  } else {
    const planned = plannedTruckArrival(r);
    const truck = r.truck ? (TRUCK_SHORT[r.truck.stage] ?? 'TIR w drodze') : now > planned ? 'TIR spóźniony' : `TIR ${hhmm(planned)}`;
    text = `${r.fieldId ?? 'bez pola'} · ${truck}`;
  }
  return (
    <>
      <span className="muted">{text}</span>
      {after > 0 && <span className="late">+{after} min</span>}
    </>
  );
}

const TRUCK_SHORT: Partial<Record<NonNullable<Route['truck']>['stage'], string>> = {
  gateQueue: 'TIR przed portiernią',
  arriving: 'TIR podjeżdża',
  gate: 'TIR na portierni',
  toParking: 'TIR na plac',
  parked: 'TIR na parkingu',
  toExternal: 'TIR odesłany',
  external: 'TIR na zewnątrz',
  returning: 'TIR wraca',
  toDock: 'TIR jedzie pod dok',
  docked: 'TIR pod dokiem',
  leaving: 'TIR odjeżdża',
};

interface LineProps {
  route: Route;
  t: Totals;
  stage: Stage;
  queuePlace: number | null;
  /** Palety na naczepie i na polu trasy (liczone tylko w etapie „Załadunek i biuro”). */
  onTrailer: number;
  onField: number;
  open: boolean;
  onShow: (r: Route) => void;
  now: number;
  queue: string[];
  desks: number;
  finishAt: number | null | undefined;
}

/** Trasa: jedna linijka (cut-off, numer, nazwa, stan); po kliknięciu – szczegóły, przyciski i sklepy. */
function RouteItem({ orders: os, ...line }: LineProps & { orders: OrderSummary[] }) {
  const { route: r, open } = line;
  return (
    <li id={`route-${r.id}`} className={`is-${r.status}${open ? ' is-selected' : ''}`}>
      <RouteLine {...line} />
      {open && <RouteDetails route={r} t={line.t} orders={os} />}
    </li>
  );
}

/**
 * Wszystko, co widać w linijce trasy, jako tekst. Linijka przerysowuje się tylko, gdy on się zmieni
 * (4.12): przy kilkudziesięciu trasach przerysowanie wszystkich 7 razy na sekundę zacinało grę.
 * Świata (world) nie podajemy w propsach: React w trybie dev porównuje zmienione propsy w głąb
 * (ścieżki wydajności), a świat to tysiące lokacji i palet – to on zacinał „Wysyłki” w npm run dev.
 */
function lineKey(p: LineProps): string {
  const r = p.route;
  const dock = p.stage === 'dock' ? `${p.queue.indexOf(r.id)}|${p.desks}|${p.onTrailer}|${p.onField}` : '';
  return [
    r.id, r.name, r.status, r.cutoff, r.paused, r.pickBumpedAt, r.fieldId, r.dockId, r.truck?.stage, r.loadDone, !!r.paperwork, r.departedAt,
    p.t.picked, p.t.cartons, p.t.missing, p.stage, p.queuePlace, p.open, Math.floor(p.now / 60), p.finishAt, dock,
  ].join('|');
}

const RouteLine = memo(function RouteLine({ route: r, t, stage, queuePlace, onTrailer, onField, onShow, now, queue, desks, finishAt }: LineProps) {
  const onReleaseRoute = useSimStore((s) => s.releaseRoute);
  return (
    <div className="route-line">
      <button type="button" className="route-main" onClick={() => onShow(r)} title={`${r.id} ${r.name} – kliknij: szczegóły i pole na planie`}>
        <span className="cut">{hhmm(r.cutoff)}</span>
        <strong className="rid">{r.id}</strong>
        <span className="name">{r.name}</span>
        {r.pickBumpedAt !== undefined && stage === 'pick' && (
          <span className="status is-bumped" title="Kompletatorzy biorą palety tej trasy przed innymi (po dobraniach).">
            ↑
          </span>
        )}
        <span className="state">
          <RouteSummary route={r} t={t} stage={stage} queuePlace={queuePlace} onTrailer={onTrailer} onField={onField} now={now} queue={queue} desks={desks} finishAt={finishAt} />
        </span>
      </button>
      {stage === 'queue' && (
        <button
          type="button"
          className="release route-release"
          onClick={() => onReleaseRoute(r.id)}
          title="Puszcza tę trasę od razu (w trybie „na czas” ponad limit). Towar rezerwuje się teraz – przed trasami, które jeszcze czekają."
        >
          Puść teraz
        </button>
      )}
    </div>
  );
}, (a, b) => lineKey(a) === lineKey(b));

/** Rozwinięta trasa: szczegóły, przyciski i sklepy (tylko jedna naraz – ona może przerysowywać się z każdą migawką). */
function RouteDetails({ route: r, t, orders: os }: { route: Route; t: Totals; orders: OrderSummary[] }) {
  const world = useSimStore((s) => s.world);
  const now = useSimStore((s) => s.snapshot?.time ?? 0);
  const queue = useSimStore((s) => s.snapshot?.paperworkQueue ?? NO_QUEUE);
  const desks = useSimStore((s) => s.snapshot?.officeDesks ?? 1);
  const seed = useSimStore((s) => s.snapshot?.seed ?? 0);
  const forecast = useSimStore((s) => s.snapshot?.pickForecast);
  const allRoutes = useSimStore((s) => s.routes);
  const onPauseRoute = useSimStore((s) => s.setRoutePaused);
  const onBumpRoute = useSimStore((s) => s.bumpRoutePick);
  const onDepartNow = useSimStore((s) => s.departNow);
  const onPrioritize = useSimStore((s) => s.prioritizePaperwork);
  // Obsługiwane teraz: pierwsze trasy z kolejki, po jednej na osobę w biurze.
  const inOffice = (id: string) => {
    const at = queue.indexOf(id);
    return at >= 0 && at < desks;
  };
  // Trasa, którą gracz dał „na początek” ostatnio – stoi na samej górze kolejki kompletacji.
  if (!world) return null;
  const topBumped = allRoutes.reduce<Route | null>((best, x) => (x.status === 'released' && x.pickBumpedAt !== undefined && (!best || x.pickBumpedAt > best.pickBumpedAt!) ? x : best), null);
  return (
    <div className="route-details">
      <span className="row muted">
        {r.truck && r.truck.stage !== 'gone' && r.truckArrivedAt != null && <span className="plate" title="Tablica rejestracyjna TIR-a – taka jest na planie.">{truckPlate(seed, r.id)}</span>}
        {os.length} {plural(os.length, 'sklep', 'sklepy', 'sklepów')}
        {r.fieldId && r.status !== 'departed' && (
          <>
            {' '}
            · pole {r.fieldId}{r.fieldId.startsWith('WB') ? ' (bufor)' : ''}, na polu {palletsOnField(r, world)} pal.
          </>
        )}
        {r.dockId && (
          <>
            {' '}
            · brama {r.dockId}
            {r.status === 'released' && r.truck?.stage === 'docked' && <>, na naczepie {world.locations[r.dockId]?.palletIds.length ?? 0}</>}
            {r.status === 'departed' && r.loadedPallets !== undefined && <>, pojechało {r.loadedPallets} pal.</>}
          </>
        )}
        {r.status === 'released' && !r.fieldId && <span className="late"> · czeka na pole odkładcze</span>}
        {r.status === 'released' && pickedAll(t) && <span className="ok"> · skompletowana</span>}
        {r.status === 'released' && !pickedAll(t) && forecast?.routes[r.id] && <FinishAt at={forecast.routes[r.id].finishAt} deadline={pickDeadline(r)} />}
        <TruckState route={r} now={now} queue={queue} desks={desks} />
      </span>
      {r.status !== 'planned' && (
        <span className="row bars">
          <RouteBar route={r} t={t} inOffice={inOffice(r.id)} />
        </span>
      )}
      <Problems t={t} />
      <div className="route-actions">
        {r.status === 'released' && r.truck?.stage === 'docked' && !r.paperwork && (
          <button
            type="button"
            className="release route-release"
            disabled={r.departRequested}
            onClick={() => onDepartNow(r.id)}
            title="Kończy załadunek: TIR pojedzie z tym, co ma (poczeka tylko na paletę wiezioną właśnie na pole), po dokumentach w biurze. Reszta to brak."
          >
            {r.departRequested ? 'Kończy załadunek…' : 'Odjazd teraz'}
          </button>
        )}
        {r.status === 'released' && r.paperwork && queue.indexOf(r.id) >= Math.max(1, desks) && (
          <>
            <button
              type="button"
              className="release route-release"
              onClick={() => onPrioritize(r.id, 'urgent')}
              title="Biuro od razu bierze dokumenty tej trasy. Przerwane dokumenty innej trasy czekają zaraz za nią i potem idą dalej od miejsca, w którym stanęły."
            >
              Pilne
            </button>
            <button
              type="button"
              className="release route-release"
              disabled={r.paperwork.priority === 'next'}
              onClick={() => onPrioritize(r.id, 'next')}
              title="Trasa staje w kolejce zaraz za dokumentami, które biuro robi teraz (i za wcześniej oznaczonymi jako „Następna”)."
            >
              Następna
            </button>
          </>
        )}
        {r.status === 'released' && !r.paperwork && !r.loadDone && topBumped?.id !== r.id && !pickedAll(t) && (
          <button
            type="button"
            className="release route-release"
            onClick={() => onBumpRoute(r.id)}
            title="Palety tej trasy przeskakują kolejkę kompletacji we wszystkich podstrefach (po trasach danych na początek później). Kompletatorzy dokańczają bieżące palety."
          >
            Na początek
          </button>
        )}
        {r.status === 'released' && !r.paperwork && !pickedAll(t) && (
          <button
            type="button"
            className="release route-release"
            onClick={() => onPauseRoute(r.id, !r.paused)}
            title={
              r.paused
                ? 'Kompletatorzy znów biorą palety tej trasy.'
                : 'Kompletatorzy nie biorą nowych palet tej trasy; zaczęte (także na P&D) jadą do końca. Trasa i tak odjedzie o cut-off.'
            }
          >
            {r.paused ? 'Wznów kompletację' : 'Wstrzymaj kompletację'}
          </button>
        )}
      </div>
      {!r.dockId && r.truck?.stage === 'parked' && (
        <FreeDockPicker route={r} />
      )}
      <RouteStores route={r} orders={os} />
    </div>
  );
}

/** „Podstaw TIR-a pod bramę”: wolne bramy WZ (jak u dyspozytora) – otwarte i bez TIR-a trasy w toku. */
function FreeDockPicker({ route: r }: { route: Route }) {
  const world = useSimStore((s) => s.world);
  const routes = useSimStore((s) => s.routes);
  const closedDocks = useSimStore((s) => s.snapshot?.closedDocks ?? NO_QUEUE);
  const onSend = useSimStore((s) => s.sendRouteTruck);
  if (!world) return null;
  const held = new Set(routes.flatMap((x) => (x.status !== 'departed' && x.dockId ? [x.dockId] : [])));
  const freeDocks = world.layout.docks
    .filter((d) => d.kind === 'outbound' && !held.has(d.id) && !closedDocks.includes(d.id))
    .sort((a, b) => a.number - b.number)
    .map((d) => d.id);
  return (
    <div className="assign">
      <span>Podstaw TIR-a pod bramę:</span>
      {freeDocks.length === 0 && <span className="muted">wszystkie bramy WZ są zajęte</span>}
      {freeDocks.map((id) => (
        <button key={id} type="button" onClick={() => onSend(r.id, id)}>
          {id.slice(3)}
        </button>
      ))}
    </div>
  );
}

/**
 * Pasek trasy: kompletacja (kartony, niebieski) → załadunek (palety na naczepie z palet trasy,
 * pomarańczowy) → wszystko zrobione (zielony). Odjechała niepełna – czerwony.
 */
function RouteBar({ route: r, t, inOffice }: { route: Route; t: Totals; inOffice: boolean }) {
  const world = useSimStore((s) => s.world);
  if (!world) return null;
  if (r.status === 'departed') {
    const full = t.missing === 0;
    return <Bar label="kartony" value={t.picked} total={t.cartons} tone={full ? 'done' : 'short'} />;
  }
  if (r.paperwork) {
    // W kolejce pasek nie rusza – pokazujemy go tylko trasie, której dokumenty biuro robi teraz
    // (albo przerwanej przez „Pilne”, żeby było widać, ile już zrobiono).
    if (!inOffice && r.paperwork.remaining === r.paperwork.total) return null;
    const total = Math.round(r.paperwork.total / 60);
    return <Bar label="dokumenty (min)" value={total - Math.ceil(r.paperwork.remaining / 60)} total={total} tone="done" />;
  }
  const picked = t.picked + t.noStock >= t.cartons;
  const onTrailer = r.dockId && r.truck?.stage === 'docked' ? (world.locations[r.dockId]?.palletIds.length ?? 0) : 0;
  const onField = palletsOnField(r, world);
  if (onTrailer > 0 || (r.truck?.stage === 'docked' && picked && onField > 0)) {
    const tone: BarTone = picked && onField === 0 ? 'done' : 'loading';
    return <Bar label="załadunek" value={onTrailer} total={onTrailer + onField} tone={tone} />;
  }
  return <Bar label="kartony" value={t.picked} total={t.cartons} tone="progress" />;
}

const TRUCK_TEXT: Partial<Record<NonNullable<Route['truck']>['stage'], string>> = {
  gateQueue: 'TIR w kolejce do portierni',
  arriving: 'TIR podjeżdża do portierni',
  gate: 'TIR na portierni',
  toParking: 'TIR jedzie na parking',
  parked: 'TIR na parkingu – czeka na dok',
  toExternal: 'TIR odesłany na parking zewnętrzny',
  external: 'TIR na parkingu zewnętrznym – czeka na dok',
  returning: 'TIR wezwany – wraca z parkingu zewnętrznego',
  toDock: 'TIR jedzie pod dok',
  docked: 'TIR pod dokiem',
  leaving: 'TIR odjeżdża',
};

/** „przyjechał 9:40 (awizacja 13:00)” – na czerwono, gdy przewoźnik się spóźnił. */
function Arrival({ route: r }: { route: Route }) {
  if (r.truckArrivedAt == null) return null;
  const late = Math.floor((r.truckArrivedAt - plannedTruckArrival(r)) / 60);
  return (
    <span className={late > 5 ? 'late' : 'muted'} title="Awizacja: godzina przed cut-off. Spóźnienie przewoźnika gra zapisuje osobno (kary w etapie 9).">
      {' '}
      · przyjechał {hhmm(r.truckArrivedAt)} (awizacja {hhmm(plannedTruckArrival(r))}
      {late > 5 && `, spóźniony ${late} min`})
    </span>
  );
}

const NO_QUEUE: string[] = [];

/** Miejsce trasy w kolejce do biura (poniżej desks = dokumenty robią się teraz) i godzina odjazdu po dokumentach. */
function paperworkPlace(queue: string[], routes: Route[], routeId: string, now: number, desks: number): { place: number; eta: number | null } | null {
  const byId = new Map(routes.map((r) => [r.id, r]));
  const at = queue.indexOf(routeId);
  if (at < 0) return null;
  // W kolejce są też dokumenty PZ dostaw (wspólne biuro, etap 10a).
  const pz = new Map(useSimStore.getState().appointments.map((a) => [a.id, a.paperwork?.remaining ?? 0]));
  const done = deskFinishTimes(queue.map((id) => byId.get(id)?.paperwork?.remaining ?? pz.get(id) ?? 0), desks)[at];
  return { place: at, eta: done === null ? null : now + done };
}

/** Gdzie jest TIR trasy (albo jej dokumenty w biurze); po odjeździe – spóźnienie. */
function TruckState({ route: r, now, queue, desks }: { route: Route; now: number; queue: string[]; desks: number }) {
  const routes = useSimStore((s) => s.routes);
  if (r.status === 'departed') {
    const late = r.departedAt !== null ? Math.floor((r.departedAt - r.cutoff) / 60) : 0;
    return late > 0 ? <span className="late"> · odjechała {late} min po cut-off</span> : null;
  }
  if (r.status !== 'released' && !r.truck) return null;
  const office = r.paperwork ? paperworkPlace(queue, routes, r.id, now, desks) : null;
  const planned = plannedTruckArrival(r);
  // Faktycznej godziny przyjazdu nie znamy (jak w realu) – tylko awizację; po niej „spóźnia się”.
  const overdue = !r.truck && now > planned ? Math.floor((now - planned) / 60) : 0;
  const text = office
    ? office.eta === null
      ? 'czeka na biuro – nikogo w nim nie ma'
      : office.place < desks
        ? `dokumenty: zostało ${Math.ceil(r.paperwork!.remaining / 60)} min, odjazd ok. ${hhmm(office.eta)}`
        : `w kolejce do biura (${office.place - desks + 1}.), odjazd ok. ${hhmm(office.eta)}`
    : r.truck
      ? TRUCK_TEXT[r.truck.stage]
      : overdue > 0
        ? null
        : `TIR awizowany na ${hhmm(planned)}`;
  const late = r.status === 'released' && now > r.cutoff ? Math.floor((now - r.cutoff) / 60) : 0;
  return (
    <>
      {text && <span className="muted"> · {text}</span>}
      {overdue > 0 && (
        <span className="late">
          {' '}
          · TIR spóźnia się {overdue} min (awizacja {hhmm(planned)})
        </span>
      )}
      <Arrival route={r} />
      {late > 0 && <span className="late"> · {late} min po cut-off</span>}
    </>
  );
}

/** „skończą ok. 14:20” – na czerwono, gdy dokumenty nie zdążą przed cut-off; bez KP w podstrefie z pracą – ostrzeżenie. */
function FinishAt({ at, deadline }: { at: number | null; deadline: number }) {
  if (at === null) return <span className="late"> · nikt nie kompletuje w potrzebnej podstrefie</span>;
  return (
    <span className={at > deadline ? 'late' : 'ok'} title={`${NEEDED_TITLE} Żeby TIR wyjechał przed cut-off, kompletacja musi się skończyć do ${hhmm(deadline)} (potem dokumenty w biurze).`}>
      {' '}
      · skończą ok. {hhmm(at)}
    </span>
  );
}

/** Sklepy trasy w kolejności rozwożenia; klik w sklep z problemem rozwija listę produktów. */
function RouteStores({ route, orders }: { route: Route; orders: OrderSummary[] }) {
  const [openOrderId, setOpenOrderId] = useState<string | null>(null);
  return (
    <div className="details">
      <table>
        <tbody>
          {route.stopOrder.map((store, i) => {
            const o = orders.find((x) => x.storeId === store);
            if (!o) return null;
            const open = openOrderId === o.id;
            const issues = o.problems.length;
            return (
              <StoreRows
                key={o.id}
                index={i + 1}
                order={o}
                open={open}
                issues={issues}
                onToggle={() => setOpenOrderId(open ? null : o.id)}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function StoreRows({
  index,
  order: o,
  open,
  issues,
  onToggle,
}: {
  index: number;
  order: OrderSummary;
  open: boolean;
  issues: number;
  onToggle: () => void;
}) {
  return (
    <>
      <tr className={issues > 0 ? 'store has-issues' : 'store'} onClick={issues > 0 ? onToggle : undefined} title={issues > 0 ? 'Kliknij: produkty z brakami' : undefined}>
        <td>
          {issues > 0 && <span className="caret">{open ? '▾' : '▸'}</span>}
          {index}. {o.storeId}
        </td>
        <td className="num" title={PRODUCTS_TITLE}>
          {o.lines} {plural(o.lines, 'produkt', 'produkty', 'produktów')}
        </td>
        <td className="num">
          {o.picked}/{o.cartons} kart.
        </td>
      </tr>
      {issues > 0 && !open && (
        <tr className="store-issues">
          <td colSpan={3} className="late">
            {issues} {plural(issues, 'produkt', 'produkty', 'produktów')} z brakiem
          </td>
        </tr>
      )}
      {open &&
        o.problems.map((p) => (
          <tr key={p.skuId} className="problem">
            <td colSpan={3}>
              <ProblemLine p={p} />
            </td>
          </tr>
        ))}
    </>
  );
}

const REPLENISH_TEXT: Record<ProductProblem['replenish'], string> = {
  none: '',
  open: 'uzupełnienie czeka na reach trucka',
  onTheWay: 'uzupełnienie w drodze',
};

/**
 * Jeden produkt z problemem: nazwa (klik – towar w zakładce „Towar” i jego miejsca na planie),
 * zebrano/zamówiono, czego brakuje i dlaczego, a przy dobraniu – co z uzupełnieniem.
 */
function ProblemLine({ p }: { p: ProductProblem }) {
  const selectSku = useSelectionStore((s) => s.selectSku);
  const name = useSimStore((s) => s.world?.skus[p.skuId]?.name) ?? p.skuId;
  const parts: string[] = [];
  if (p.noStock > 0) parts.push(`brak w magazynie ${p.noStock}`);
  if (p.short > 0) parts.push(`do dobrania ${p.short}`);
  if (p.lost) {
    if (p.lost.noStock > 0) parts.push(`nie pojechało – brak w magazynie ${p.lost.noStock}`);
    if (p.lost.shelf > 0) parts.push(`nie pojechało – brak na półce ${p.lost.shelf}`);
    if (p.lost.late > 0) parts.push(`nie pojechało – nie zdążyli ${p.lost.late}`);
  }
  const waiting = p.short > 0 || p.noStock > 0;
  const supply = !waiting
    ? null
    : p.replenish !== 'none'
      ? REPLENISH_TEXT[p.replenish]
      : p.reservePallets === 0
        ? 'w rezerwie nie ma palety tego towaru'
        : 'bez uzupełnienia – na półce jest towar, dobranie zaraz ruszy';
  return (
    <span className="problem-line">
      <button type="button" className="link" onClick={() => selectSku(p.skuId)} title="Pokaż towar: gdzie leży (półka i rezerwa)">
        {name}
      </button>
      <span className="muted">
        {' '}
        {p.picked}/{p.cartons} kart.
      </span>
      <span className="late"> · {parts.join(' · ')}</span>
      {supply && <span className="muted"> · {supply}</span>}
    </span>
  );
}
