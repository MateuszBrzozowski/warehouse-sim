// Zakładka „Wysyłki” w tablecie (4.12, z zakładki w pasku): trasy dnia. Na górze puszczanie tras
// (na czas / ręcznie, limit naraz w kompletacji). Po lewej tabela tras według cut-off z filtrem
// etapu, po prawej wybrana trasa: stan, braki z przyczynami, akcje kompletacji (puść, na początek,
// wstrzymaj) i sklepy. Decyzje o TIR-ze (podstaw, załaduj, odjazd teraz, dokumenty) są w „Placu”,
// „Dokach” i „Biurze” – stąd prowadzi do nich odnośnik ↗.

import { memo, useEffect, useState } from 'react';
import type { Route, RouteStatus, WaveKind } from '../sim/model/types';
import type { OrderSummary, ProductProblem, SimWorldData } from '../sim/protocol';
import { pickDeadline } from '../sim/wms/pickForecast';
import { deskFinishTimes } from '../sim/systems/paperwork';
import { isShippingDay, WAVE_KINDS, WAVE_NAMES, waveOrdersAt } from '../sim/worldgen/contract';
import { dayLabel } from './planLabels';
import { plannedTruckArrival } from '../sim/systems/yard';
import { formatClock, readClock } from '../sim/time';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';
import { showTruckInTablet } from './truckLinks';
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

type Filter = 'all' | Stage;
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'wszystkie' },
  { id: 'queue', label: 'do puszczenia' },
  { id: 'pick', label: 'kompletacja' },
  { id: 'dock', label: 'załadunek i biuro' },
  { id: 'gone', label: 'odjechały' },
];

const RELEASE_HINT: Record<string, string> = {
  onTime: 'WMS wpuszcza trasy według cut-off, gdy w kompletacji jest mniej tras niż limit. Skompletowana trasa zwalnia miejsce. „Puść teraz” (w szczegółach trasy) wpuszcza trasę od razu, ponad limit.',
  manual: 'Po spływie zamówień trasy czekają na Ciebie: puść je pojedynczo (w szczegółach trasy) albo wszystkie naraz. Pilnuj godzin cut-off.',
  auto: 'Automat (debug) puszcza całą falę w chwili spływu zamówień.',
};

/** Klik w wiersz – stała funkcja, żeby wiersze z memo nie przerysowywały się od nowych domknięć. */
const selectRouteId = (id: string) => useSelectionStore.setState({ selectedRouteId: id });

export function OutboundApp() {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const routes = useSimStore((s) => s.routes);
  const orders = useSimStore((s) => s.orders);
  const vehicles = useSimStore((s) => s.vehicles);
  const releaseWave = useSimStore((s) => s.releaseWave);
  const setWaveMode = useSimStore((s) => s.setWaveMode);
  const setPickAhead = useSimStore((s) => s.setPickAhead);
  const openId = useSelectionStore((s) => s.selectedRouteId);
  const focusOutbound = useTabletStore((s) => s.focusOutbound);
  const [filter, setFilter] = useState<Filter>('all');

  // Odnośnik „→ Wysyłki” (karta TIR-a): pokaż wszystkie, przewiń do wiersza i mrugnij nim raz.
  useEffect(() => {
    if (!focusOutbound) return;
    setFilter('all');
    useSelectionStore.setState({ selectedRouteId: focusOutbound.id });
    requestAnimationFrame(() => {
      const el = document.getElementById(`out-${focusOutbound.id}`);
      if (!el) return;
      el.scrollIntoView({ block: 'center' });
      el.classList.remove('is-flash');
      void el.offsetWidth;
      el.classList.add('is-flash');
    });
    useTabletStore.setState({ focusOutbound: null });
  }, [focusOutbound]);

  if (!world || !snapshot) return null;
  const now = snapshot.time;
  const today = readClock(now).day;
  const ordersByRoute = new Map<string, OrderSummary[]>();
  for (const o of orders) {
    if (!ordersByRoute.has(o.routeId)) ordersByRoute.set(o.routeId, []);
    ordersByRoute.get(o.routeId)!.push(o);
  }
  const todayRoutes = routes.filter((r) => readClock(r.cutoff).day === today);
  const todayIds = new Set(todayRoutes.map((r) => r.id));
  const sum = totals(orders.filter((o) => todayIds.has(o.routeId)));
  const count = (s: RouteStatus) => todayRoutes.filter((r) => r.status === s).length;

  // Trasy według cut-off; odjechałe – tylko z dzisiejszym cut-off.
  const rows: { route: Route; t: Totals; stage: Stage }[] = [];
  for (const r of [...routes].sort((a, b) => a.cutoff - b.cutoff || (a.id < b.id ? -1 : 1))) {
    const t = totals(ordersByRoute.get(r.id) ?? []);
    const stage = stageOf(r, t);
    if (stage === 'gone' && !todayIds.has(r.id)) continue;
    rows.push({ route: r, t, stage });
  }
  const countOf = (f: Filter) => (f === 'all' ? rows.length : rows.filter((x) => x.stage === f).length);
  const shown = filter === 'all' ? rows : rows.filter((x) => x.stage === filter);
  const onTime = snapshot.waveMode === 'onTime';
  const ahead = snapshot.pickAhead;
  const spill = nextSpill(now);
  const queued = rows.filter((x) => x.stage === 'queue');
  const queuedWaves = [...new Set(queued.map((x) => x.route.waveId))];
  const picking = rows.filter((x) => x.stage === 'pick').length;
  const sel = openId ? rows.find((x) => x.route.id === openId) : undefined;

  return (
    <section className="inbound-tab inbound-app outbound-tab outbound-app">
      <div className="inbound-top">
        <span className="summary-line">
          Dzień {today}: {todayRoutes.length} tras · czeka {count('planned')} · w toku {count('released')} · odjechało {count('departed')} · kartony{' '}
          {sum.picked}/{sum.cartons}
        </span>
        <Problems t={sum} />
      </div>
      {noPalletTruckFor(vehicles, 'load') && <p className="warning">Żaden paleciak nie robi załadunku – TIR-y tras będą stać pod dokami.</p>}
      {noReplenish(vehicles) && <p className="warning">Żaden reach truck nie robi uzupełniania – półki kompletacyjne się opróżnią, a trasy pojadą niepełne.</p>}

      <div className="release-box out-release" title={RELEASE_HINT[snapshot.waveMode]}>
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
        {/* Limit stoi zawsze (w trybie ręcznym wyszarzony) – nic obok nie skacze. */}
        <span className={`ahead${onTime ? '' : ' is-off'}`}>
          <span title="Ile tras naraz może być w kompletacji. Więcej naraz – kompletatorzy rozpraszają się po całej hali i trasy kończą później.">naraz w kompl.:</span>
          <button type="button" disabled={!onTime || ahead <= 1} onClick={() => setPickAhead(ahead - 1)} aria-label="Mniej tras">
            −
          </button>
          <strong>{ahead}</strong>
          <button type="button" disabled={!onTime || ahead >= 48} onClick={() => setPickAhead(ahead + 1)} aria-label="Więcej tras">
            +
          </button>
          <span className="muted">teraz {picking}</span>
        </span>
        <span className="muted stage-info" title={NEEDED_TITLE}>
          <Needed needed={snapshot.pickForecast.needed} lost={snapshot.pickForecast.lost} pickers={snapshot.pickForecast.pickers} />
        </span>
        <span className="muted out-spill">
          {spill ? `następny spływ: fala ${WAVE_NAMES[spill.kind]} (${dayLabel(spill.departDay)}) o ${hhmm(spill.at)}` : ''}
        </span>
        {snapshot.waveMode === 'manual' && (
          <button type="button" className="release" disabled={queuedWaves.length === 0} onClick={() => queuedWaves.forEach((id) => releaseWave(id))}>
            Puść wszystkie
          </button>
        )}
      </div>

      <div className="inbound-columns">
        <div className="inbound-col">
          <div className="inbound-filters">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" aria-pressed={filter === f.id} className={filter === f.id ? 'is-active' : undefined} onClick={() => setFilter(f.id)}>
                {f.label} <span className="muted">{countOf(f.id)}</span>
              </button>
            ))}
          </div>
          <div className="inbound-head in-row">
            <span>cut-off</span>
            <span>trasa</span>
            <span>miasto</span>
            <span>etap</span>
            <span>kartony</span>
            <span>TIR / dok</span>
          </div>
          <div className="inbound-scroll">
            {shown.length === 0 && <p className="muted">Nic w tym widoku.</p>}
            {shown.map(({ route, t, stage }) => (
              <RouteRow
                key={route.id}
                route={route}
                t={t}
                stage={stage}
                queuePlace={stage === 'queue' && onTime ? queued.findIndex((x) => x.route.id === route.id) + 1 : null}
                onTrailer={stage === 'dock' && route.dockId ? (world.locations[route.dockId]?.palletIds.length ?? 0) : 0}
                onField={stage === 'dock' ? palletsOnField(route, world) : 0}
                selected={openId === route.id}
                now={now}
                queue={snapshot.paperworkQueue}
                desks={snapshot.officeDesks}
                finishAt={snapshot.pickForecast.routes[route.id]?.finishAt}
              />
            ))}
          </div>
        </div>

        <div className="inbound-col inbound-detail">
          {!sel ? (
            <p className="muted">Kliknij trasę na liście, żeby zobaczyć szczegóły, sklepy i braki.</p>
          ) : (
            <RouteDetails route={sel.route} t={sel.t} stage={sel.stage} orders={ordersByRoute.get(sel.route.id) ?? []} />
          )}
        </div>
      </div>
    </section>
  );
}

interface RowProps {
  route: Route;
  t: Totals;
  stage: Stage;
  queuePlace: number | null;
  /** Palety na naczepie i na polu trasy (liczone tylko w etapie „Załadunek i biuro”). */
  onTrailer: number;
  onField: number;
  selected: boolean;
  now: number;
  queue: string[];
  desks: number;
  finishAt: number | null | undefined;
}

/** Etap trasy w jednej linijce – co się z nią dzieje teraz. */
function stageText(p: RowProps): { text: string; late: boolean } {
  const { route: r, t, now } = p;
  switch (p.stage) {
    case 'queue': {
      const late = now > pickDeadline(r);
      return { text: `${p.queuePlace !== null ? `kolejka ${p.queuePlace}.` : 'czeka na puszczenie'}${late ? ' · już po czasie' : ''}`, late };
    }
    case 'pick':
      if (r.paused) return { text: 'kompletacja wstrzymana', late: true };
      if (!r.fieldId) return { text: 'czeka na pole odkładcze', late: true };
      if (p.finishAt === null) return { text: 'kompletacja · brak KP', late: true };
      if (p.finishAt !== undefined) return { text: `kompletacja · ok. ${hhmm(p.finishAt)}`, late: p.finishAt > pickDeadline(r) };
      return { text: 'kompletacja', late: false };
    case 'gone': {
      const late = r.departedAt !== null ? Math.floor((r.departedAt - r.cutoff) / 60) : 0;
      return { text: `odjechała ${r.departedAt !== null ? hhmm(r.departedAt) : ''}${late > 0 ? ` (+${late} min)` : ''}${t.missing > 0 ? ` · −${t.missing} kart.` : ''}`, late: late > 0 || t.missing > 0 };
    }
    case 'dock': {
      const after = now > r.cutoff ? Math.floor((now - r.cutoff) / 60) : 0;
      let text: string;
      if (r.paperwork) {
        const at = p.queue.indexOf(r.id);
        text = at >= 0 && at < p.desks ? 'dokumenty w biurze' : `biuro: ${at - p.desks + 1}. w kolejce`;
      } else if (r.loadDone) text = 'czeka na dokumenty WZ';
      else if (r.truck?.stage === 'docked') text = `załadunek ${p.onTrailer}/${p.onTrailer + p.onField} pal.`;
      else text = pickedAll(t) ? 'skompletowana · czeka na TIR-a' : 'czeka na TIR-a';
      return { text: `${text}${after > 0 ? ` · +${after} min` : ''}`, late: after > 0 };
    }
  }
}

/** Gdzie jest TIR trasy – krótko, do kolumny „TIR / dok”. */
function truckText(r: Route, now: number): { text: string; late: boolean } {
  if (r.status === 'departed') return { text: r.loadedPallets !== undefined ? `pojechało ${r.loadedPallets} pal.` : '–', late: false };
  if (r.truck && r.truck.stage !== 'gone') {
    if ((r.truck.stage === 'docked' || r.truck.stage === 'toDock') && r.dockId) return { text: r.truck.stage === 'docked' ? `pod ${r.dockId}` : `jedzie pod ${r.dockId}`, late: false };
    return { text: TRUCK_SHORT[r.truck.stage] ?? 'TIR w drodze', late: false };
  }
  const planned = plannedTruckArrival(r);
  return now > planned ? { text: 'TIR spóźniony', late: true } : { text: `TIR ${hhmm(planned)}`, late: false };
}

/**
 * Wszystko, co widać w wierszu trasy, jako tekst. Wiersz przerysowuje się tylko, gdy on się zmieni
 * (4.12): przy kilkudziesięciu trasach przerysowanie wszystkich 7 razy na sekundę zacinało grę.
 * Świata (world) nie podajemy w propsach: React w trybie dev porównuje zmienione propsy w głąb
 * (ścieżki wydajności), a świat to tysiące lokacji i palet.
 */
function rowKey(p: RowProps): string {
  const r = p.route;
  return [
    r.id, r.name, r.cutoff, r.pickBumpedAt, p.selected, p.t.picked, p.t.cartons,
    stageText(p).text, stageText(p).late, truckText(r, p.now).text, truckText(r, p.now).late,
  ].join('|');
}

const RouteRow = memo(function RouteRow(p: RowProps) {
  const { route: r, t, stage, selected } = p;
  const st = stageText(p);
  const tr = truckText(r, p.now);
  const pct = t.cartons ? (100 * t.picked) / t.cartons : 0;
  return (
    <div id={`out-${r.id}`} className={`in-row is-${stage}${selected ? ' is-selected' : ''}`} onClick={() => selectRouteId(r.id)}>
      <span>{hhmm(r.cutoff)}</span>
      <strong>
        {r.id}
        {r.pickBumpedAt !== undefined && stage === 'pick' && (
          <span className="is-bumped" title="Na początku kolejki kompletacji – kompletatorzy biorą jej palety przed innymi (po dobraniach).">
            {' '}
            ↑
          </span>
        )}
      </strong>
      <span className="one-line muted">{r.name}</span>
      <span className={`one-line${st.late ? ' late' : ''}`} title={st.text}>
        {st.text}
      </span>
      <span className="in-progress" title={`zebrane ${t.picked} z ${t.cartons} kartonów`}>
        <span className="in-track">
          <i className={stage === 'gone' && t.missing > 0 ? 'is-short' : stage === 'gone' || pickedAll(t) ? 'is-stored' : 'is-checked'} style={{ width: `${pct}%` }} />
        </span>
        <b>
          {t.picked}/{t.cartons}
        </b>
      </span>
      <span className={`one-line ${tr.late ? 'late' : 'muted'}`} title={tr.text}>
        {tr.text}
      </span>
    </div>
  );
}, (a, b) => rowKey(a) === rowKey(b));

/** Wybrana trasa: stan, paski, braki, akcje kompletacji, odnośniki do Placu/Doków/Biura i sklepy. */
function RouteDetails({ route: r, t, stage, orders: os }: { route: Route; t: Totals; stage: Stage; orders: OrderSummary[] }) {
  const world = useSimStore((s) => s.world);
  const now = useSimStore((s) => s.snapshot?.time ?? 0);
  const queue = useSimStore((s) => s.snapshot?.paperworkQueue ?? NO_QUEUE);
  const desks = useSimStore((s) => s.snapshot?.officeDesks ?? 1);
  const seed = useSimStore((s) => s.snapshot?.seed ?? 0);
  const finishAt = useSimStore((s) => s.snapshot?.pickForecast.routes[r.id]?.finishAt);
  const waveMode = useSimStore((s) => s.snapshot?.waveMode);
  const allRoutes = useSimStore((s) => s.routes);
  const onReleaseRoute = useSimStore((s) => s.releaseRoute);
  const onPauseRoute = useSimStore((s) => s.setRoutePaused);
  const onBumpRoute = useSimStore((s) => s.bumpRoutePick);
  const focusPoint = useSelectionStore((s) => s.focusPoint);
  const setOpen = useTabletStore((s) => s.setOpen);
  const openApp = useTabletStore((s) => s.openApp);
  if (!world) return null;
  const at = queue.indexOf(r.id);
  const inOffice = at >= 0 && at < desks;
  // Trasa, którą gracz dał „na początek” ostatnio – stoi na samej górze kolejki kompletacji.
  const topBumped = allRoutes.reduce<Route | null>((best, x) => (x.status === 'released' && x.pickBumpedAt !== undefined && (!best || x.pickBumpedAt > best.pickBumpedAt!) ? x : best), null);
  const big = stageText({ route: r, t, stage, queuePlace: null, onTrailer: r.dockId ? (world.locations[r.dockId]?.palletIds.length ?? 0) : 0, onField: palletsOnField(r, world), selected: true, now, queue, desks, finishAt });
  const truckOnYard = r.truck && r.truck.stage !== 'gone' && r.truck.stage !== 'leaving' && r.truck.stage !== 'docked' && r.truck.stage !== 'toDock';
  const truckAtDock = r.dockId && (r.truck?.stage === 'docked' || r.truck?.stage === 'toDock');
  // „📍 na mapie”: pole trasy (przed bramą albo w buforze), bez pola – TIR albo jego brama.
  const spot = r.fieldId ? world.locations[fieldSpotsOf(world, r.fieldId)[0]] : undefined;
  const dock = r.dockId ? world.layout.docks.find((d) => d.id === r.dockId) : undefined;
  const mapPoint = spot && r.status !== 'departed' ? { x: spot.x + 6, y: spot.y } : r.truck && r.truck.stage !== 'gone' ? { x: r.truck.x, y: r.truck.y } : dock ? { x: dock.x - 15, y: dock.y + dock.h / 2 } : null;
  return (
    <div className="inbound-detail-body">
      <div className="row">
        <span className="doc-badge doc-wz">WZ</span>
        <strong>{r.id}</strong>
        <span>{r.name}</span>
        {r.truck && r.truck.stage !== 'gone' && r.truckArrivedAt != null && (
          <span className="plate" title="Tablica rejestracyjna TIR-a – taka jest na planie.">
            {truckPlate(seed, r.id)}
          </span>
        )}
        <span className="muted">cut-off {hhmm(r.cutoff)}</span>
      </div>
      <p className={`inbound-stage${big.late ? ' late' : ''}`}>
        {STAGE_TITLE[stage]}
        {big.text.replace(/^kompletacja( · )?/, '') && <> · {big.text.replace(/^kompletacja( · )?/, '')}</>}
      </p>
      <p className="muted">
        {os.length} {plural(os.length, 'sklep', 'sklepy', 'sklepów')}
        {r.fieldId && r.status !== 'departed' && (
          <>
            {' '}
            · pole {r.fieldId}
            {r.fieldId.startsWith('WB') ? ' (bufor)' : ''}, na polu {palletsOnField(r, world)} pal.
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
        {r.status === 'released' && !pickedAll(t) && finishAt !== undefined && <FinishAt at={finishAt} deadline={pickDeadline(r)} />}
        <TruckState route={r} now={now} queue={queue} desks={desks} />
      </p>
      {r.status !== 'planned' && (
        <div className="bars">
          <RouteBar route={r} t={t} inOffice={inOffice} />
        </div>
      )}
      <Problems t={t} />
      <div className="route-actions">
        {stage === 'queue' && (
          <button
            type="button"
            className="release route-release"
            onClick={() => onReleaseRoute(r.id)}
            title="Puszcza tę trasę od razu (w trybie „na czas” ponad limit). Towar rezerwuje się teraz – przed trasami, które jeszcze czekają."
          >
            {waveMode === 'manual' ? 'Puść' : 'Puść teraz'}
          </button>
        )}
        {r.status === 'released' && !r.paperwork && !r.loadDone && topBumped?.id !== r.id && !pickedAll(t) && (
          <button
            type="button"
            className="release route-release"
            onClick={() => onBumpRoute(r.id)}
            title="Palety tej trasy przeskakują kolejkę kompletacji we wszystkich alejach (po trasach danych na początek później). Kompletatorzy dokańczają bieżące palety."
          >
            Na początek
          </button>
        )}
        {r.status === 'released' && !r.paperwork && !pickedAll(t) && (
          <button
            type="button"
            className="release route-release"
            onClick={() => onPauseRoute(r.id, !r.paused)}
            title={r.paused ? 'Kompletatorzy znów biorą palety tej trasy.' : 'Kompletatorzy nie biorą nowych palet tej trasy; zaczęte (także na P&D) jadą do końca. Trasa i tak odjedzie o cut-off.'}
          >
            {r.paused ? 'Wznów kompletację' : 'Wstrzymaj kompletację'}
          </button>
        )}
      </div>
      <div className="assign">
        {truckAtDock && (
          <button type="button" onClick={() => showTruckInTablet(r.id)} title="Załadunek, „Odjazd teraz” i dokumenty WZ – w „Dokach”">
            Doki: {r.dockId} ↗
          </button>
        )}
        {truckOnYard && (
          <button type="button" onClick={() => showTruckInTablet(r.id)} title="Podstawienie TIR-a pod bramę – w „Placu”">
            Plac ↗
          </button>
        )}
        {r.paperwork && (
          <button type="button" onClick={() => openApp('office')} title="Kolejność dokumentów w biurze – w „Biurze”">
            Biuro ↗
          </button>
        )}
        {mapPoint && (
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              focusPoint(mapPoint.x, mapPoint.y);
            }}
            title="Zamknij tablet i pokaż pole trasy (albo jej TIR-a) na mapie"
          >
            📍 na mapie
          </button>
        )}
      </div>
      <h5>Sklepy (w kolejności rozwożenia)</h5>
      <RouteStores route={r} orders={os} />
    </div>
  );
}

const STAGE_TITLE: Record<Stage, string> = {
  queue: 'Do puszczenia',
  pick: 'Kompletacja',
  dock: 'Załadunek i biuro',
  gone: 'Odjechała',
};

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
