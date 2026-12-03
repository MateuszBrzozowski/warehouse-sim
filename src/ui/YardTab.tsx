// Zakładka „Plac” (etap 10a): portiernia i parkingi w rękach gracza. Wspólna lista TIR-ów
// dostaw i tras – przed rejestracją widać tylko tablicę, po rejestracji: kto, po co
// i czy na czas. Gracz podstawia pod dok, odstawia na parking albo na parking zewnętrzny.

import type { GateMode, Id, InboundAppointment, Route, YardTruck } from '../sim/model/types';
import { truckPlate } from '../sim/plates';
import { plannedTruckArrival } from '../sim/systems/yard';
import { formatClock } from '../sim/time';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { DocksPanel } from './DocksPanel';
import { freeDockIds, seriesHint } from './dockUtils';
import { TruckTimes } from './TruckTimes';

const hhmm = (t: number) => formatClock(t).slice(0, 5);

const MODES: { mode: GateMode; label: string; hint: string }[] = [
  { mode: 'manual', label: 'ręcznie', hint: 'Po rejestracji TIR czeka przy szlabanie, aż zdecydujesz: dok, parking albo parking zewnętrzny. Kolejka stoi za nim.' },
  { mode: 'parkAll', label: 'wszyscy na parking', hint: 'Portier wpuszcza każdego na parking; gdy pełny – odsyła na parking zewnętrzny.' },
  { mode: 'turnAway', label: 'nikogo nie wpuszczaj', hint: 'Portier rejestruje i odsyła każdego na parking zewnętrzny. Wezwanych wpuszcza na parking.' },
];
/** Schowany automat portiera – tylko z ?debug w adresie (próby i debugowanie). */
const AUTO_MODE = { mode: 'auto' as GateMode, label: 'automat', hint: 'Automat portiera (debug): wpuszcza, gdy jest miejsce, i sam wzywa z parkingu zewnętrznego.' };
const debug = typeof location !== 'undefined' && new URLSearchParams(location.search).has('debug');

type YardItem =
  | { kind: 'inbound'; id: Id; truck: YardTruck; a: InboundAppointment }
  | { kind: 'route'; id: Id; truck: YardTruck; r: Route };

function minutes(s: number): string {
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

/** Co przywiózł albo po co przyjechał – czytelne dopiero po rejestracji. */
function Details({ item, now }: { item: YardItem; now: number }) {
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
        {r.dockId && <> · dok {r.dockId}</>}
      </span>
    </>
  );
}

export function YardTab() {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const appointments = useSimStore((s) => s.appointments);
  const routes = useSimStore((s) => s.routes);
  const setGateMode = useSimStore((s) => s.setGateMode);
  const gateSend = useSimStore((s) => s.gateSend);
  const callTruck = useSimStore((s) => s.callTruck);
  const assignDock = useSimStore((s) => s.assignDock);
  const sendRouteTruck = useSimStore((s) => s.sendRouteTruck);
  const setDispatchMode = useSimStore((s) => s.setDispatchMode);
  const setManual = useSimStore((s) => s.setManual);
  const focusPoint = useSelectionStore((s) => s.focusPoint);
  const selected = useSelectionStore((s) => s.selectedTruckId);

  if (!world || !snapshot) return null;
  const now = snapshot.time;
  const plate = (id: Id) => truckPlate(snapshot.seed, id);
  const free = freeDockIds(world, snapshot, appointments, routes);

  const items: YardItem[] = [
    ...appointments.flatMap((a) => (a.truck && a.truck.stage !== 'gone' ? [{ kind: 'inbound' as const, id: a.id, truck: a.truck, a }] : [])),
    ...routes.flatMap((r) => (r.truck && r.truck.stage !== 'gone' ? [{ kind: 'route' as const, id: r.id, truck: r.truck, r }] : [])),
  ];
  const at = (...stages: YardTruck['stage'][]) => items.filter((i) => stages.includes(i.truck.stage));
  const queue = at('gateQueue', 'arriving', 'gate')
    .filter((i) => i.truck.registeredAt == null)
    .sort((x, y) => (x.truck.queuedAt ?? 0) - (y.truck.queuedAt ?? 0));
  const deciding = items.filter((i) => i.truck.stage === 'gate' && i.truck.registeredAt != null);
  const parked = at('toParking', 'parked').sort((x, y) => (x.truck.parkingSpot ?? 0) - (y.truck.parkingSpot ?? 0));
  const outside = at('toExternal', 'external', 'returning');
  const parkingFree = world.layout.yard.parking.length - parked.length;
  const modes = debug ? [...MODES, AUTO_MODE] : MODES;
  const current = modes.find((m) => m.mode === snapshot.gateMode) ?? AUTO_MODE;

  const look = (t: YardTruck) => focusPoint(t.x, t.y);
  const dockButtons = (item: YardItem, onPick: (dockId: Id) => void) => {
    const ids = item.kind === 'inbound' ? free.inbound : item.kind === 'route' && item.r.dockId ? [item.r.dockId] : free.outbound;
    return (
      <>
        <span>{item.kind === 'inbound' ? 'Dok przyjęć:' : 'Dok wysyłek:'}</span>
        {ids.length === 0 && <span className="muted">brak wolnych</span>}
        {ids.map((id) => (
          <button key={id} type="button" title={id} onClick={() => onPick(id)}>
            {id.slice(3)}
          </button>
        ))}
      </>
    );
  };

  return (
    <section className="inbound-tab yard-tab">
      <h3>Plac – portiernia i parkingi</h3>
      <p className="summary-line">
        przy portierni {queue.length + deciding.length} · parking {parked.length}/{world.layout.yard.parking.length} · na zewnątrz {outside.length}
      </p>

      <div className="dispatch">
        <span>Portier:</span>
        <div className="segmented">
          {modes.map((m) => (
            <button key={m.mode} type="button" className={snapshot.gateMode === m.mode ? 'is-active' : undefined} onClick={() => setGateMode(m.mode)}>
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <p className="hint">{current.hint}</p>
      {debug && (
        <div className="assign debug-switches">
          <span>Automat (debug):</span>
          <label>
            <input type="checkbox" checked={snapshot.dispatchMode === 'auto'} onChange={(e) => setDispatchMode(e.target.checked ? 'auto' : 'manual')} /> doki
          </label>
          {(['palletTrucks', 'check', 'paperwork', 'putaway', 'replenish', 'picking', 'crew'] as const).map((k) => (
            <label key={k}>
              <input type="checkbox" checked={!snapshot.manual[k]} onChange={(e) => setManual({ ...snapshot.manual, [k]: !e.target.checked })} />{' '}
              {k === 'palletTrucks' ? 'paleciaki' : k === 'check' ? 'kontrola' : k === 'paperwork' ? 'biuro' : k === 'putaway' ? 'rozlokowanie' : k === 'replenish' ? 'uzupełnianie' : k === 'picking' ? 'podstrefy KP' : 'przesiadki ludzi'}
            </label>
          ))}
        </div>
      )}

      <h4>Czeka na Twoją decyzję</h4>
      {deciding.length === 0 && <p className="muted">Nikt.</p>}
      <ul className="appointments">
        {deciding.map((item) => (
          <li key={item.id} id={`yard-${item.id}`} className={`is-deciding${selected === item.id ? ' is-selected' : ''}`}>
            <button type="button" onClick={() => look(item.truck)}>
              <span className="row">
                <span className="plate">{plate(item.id)}</span>
                <span className="status is-late">czeka {minutes(now - (item.truck.registeredAt ?? now))}</span>
              </span>
              <Details item={item} now={now} />
            </button>
            <TruckTimes t={item.kind === 'inbound' ? { kind: 'inbound', a: item.a } : { kind: 'route', r: item.r }} now={now} />
            <div className="assign">{dockButtons(item, (dockId) => gateSend(item.id, { kind: 'dock', dockId }))}</div>
            <div className="assign">
              <button type="button" disabled={parkingFree <= 0} onClick={() => gateSend(item.id, { kind: 'parking' })}>
                Na parking ({parkingFree} wolnych)
              </button>
              <button type="button" onClick={() => gateSend(item.id, { kind: 'external' })}>
                Na parking zewnętrzny
              </button>
            </div>
          </li>
        ))}
      </ul>

      <DocksPanel />

      <h4>Kolejka do portierni</h4>
      {queue.length === 0 && <p className="muted">Pusto.</p>}
      <ul className="appointments">
        {queue.map((item) => (
          <li key={item.id} id={`yard-${item.id}`} className={selected === item.id ? 'is-selected' : undefined}>
            <button type="button" onClick={() => look(item.truck)}>
              <span className="row">
                <span className="plate">{plate(item.id)}</span>
                <span className="status">
                  {item.truck.stage === 'gate' ? `rejestracja – jeszcze ${Math.max(0, Math.ceil(((item.truck.stageUntil ?? now) - now) / 60))} min` : 'w kolejce'}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>

      <h4>Parking</h4>
      {parked.length === 0 && <p className="muted">Pusto.</p>}
      <ul className="appointments">
        {parked.map((item) => (
          <li key={item.id} id={`yard-${item.id}`} className={selected === item.id ? 'is-selected' : undefined}>
            <button type="button" onClick={() => look(item.truck)}>
              <span className="row">
                <span className="plate">{plate(item.id)}</span>
                <span className="status">{item.truck.stage === 'toParking' ? 'jedzie na parking' : 'na parkingu'}</span>
              </span>
              <Details item={item} now={now} />
            </button>
            <TruckTimes t={item.kind === 'inbound' ? { kind: 'inbound', a: item.a } : { kind: 'route', r: item.r }} now={now} />
            {item.truck.stage === 'parked' && (
              <div className="assign">
                {dockButtons(item, (dockId) => (item.kind === 'inbound' ? assignDock(item.id, dockId) : sendRouteTruck(item.id, dockId)))}
              </div>
            )}
          </li>
        ))}
      </ul>

      <h4>Parking zewnętrzny</h4>
      {outside.length === 0 && <p className="muted">Nikt.</p>}
      <ul className="appointments">
        {outside.map((item) => (
          <li key={item.id} id={`yard-${item.id}`} className={selected === item.id ? 'is-selected' : undefined}>
            <button type="button" onClick={() => look(item.truck)}>
              <span className="row">
                <span className="plate">{plate(item.id)}</span>
                <span className="status">
                  {item.truck.stage === 'returning'
                    ? `wraca – za ${Math.max(0, Math.ceil(((item.truck.stageUntil ?? now) - now) / 60))} min`
                    : item.truck.stage === 'toExternal'
                      ? 'odjeżdża'
                      : `czeka ${minutes(now - (item.truck.externalSince ?? now))}`}
                </span>
              </span>
              <Details item={item} now={now} />
            </button>
            <TruckTimes t={item.kind === 'inbound' ? { kind: 'inbound', a: item.a } : { kind: 'route', r: item.r }} now={now} />
            {item.truck.stage === 'external' && (
              <div className="assign">
                <button type="button" onClick={() => callTruck(item.id)}>
                  Wezwij na plac
                </button>
                <span className="muted">dojazd ok. 10–15 min</span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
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
