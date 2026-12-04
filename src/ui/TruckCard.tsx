// Karta TIR-a – ta sama w zakładce „Plac” i w okienku po kliknięciu ciężarówki na planie.
// Przed rejestracją widać tylko tablicę; po rejestracji: kto, po co, czy na czas i co z nim zrobić.

import type { Id, InboundAppointment, Route, YardTruck } from '../sim/model/types';
import { truckPlate } from '../sim/plates';
import { plannedTruckArrival } from '../sim/systems/yard';
import { formatClock } from '../sim/time';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';
import { freeDockIds, seriesDockFor, seriesHint } from './dockUtils';
import { TruckTimes } from './TruckTimes';

const hhmm = (t: number) => formatClock(t).slice(0, 5);

export type YardItem =
  | { kind: 'inbound'; id: Id; truck: YardTruck; a: InboundAppointment }
  | { kind: 'route'; id: Id; truck: YardTruck; r: Route };

export function yardItems(appointments: InboundAppointment[], routes: Route[]): YardItem[] {
  return [
    ...appointments.flatMap((a) => (a.truck && a.truck.stage !== 'gone' ? [{ kind: 'inbound' as const, id: a.id, truck: a.truck, a }] : [])),
    ...routes.flatMap((r) => (r.truck && r.truck.stage !== 'gone' ? [{ kind: 'route' as const, id: r.id, truck: r.truck, r }] : [])),
  ];
}

export function minutes(s: number): string {
  const m = Math.round(Math.abs(s) / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

/** Na czas, przed czasem czy spóźniony – względem awizacji. */
function punctuality(arrived: number, planned: number): { text: string; tone: string } {
  const d = arrived - planned;
  if (d < -30 * 60) return { text: `${minutes(d)} przed awizacją`, tone: 'is-early' };
  if (d > 15 * 60) return { text: `spóźniony ${minutes(d)}`, tone: 'is-late' };
  return { text: 'na czas', tone: 'is-ontime' };
}

/** Brama WZ na wysokości pola trasy (pole WZ-n i bufor WB-n leżą na osi bramy WZ-n). */
export function suggestedDoor(r: Route): Id | null {
  return r.fieldId ? `WZ-${r.fieldId.slice(3)}` : null;
}

const PICKED = new Set(['picked', 'loaded', 'shipped']);

/** Wszystkie sklepy trasy zebrane (palety stoją na polu albo już na naczepie). */
export function useRoutePicked(routeId: Id): boolean {
  return useSimStore((s) => {
    let any = false;
    for (const o of s.orders) {
      if (o.routeId !== routeId) continue;
      if (!PICKED.has(o.status)) return false;
      any = true;
    }
    return any;
  });
}

/** Gdzie leży towar trasy i pod którą bramę najlepiej podstawić (3.12, prośba gracza). */
function RouteWhere({ r }: { r: Route }) {
  const picked = useRoutePicked(r.id);
  if (!r.fieldId) return <span className="row small muted">towar: trasa czeka na pole odkładcze</span>;
  const buffer = r.fieldId.startsWith('WB');
  const door = suggestedDoor(r);
  // Skompletowana (4.12, gracz): zielone podświetlenie – TIR-a można podstawiać.
  const verb = picked ? 'skompletowana' : 'kompletowana';
  return (
    <span className={`row small route-where${picked ? ' is-picked' : ''}`}>
      {buffer ? `${verb} w buforze ${r.fieldId}` : `${verb} na polu ${r.fieldId}`}
      {r.dockId ? (
        <>
          {' '}
          · stoi pod bramą {r.dockId}
          {r.dockId !== door && <span className="warning-text"> (wozimy z {r.fieldId})</span>}
        </>
      ) : (
        <> · sugerowana brama {door}</>
      )}
    </span>
  );
}

/** Co przywiózł albo po co przyjechał – czytelne dopiero po rejestracji. */
export function Details({ item, now }: { item: YardItem; now: number }) {
  if (item.kind === 'inbound') {
    const a = item.a;
    const pallets = a.expected.reduce((n, e) => n + e.pallets, 0);
    const p = punctuality(a.arrivedAt ?? now, a.slotStart);
    return (
      <>
        <span className="row">
          <strong>Dostawa {a.id}</strong>
          <span className="muted">{a.carrier}</span>
        </span>
        <span className="row muted">
          {pallets} palet · okno {hhmm(a.slotStart)} · <span className={p.tone}>{p.text}</span>
        </span>
        <SeriesHint a={a} />
      </>
    );
  }
  const r = item.r;
  const p = punctuality(r.truckArrivedAt ?? now, plannedTruckArrival(r));
  return (
    <>
      <span className="row">
        <strong>Po trasę {r.id}</strong>
        <span className="muted">{r.name}</span>
      </span>
      <span className="row muted">
        {r.orderIds.length} sklepów · awizacja {hhmm(plannedTruckArrival(r))} · cut-off {hhmm(r.cutoff)} · <span className={p.tone}>{p.text}</span>
      </span>
      <RouteWhere r={r} />
    </>
  );
}

/** Dok z serii dostaw i czy TIR już może pod niego podjechać. */
function SeriesHint({ a }: { a: InboundAppointment }) {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const appointments = useSimStore((s) => s.appointments);
  if (!world || !snapshot) return null;
  const hint = seriesHint(world, snapshot, appointments, a);
  return hint ? <span className={`row small ${hint.tone}`}>{hint.text}</span> : null;
}

/** Status TIR-a w jednym zdaniu (nagłówek karty). */
function statusOf(item: YardItem, now: number): { text: string; tone?: string } {
  const t = item.truck;
  const dock = item.kind === 'inbound' ? item.a.dockId : item.r.dockId;
  switch (t.stage) {
    case 'gateQueue':
    case 'arriving':
      return { text: 'w kolejce do portierni' };
    case 'gate':
      return t.registeredAt == null
        ? { text: `rejestracja – jeszcze ${Math.max(0, Math.ceil(((t.stageUntil ?? now) - now) / 60))} min` }
        : { text: `czeka ${minutes(now - (t.registeredAt ?? now))}`, tone: 'is-late' };
    case 'toParking':
      return { text: 'jedzie na parking' };
    case 'parked':
      return { text: 'na parkingu' };
    case 'toDock':
      return { text: `jedzie pod ${dock ?? 'dok'}` };
    case 'docked':
      return { text: `pod dokiem ${dock ?? ''}` };
    case 'leaving':
      return { text: 'odjeżdża' };
    case 'toExternal':
      return { text: 'odjeżdża na parking zewnętrzny' };
    case 'external':
      return { text: `na parkingu zewnętrznym ${minutes(now - (t.externalSince ?? now))}` };
    case 'returning':
      return { text: `wraca – za ${Math.max(0, Math.ceil(((t.stageUntil ?? now) - now) / 60))} min` };
    default:
      return { text: t.stage };
  }
}

/**
 * Karta TIR-a z akcjami zależnymi od etapu: przy portierni – dok, parking, parking zewnętrzny;
 * na parkingu – dok; na parkingu zewnętrznym – wezwanie. `onLook` – klik w nagłówek (pokaż na planie).
 */
export function TruckCard({ item, onLook }: { item: YardItem; onLook?: () => void }) {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const appointments = useSimStore((s) => s.appointments);
  const routes = useSimStore((s) => s.routes);
  const gateSend = useSimStore((s) => s.gateSend);
  const callTruck = useSimStore((s) => s.callTruck);
  const assignDock = useSimStore((s) => s.assignDock);
  const sendRouteTruck = useSimStore((s) => s.sendRouteTruck);
  const showDock = useTabletStore((s) => s.showDock);
  const showOutbound = useTabletStore((s) => s.showOutbound);
  if (!world || !snapshot) return null;
  const now = snapshot.time;
  const t = item.truck;
  const registered = t.registeredAt != null || !['gateQueue', 'arriving', 'gate'].includes(t.stage);
  const deciding = t.stage === 'gate' && t.registeredAt != null;
  const status = statusOf(item, now);
  const free = freeDockIds(world, snapshot, appointments, routes);
  const parkingFree = world.layout.yard.parking.length - [...appointments.map((a) => a.truck), ...routes.map((r) => r.truck)].filter((x) => x && (x.stage === 'toParking' || x.stage === 'parked')).length;
  const dock = item.kind === 'inbound' ? item.a.dockId : item.r.dockId;

  const dockButtons = (onPick: (dockId: Id) => void) => {
    // TIR trasy: najpierw sugerowana brama (na wysokości pola trasy), potem kolejne najbliżej niej.
    const near = (r: Route) => {
      const n = r.fieldId ? Number(r.fieldId.slice(3)) : 0;
      return [...free.outbound].sort((a, b) => Math.abs(Number(a.slice(3)) - n) - Math.abs(Number(b.slice(3)) - n) || a.localeCompare(b));
    };
    // Dostawa: najpierw dok jej serii (gdy wolny), potem reszta po kolei.
    const series = item.kind === 'inbound' ? seriesDockFor(world, snapshot, appointments, item.a) : null;
    const ids =
      item.kind === 'inbound'
        ? [...free.inbound].sort((a, b) => Number(b === series) - Number(a === series))
        : item.r.dockId
          ? [item.r.dockId]
          : near(item.r);
    const suggested = item.kind === 'inbound' ? series : suggestedDoor(item.r);
    // „Podstaw tutaj” (4.12): wybór doku na karcie TIR-a, przy każdym ↗ – ten dok w „Dokach”.
    return (
      <div className="assign dock-picks">
        <span>Podstaw pod:</span>
        {ids.length === 0 && <span className="muted">{item.kind === 'inbound' ? 'brak wolnych doków PZ' : 'brak wolnych bram WZ'}</span>}
        {ids.map((id) => (
          <span key={id} className={`dock-pick${id === suggested ? ' is-suggested' : ''}`}>
            <button type="button" title={id === suggested ? `${id} – podpowiedź` : id} onClick={() => onPick(id)}>
              {id}
            </button>
            <button type="button" className="dock-link" title={`Pokaż ${id} w „Dokach”`} onClick={() => showDock(id)}>
              ↗
            </button>
          </span>
        ))}
      </div>
    );
  };

  const head = (
    <>
      <span className="row">
        <span className="plate">{truckPlate(snapshot.seed, item.id)}</span>
        <span className={`status${status.tone ? ` ${status.tone}` : ''}`}>{status.text}</span>
      </span>
      {registered && <Details item={item} now={now} />}
    </>
  );
  const ref = item.kind === 'inbound' ? ({ kind: 'inbound', a: item.a } as const) : ({ kind: 'route', r: item.r } as const);

  return (
    <>
      {onLook ? (
        <button type="button" onClick={onLook}>
          {head}
        </button>
      ) : (
        <div className="truck-card-head">{head}</div>
      )}
      {registered && <TruckTimes t={ref} now={now} />}
      {deciding && (
        <>
          {dockButtons((dockId) => gateSend(item.id, { kind: 'dock', dockId }))}
          <div className="assign">
            <button type="button" disabled={parkingFree <= 0} onClick={() => gateSend(item.id, { kind: 'parking' })}>
              Na parking ({parkingFree} wolnych)
            </button>
            <button type="button" onClick={() => gateSend(item.id, { kind: 'external' })}>
              Na parking zewnętrzny
            </button>
          </div>
        </>
      )}
      {t.stage === 'parked' && dockButtons((dockId) => (item.kind === 'inbound' ? assignDock(item.id, dockId) : sendRouteTruck(item.id, dockId)))}
      {t.stage === 'external' && (
        <div className="assign">
          <button type="button" onClick={() => callTruck(item.id)}>
            Wezwij na plac
          </button>
          <span className="muted">dojazd ok. 10–15 min</span>
        </div>
      )}
      {((dock && (t.stage === 'toDock' || t.stage === 'docked')) || (item.kind === 'route' && registered)) && (
        <div className="assign">
          {dock && (t.stage === 'toDock' || t.stage === 'docked') && (
            <button type="button" onClick={() => showDock(dock)} title="Otwórz „Doki” w tablecie na tym doku">
              Dok {dock} w tablecie
            </button>
          )}
          {item.kind === 'route' && registered && (
            <button type="button" onClick={() => showOutbound(item.id)} title="Otwórz „Wysyłki” w tablecie na tej trasie">
              Trasa {item.id} w Wysyłkach
            </button>
          )}
        </div>
      )}
    </>
  );
}
