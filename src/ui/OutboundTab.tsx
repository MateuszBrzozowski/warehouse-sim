// Zakładka „Wysyłki”: fale kompletacji na dziś, trasy w falach (cut-off, dok i pole
// odkładcze, postęp kompletacji) i zamówienia sklepów na trasie. Braki z przyczynami:
// brak w magazynie (nie ma towaru – sprawa klienta i dostawcy), do dobrania (zabrakło na
// półce, uzupełnianie w drodze) i – po odjeździe – co nie pojechało i dlaczego.

import { useState } from 'react';
import type { Route, RouteStatus, Wave, WaveStatus } from '../sim/model/types';
import type { OrderSummary, ProductProblem, SimWorldData } from '../sim/protocol';
import { pickDeadline, type PickForecast } from '../sim/wms/pickForecast';
import { deskFinishTimes } from '../sim/systems/paperwork';
import { WAVE_NAMES, WAVE_SPECS } from '../sim/worldgen/contract';
import { ForecastTable } from './PlanPanels';
import { dayLabel } from './planLabels';
import { plannedTruckArrival } from '../sim/systems/yard';
import { formatClock, readClock } from '../sim/time';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { truckPlate } from '../sim/plates';
import { noPalletTruckFor, noReplenish } from '../sim/wms/roles';
import { Bar, type BarTone } from './InboundTab';

const WAVE_LABELS: Record<WaveStatus, string> = {
  planned: 'Czeka',
  released: 'Kompletacja',
  done: 'Zakończona',
};

const ROUTE_LABELS: Record<RouteStatus, string> = {
  planned: 'Czeka na falę',
  released: 'Kompletacja',
  departed: 'Odjechała',
};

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

/** Wiersz ogólny: ile KP, ilu wolnych, ilu potrzeba i kiedy koniec puszczonej kompletacji. */
function PickersLine({ f }: { f: PickForecast }) {
  return (
    <p className="summary-line" title={NEEDED_TITLE}>
      Kompletatorzy: {f.pickers} (wolnych {f.free}) · <Needed needed={f.needed} lost={f.lost} pickers={f.pickers} />
      {f.finishAt !== null && <> · z {f.pickers} KP kompletacja skończy się ok. {hhmm(f.finishAt)}</>}
    </p>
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

export function OutboundTab() {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const waves = useSimStore((s) => s.waves);
  const routes = useSimStore((s) => s.routes);
  const orders = useSimStore((s) => s.orders);
  const releaseWave = useSimStore((s) => s.releaseWave);
  const releaseRoute = useSimStore((s) => s.releaseRoute);
  const setRoutePaused = useSimStore((s) => s.setRoutePaused);
  const bumpRoutePick = useSimStore((s) => s.bumpRoutePick);
  const departNow = useSimStore((s) => s.departNow);
  const prioritizePaperwork = useSimStore((s) => s.prioritizePaperwork);
  const vehicles = useSimStore((s) => s.vehicles);
  const setWaveMode = useSimStore((s) => s.setWaveMode);
  const focusPoint = useSelectionStore((s) => s.focusPoint);
  const openRouteId = useSelectionStore((s) => s.selectedRouteId);
  const setOpenRouteId = useSelectionStore((s) => s.selectRoute);

  if (!world || !snapshot) return null;
  const today = readClock(snapshot.time).day;
  const routeById = new Map(routes.map((r) => [r.id, r]));
  const ordersByRoute = new Map<string, OrderSummary[]>();
  for (const o of orders) {
    if (!ordersByRoute.has(o.routeId)) ordersByRoute.set(o.routeId, []);
    ordersByRoute.get(o.routeId)!.push(o);
  }
  const ordersOf = (r: Route) => ordersByRoute.get(r.id) ?? [];
  const list = waves
    .filter((w) => w.status !== 'done' || w.routeIds.some((id) => readClock(routeById.get(id)?.cutoff ?? 0).day === today))
    .sort((a, b) => a.releaseAt - b.releaseAt || (a.id < b.id ? -1 : 1));
  const todayRoutes = routes.filter((r) => readClock(r.cutoff).day === today);
  const todayIds = new Set(todayRoutes.map((r) => r.id));
  const sum = totals(orders.filter((o) => todayIds.has(o.routeId)));
  const count = (s: RouteStatus) => todayRoutes.filter((r) => r.status === s).length;

  const show = (r: Route) => {
    setOpenRouteId(openRouteId === r.id ? null : r.id);
    // Pokaż pole trasy (przed bramą albo w buforze), a bez pola – bramę jej TIR-a.
    const spot = r.fieldId ? world.locations[fieldSpotsOf(world, r.fieldId)[0]] : undefined;
    const dock = r.dockId ? world.layout.docks.find((d) => d.id === r.dockId) : undefined;
    if (spot) focusPoint(spot.x + 6, spot.y);
    else if (dock) focusPoint(dock.x - 15, dock.y + dock.h / 2);
  };

  return (
    <section className="inbound-tab outbound-tab">
      <h3>Wysyłki – dzień {today}</h3>
      <p className="summary-line">
        {todayRoutes.length} tras · czeka {count('planned')} · w kompletacji {count('released')} · odjechało {count('departed')} · kartony{' '}
        {sum.picked}/{sum.cartons}
      </p>
      <p className="summary-line">
        <Problems t={sum} />
      </p>
      <PickersLine f={snapshot.pickForecast} />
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

      {debug && (
      <div className="dispatch">
        <span>Fale kompletacji (debug):</span>
        <div className="segmented">
          <button type="button" className={snapshot.waveMode === 'auto' ? 'is-active' : undefined} onClick={() => setWaveMode('auto')}>
            automat
          </button>
          <button type="button" className={snapshot.waveMode === 'manual' ? 'is-active' : undefined} onClick={() => setWaveMode('manual')}>
            ręcznie
          </button>
        </div>
      </div>
      )}
      <p className="hint">
        {snapshot.waveMode === 'auto'
          ? 'Automat puszcza falę w chwili spływu zamówień: poranną (wyjazdy 3–6) o 14:00 dzień wcześniej, dzienną (10–13) o 22:00, południową (14–16) o 6:00, wieczorną (19–22) o 12:00.'
          : 'Po spływie zamówień fala miga – puść ją albo pojedyncze trasy. Kompletatorów do podstref dajesz w zakładce „Wózki KP”. Pilnuj godzin cut-off.'}
      </p>

      <ul className="appointments waves">
        {list.map((w) => (
          <WaveItem
            key={w.id}
            wave={w}
            routes={w.routeIds.map((id) => routeById.get(id)).filter((r): r is Route => !!r)}
            world={world}
            ordersOf={ordersOf}
            openRouteId={openRouteId}
            onRelease={() => releaseWave(w.id)}
            onReleaseRoute={releaseRoute}
            onPauseRoute={setRoutePaused}
            onBumpRoute={bumpRoutePick}
            onDepartNow={departNow}
            onPrioritize={prioritizePaperwork}
            forecast={snapshot.pickForecast}
            onShow={show}
          />
        ))}
      </ul>
      {list.length === 0 && <p className="hint">Na dziś nie ma fal.</p>}
    </section>
  );
}

function WaveItem({
  wave,
  routes,
  world,
  ordersOf,
  openRouteId,
  onRelease,
  onReleaseRoute,
  onPauseRoute,
  onBumpRoute,
  onDepartNow,
  onPrioritize,
  onShow,
  forecast,
}: {
  wave: Wave;
  routes: Route[];
  world: SimWorldData;
  ordersOf: (r: Route) => OrderSummary[];
  openRouteId: string | null;
  onRelease: () => void;
  onReleaseRoute: (routeId: string) => void;
  onPauseRoute: (routeId: string, paused: boolean) => void;
  onBumpRoute: (routeId: string) => void;
  onDepartNow: (routeId: string) => void;
  onPrioritize: (routeId: string, level: 'urgent' | 'next') => void;
  forecast: PickForecast;
  onShow: (r: Route) => void;
}) {
  const now = useSimStore((s) => s.snapshot?.time ?? 0);
  const queue = useSimStore((s) => s.snapshot?.paperworkQueue ?? NO_QUEUE);
  const desks = useSimStore((s) => s.snapshot?.officeDesks ?? 1);
  const seed = useSimStore((s) => s.snapshot?.seed ?? 0);
  // Obsługiwane teraz: pierwsze trasy z kolejki, po jednej na osobę w biurze.
  const inOffice = (id: string) => {
    const at = queue.indexOf(id);
    return at >= 0 && at < desks;
  };
  const allRoutes = useSimStore((s) => s.routes);
  const closedDocks = useSimStore((s) => s.snapshot?.closedDocks ?? NO_QUEUE);
  const sendRouteTruck = useSimStore((s) => s.sendRouteTruck);
  // Wolne bramy WZ (jak u dyspozytora): otwarte i bez TIR-a trasy w toku.
  const held = new Set(allRoutes.flatMap((r) => (r.status !== 'departed' && r.dockId ? [r.dockId] : [])));
  const freeDocks = world.layout.docks
    .filter((d) => d.kind === 'outbound' && !held.has(d.id) && !closedDocks.includes(d.id))
    .sort((a, b) => a.number - b.number)
    .map((d) => d.id);
  const cutoffs = routes.map((r) => r.cutoff);
  const partly = wave.status === 'planned' && routes.some((r) => r.status !== 'planned');
  // Zamówienia spłynęły, a fala czeka na gracza – miga.
  const toRelease = wave.status === 'planned' && wave.releaseAt <= now;
  // Trasa, którą gracz dał „na początek” ostatnio – stoi na samej górze kolejki kompletacji.
  const topBumped = allRoutes.reduce<Route | null>((best, r) => (r.status === 'released' && r.pickBumpedAt !== undefined && (!best || r.pickBumpedAt > best.pickBumpedAt!) ? r : best), null);
  return (
    <li className={`wave is-${wave.status}${toRelease ? ' needs-action' : ''}`}>
      <div className="wave-head row">
        <strong title={wave.id}>{wave.kind ? `Fala ${WAVE_NAMES[wave.kind]} – ${dayLabel(wave.departDay!)}` : wave.id}</strong>
        <span className="muted">
          {wave.kind
            ? `zamówienia ${WAVE_SPECS[wave.kind].ordersDayOffset ? 'dzień wcześniej ' : ''}o ${WAVE_SPECS[wave.kind].ordersHour}:00`
            : `puszczenie ${hhmm(wave.releaseAt)}`}
          {cutoffs.length > 0 && <> · cut-off {hhmm(Math.min(...cutoffs))}–{hhmm(Math.max(...cutoffs))}</>}
        </span>
        <span className="status">{partly ? 'Część tras puszczona' : WAVE_LABELS[wave.status]}</span>
        {forecast.waves[wave.id] && (
          <span className="muted" title={NEEDED_TITLE}>
            po puszczeniu: <Needed needed={forecast.waves[wave.id].needed} lost={forecast.waves[wave.id].lost} pickers={forecast.pickers} />
            {forecast.waves[wave.id].finishAt !== null && <> · skończą ok. {hhmm(forecast.waves[wave.id].finishAt!)}</>}
          </span>
        )}
        {wave.status === 'planned' && (
          <button type="button" className="release" onClick={onRelease} title={partly ? 'Puszcza trasy fali, które jeszcze czekają.' : undefined}>
            {partly ? 'Puść resztę' : 'Puść falę'}
          </button>
        )}
      </div>
      <ul className="routes">
        {routes
          .sort((a, b) => a.cutoff - b.cutoff || (a.id < b.id ? -1 : 1))
          .map((r) => {
            const os = ordersOf(r);
            const t = totals(os);
            return (
              <li key={r.id} id={`route-${r.id}`} className={`is-${r.status}${openRouteId === r.id ? ' is-selected' : ''}`}>
                <button type="button" onClick={() => onShow(r)}>
                  <span className="row">
                    <strong>{r.id}</strong>
                    {r.truck && r.truck.stage !== 'gone' && r.truckArrivedAt != null && <span className="plate" title="Tablica rejestracyjna TIR-a – taka jest na planie.">{truckPlate(seed, r.id)}</span>}
                    <span className="muted">{r.name}</span>
                    {r.status === 'released' && r.paperwork ? (
                      inOffice(r.id) ? (
                        <span className="status is-paperwork" title="Biuro robi teraz dokumenty tej trasy.">
                          Dokumenty w biurze
                        </span>
                      ) : (
                        <span className="status is-paperwork-queue">Czeka na biuro</span>
                      )
                    ) : (
                      <span className="status">{r.paused && r.status === 'released' ? 'Wstrzymana' : ROUTE_LABELS[r.status]}</span>
                    )}
                    {r.status === 'released' && r.pickBumpedAt !== undefined && !r.paperwork && (
                      <span className="status is-bumped" title="Kompletatorzy biorą palety tej trasy przed innymi (po dobraniach).">
                        na początek
                      </span>
                    )}
                  </span>
                  <span className="row muted">
                    cut-off {hhmm(r.cutoff)} · {os.length} {plural(os.length, 'sklep', 'sklepy', 'sklepów')}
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
                    {r.status === 'released' && t.picked + t.noStock >= t.cartons && <span className="ok"> · skompletowana</span>}
                    {r.status === 'released' && t.picked + t.noStock < t.cartons && forecast.routes[r.id] && (
                      <FinishAt at={forecast.routes[r.id].finishAt} deadline={pickDeadline(r)} />
                    )}
                    <TruckState route={r} now={now} queue={queue} routes={allRoutes} desks={desks} />
                  </span>
                  {r.status !== 'planned' && (
                    <span className="row bars">
                      <RouteBar route={r} t={t} world={world} inOffice={inOffice(r.id)} />
                    </span>
                  )}
                  <Problems t={t} />
                </button>
                {r.status === 'planned' && (
                  <button
                    type="button"
                    className="release route-release"
                    onClick={() => onReleaseRoute(r.id)}
                    title="Puszcza tylko tę trasę, bez reszty fali. Towar rezerwuje się teraz – przed trasami, które jeszcze czekają."
                  >
                    Puść trasę
                  </button>
                )}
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
                {r.status === 'released' && !r.paperwork && !r.loadDone && topBumped?.id !== r.id && t.picked + t.noStock < t.cartons && (
                  <button
                    type="button"
                    className="release route-release"
                    onClick={() => onBumpRoute(r.id)}
                    title="Palety tej trasy przeskakują kolejkę kompletacji we wszystkich podstrefach (po trasach danych na początek później). Kompletatorzy dokańczają bieżące palety."
                  >
                    Na początek
                  </button>
                )}
                {r.status === 'released' && !r.paperwork && (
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
                {openRouteId === r.id && !r.dockId && r.truck?.stage === 'parked' && (
                  <div className="assign">
                    <span>Podstaw TIR-a pod bramę:</span>
                    {freeDocks.length === 0 && <span className="muted">wszystkie bramy WZ są zajęte</span>}
                    {freeDocks.map((id) => (
                      <button key={id} type="button" onClick={() => sendRouteTruck(r.id, id)}>
                        {id.slice(3)}
                      </button>
                    ))}
                  </div>
                )}
                {openRouteId === r.id && <RouteStores route={r} orders={os} world={world} />}
              </li>
            );
          })}
      </ul>
    </li>
  );
}

/**
 * Pasek trasy: kompletacja (kartony, niebieski) → załadunek (palety na naczepie z palet trasy,
 * pomarańczowy) → wszystko zrobione (zielony). Odjechała niepełna – czerwony.
 */
function RouteBar({ route: r, t, world, inOffice }: { route: Route; t: Totals; world: SimWorldData; inOffice: boolean }) {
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
function TruckState({ route: r, now, queue, routes, desks }: { route: Route; now: number; queue: string[]; routes: Route[]; desks: number }) {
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
function RouteStores({ route, orders, world }: { route: Route; orders: OrderSummary[]; world: SimWorldData }) {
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
                world={world}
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
  world,
  onToggle,
}: {
  index: number;
  order: OrderSummary;
  open: boolean;
  issues: number;
  world: SimWorldData;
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
              <ProblemLine p={p} world={world} />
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
function ProblemLine({ p, world }: { p: ProductProblem; world: SimWorldData }) {
  const selectSku = useSelectionStore((s) => s.selectSku);
  const name = world.skus[p.skuId]?.name ?? p.skuId;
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
