// Zakładka „Przyjęcia”: plan dostaw na dziś i postęp każdego TIR-a
// (rozładunek → kontrola → rozlokowanie → odjazd).

import type { AppointmentStatus, Equipment, Id, InboundAppointment, Pallet } from '../sim/model/types';
import type { SimWorldData } from '../sim/protocol';
import { formatClock, readClock } from '../sim/time';
import { noPutaway } from '../sim/wms/roles';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { truckPlate } from '../sim/plates';
import { InboundWindowsEditor } from './PlanPanels';

const STATUS_LABELS: Record<AppointmentStatus, string> = {
  planned: 'Zaplanowany',
  yard: 'Na placu',
  atDock: 'Przy rampie – czeka na rozładunek',
  unloading: 'Rozładunek i kontrola',
  checked: 'Dokumenty PZ',
  closed: 'Odjechał',
};

const PALLET_STATUS: Partial<Record<Pallet['status'], string>> = {
  inbound: 'przed kontrolą',
  checked: 'sprawdzona',
  stored: 'w rezerwie',
};

const hhmm = (t: number) => formatClock(t).slice(0, 5);
/** Schowany automat (dyspozytor placu) – tylko z ?debug w adresie. */
const debug = typeof location !== 'undefined' && new URLSearchParams(location.search).has('debug');

/** Co się dzieje z TIR-em przy rampie: paleciaki przy nim i palety na naczepie. */
interface RampInfo {
  trucks: Id[];
  onTrailer: number;
}

function rampInfo(a: InboundAppointment, world: SimWorldData, vehicles: Equipment[]): RampInfo {
  return {
    trucks: vehicles.filter((v) => v.assignedAppointmentId === a.id).map((v) => v.id),
    onTrailer: a.dockId ? (world.locations[a.dockId]?.palletIds.length ?? 0) : 0,
  };
}

/** TIR przy rampie z towarem na naczepie, przy którym nikt nie pracuje. */
const idleAtRamp = (a: InboundAppointment, r: RampInfo) =>
  (a.status === 'atDock' || a.status === 'unloading') && r.onTrailer > 0 && r.trucks.length === 0;

function rampLabel(a: InboundAppointment, r: RampInfo): string {
  if (a.status !== 'atDock' && a.status !== 'unloading') return STATUS_LABELS[a.status];
  if (r.onTrailer === 0) return 'Kontrola i rozlokowanie';
  if (a.unloadHeld) return 'Rozładunek wstrzymany';
  if (r.trucks.length > 0) return `Rozładunek: ${r.trucks.join(', ')}`;
  return a.status === 'atDock' ? STATUS_LABELS.atDock : 'Rozładunek – czeka na paleciak';
}

/** Gdzie jest TIR i co się z nim dzieje – po polsku. */
function stageLabel(a: InboundAppointment, r: RampInfo): string {
  const t = a.truck;
  if (!t) return STATUS_LABELS[a.status];
  switch (t.stage) {
    case 'gateQueue':
      return 'W kolejce do portierni';
    case 'arriving':
      return 'Wjeżdża na plac';
    case 'gate':
      return 'Na portierni (rejestracja)';
    case 'waiting':
      return 'Czeka przy portierni';
    case 'toParking':
      return 'Jedzie na parking';
    case 'parked':
      return `Na parkingu P${(t.parkingSpot ?? 0) + 1}`;
    case 'toDock':
      return `Jedzie pod dok ${a.dockId}`;
    case 'docked':
      return rampLabel(a, r);
    case 'leaving':
      return 'Odjeżdża';
    case 'gone':
      return 'Odjechał';
    case 'toExternal':
      return 'Odjeżdża na parking zewnętrzny';
    case 'external':
      return `Parking zewnętrzny – czeka na wezwanie${t.externalSince != null ? ` (od ${hhmm(t.externalSince)})` : ''}`;
    case 'returning':
      return 'Wezwany – w drodze na plac';
  }
}

/** TIR, który zajmuje dok: jedzie pod niego albo stoi przy rampie (odjeżdżający już go zwalnia). */
function occupantOf(dockId: Id, appointments: InboundAppointment[]): InboundAppointment | undefined {
  return appointments.find((a) => a.dockId === dockId && (a.truck?.stage === 'toDock' || a.truck?.stage === 'docked'));
}

const waitingOnYard = (a: InboundAppointment) => a.status === 'yard' && (a.truck?.stage === 'waiting' || a.truck?.stage === 'parked');

/** Ile palet z dostawy jest już rozładowanych, sprawdzonych i rozlokowanych. */
function progress(a: InboundAppointment, world: SimWorldData) {
  const pallets = a.palletIds.map((id) => world.pallets[id]).filter((p): p is Pallet => !!p);
  const total = a.expected.reduce((s, l) => s + l.pallets, 0);
  return {
    total,
    unloaded: pallets.filter((p) => p.locationId !== a.dockId && p.carriedBy === null).length,
    checked: pallets.filter((p) => p.status === 'checked' || p.status === 'stored').length,
    stored: pallets.filter((p) => p.status === 'stored').length,
  };
}

export function InboundTab() {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const appointments = useSimStore((s) => s.appointments);
  const focusPoint = useSelectionStore((s) => s.focusPoint);
  const openId = useSelectionStore((s) => s.selectedAppointmentId);
  const selectAppointment = useSelectionStore((s) => s.selectAppointment);
  const setDispatchMode = useSimStore((s) => s.setDispatchMode);
  const setDockOpen = useSimStore((s) => s.setDockOpen);
  const assignDock = useSimStore((s) => s.assignDock);
  const callTruck = useSimStore((s) => s.callTruck);
  const vehicles = useSimStore((s) => s.vehicles);
  const startUnload = useSimStore((s) => s.startUnload);
  const holdUnload = useSimStore((s) => s.holdUnload);
  const resumeUnload = useSimStore((s) => s.resumeUnload);

  if (!world || !snapshot) return null;
  const palletTrucks = vehicles.filter((v) => v.type === 'palletTruck').sort((x, y) => (x.id < y.id ? -1 : 1));
  const ramp = (a: InboundAppointment) => rampInfo(a, world, vehicles);
  const closed = new Set(snapshot.closedDocks);
  const inboundDocks = world.layout.docks.filter((d) => d.kind === 'inbound').sort((x, y) => x.number - y.number);
  const freeDocks = inboundDocks
    .filter((d) => !closed.has(d.id) && !occupantOf(d.id, appointments) && (world.locations[d.id]?.palletIds.length ?? 0) === 0)
    .map((d) => d.id);
  const today = readClock(snapshot.time).day;
  const list = appointments
    .filter((a) => readClock(a.slotStart).day === today || a.status !== 'closed')
    .sort((a, b) => a.slotStart - b.slotStart || (a.id < b.id ? -1 : 1));
  const count = (s: AppointmentStatus) => list.filter((a) => a.status === s).length;
  const received = list.reduce((s, a) => s + progress(a, world).stored, 0);

  const show = (a: InboundAppointment) => {
    selectAppointment(openId === a.id ? null : a.id);
    if (a.truck && a.truck.stage !== 'gone') focusPoint(a.truck.x, a.truck.y);
  };
  const waiting = list.filter(waitingOnYard).length;
  const outside = list.filter((a) => a.truck?.stage === 'external').length;

  return (
    <section className="inbound-tab">
      <h3>Przyjęcia – dzień {today}</h3>
      <InboundWindowsEditor />
      <p className="summary-line">
        {list.length} awizacji · na placu {count('yard')} · na dokach {count('atDock') + count('unloading') + count('checked')} · odjechało{' '}
        {count('closed')} · palet w rezerwie {received}
        {outside > 0 && <> · na parkingu zewnętrznym {outside}</>}
      </p>

      {noPutaway(vehicles) && (
        <p className="warning">Żaden reach truck nie robi rozlokowania – sprawdzone palety zostaną w buforze (role w karcie „Flota”).</p>
      )}

      {!debug && snapshot.dispatchMode === 'manual' && (
        <p className="hint">TIR-y wpuszczasz, podstawiasz pod doki i dajesz im paleciaki w zakładce „Plac”.</p>
      )}
      {(debug || snapshot.dispatchMode === 'auto') && (
      <div className="dispatch">
        <span>Dyspozytor placu:</span>
        <div className="segmented">
          <button type="button" className={snapshot.dispatchMode === 'auto' ? 'is-active' : undefined} onClick={() => setDispatchMode('auto')}>
            automat
          </button>
          <button type="button" className={snapshot.dispatchMode === 'manual' ? 'is-active' : undefined} onClick={() => setDispatchMode('manual')}>
            ręcznie
          </button>
        </div>
      </div>
      )}
      {(debug || snapshot.dispatchMode === 'auto') && (
      <p className="hint">
        {snapshot.dispatchMode === 'auto'
          ? 'Dyspozytor sam podstawia TIR-y pod wolne doki: najpierw punktualne, bardzo spóźnione na końcu. Możesz w każdej chwili wskazać dok sam.'
          : `TIR-y czekają na parkingu, aż wskażesz im dok${waiting ? ` (czeka: ${waiting})` : ''}.`}
      </p>
      )}

      <div className="dock-grid">
        {inboundDocks.map((d) => {
          const occ = occupantOf(d.id, appointments);
          const isClosed = closed.has(d.id);
          const r = occ ? ramp(occ) : null;
          const state = occ && r && idleAtRamp(occ, r) ? (occ.unloadHeld ? 'is-held' : 'is-waiting') : occ ? 'is-busy' : isClosed ? 'is-closed' : 'is-free';
          return (
            <div key={d.id} className={`dock ${state}`}>
              <button
                type="button"
                className="dock-main"
                title={occ && r ? `${occ.id} – ${stageLabel(occ, r)}` : isClosed ? 'Dok zamknięty' : 'Dok wolny'}
                onClick={() => occ && show(occ)}
              >
                <strong>{d.number}</strong>
                <span>{occ ? occ.id.slice(3) : isClosed ? 'zamk.' : 'wolny'}</span>
              </button>
              <button type="button" className="dock-toggle" onClick={() => setDockOpen(d.id, isClosed)}>
                {isClosed ? 'otwórz' : 'zamknij'}
              </button>
            </div>
          );
        })}
      </div>

      <ul className="appointments">
        {list.map((a) => {
          const p = progress(a, world);
          const late = a.arrivedAt !== null && a.arrivedAt - a.slotStart > 30 * 60;
          return (
            <li key={a.id} id={`appt-${a.id}`} className={`is-${a.status}${openId === a.id ? ' is-selected' : ''}`}>
              <button type="button" onClick={() => show(a)}>
                <span className="row">
                  <strong>{a.id}</strong>
                  {a.truck && a.truck.stage !== 'gone' && a.arrivedAt !== null && <span className="plate" title="Tablica rejestracyjna TIR-a – taka jest na planie.">{truckPlate(snapshot?.seed ?? 0, a.id)}</span>}
                  <span className="muted">{a.carrier}</span>
                  <span className="status">{stageLabel(a, ramp(a))}</span>
                </span>
                <span className="row muted">
                  okno {hhmm(a.slotStart)}
                  {a.plannedDockId && !a.dockId && <span title="Dok z serii dostaw – podpowiedź, gdzie postawić TIR-a"> · dok {a.plannedDockId}{a.series ? ` (seria ${a.series})` : ''}</span>}
                  {a.arrivedAt !== null && (
                    <span className={late ? 'late' : undefined}>
                      {' '}
                      · przyjazd {hhmm(a.arrivedAt)}
                      {late ? ' (spóźniony)' : ''}
                    </span>
                  )}
                  {a.dockId && <> · dok {a.dockId}</>}
                </span>
                {a.status !== 'planned' && a.status !== 'yard' && (
                  <span className="row bars">
                    <Bar label="rozładowane" value={p.unloaded} total={p.total} />
                    <Bar label="sprawdzone" value={p.checked} total={p.total} />
                    <Bar label="w rezerwie" value={p.stored} total={p.total} />
                  </span>
                )}
                {(a.status === 'planned' || a.status === 'yard') && <span className="row muted">{p.total} palet</span>}
              </button>
              {a.truck?.stage === 'external' && (
                <div className="assign">
                  <button type="button" onClick={() => callTruck(a.id)}>
                    Wezwij na plac
                  </button>
                  <span className="muted">dojazd ok. 10–15 min</span>
                </div>
              )}
              {openId === a.id && waitingOnYard(a) && (
                <div className="assign">
                  <span>Podstaw pod dok:</span>
                  {freeDocks.length === 0 && <span className="muted">brak wolnych otwartych doków</span>}
                  {freeDocks.map((id) => (
                    <button key={id} type="button" onClick={() => assignDock(a.id, id)}>
                      {id.slice(3)}
                    </button>
                  ))}
                </div>
              )}
              {openId === a.id && (a.status === 'atDock' || a.status === 'unloading') && ramp(a).onTrailer > 0 && (
                <div className="assign">
                  <span>Rozładuj teraz:</span>
                  {palletTrucks.map((v) => {
                    const here = v.assignedAppointmentId === a.id;
                    const elsewhere = v.assignedAppointmentId && !here ? v.assignedAppointmentId : null;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        className={here ? 'is-current' : undefined}
                        disabled={here}
                        title={elsewhere ? `Zabierze go od ${elsewhere} (dowiezie paletę, którą wiezie)` : undefined}
                        onClick={() => startUnload(a.id, v.id)}
                      >
                        {v.id}
                        {here ? ' (tutaj)' : elsewhere ? ` (przy ${elsewhere})` : ' (wolny)'}
                      </button>
                    );
                  })}
                  {a.unloadHeld ? (
                    <button type="button" onClick={() => resumeUnload(a.id)}>
                      Wznów
                    </button>
                  ) : (
                    <button type="button" onClick={() => holdUnload(a.id)}>
                      Wstrzymaj
                    </button>
                  )}
                </div>
              )}
              {openId === a.id && <AppointmentDetails a={a} world={world} />}
            </li>
          );
        })}
      </ul>
      {list.length === 0 && <p className="hint">Na dziś nie ma awizacji.</p>}
    </section>
  );
}

/** Kolor paska: w toku (niebieski), załadunek (pomarańczowy), gotowe (zielony), niepełne (czerwony). */
export type BarTone = 'progress' | 'loading' | 'done' | 'short';

export function Bar({ label, value, total, tone = 'done' }: { label: string; value: number; total: number; tone?: BarTone }) {
  return (
    <span className="bar" title={`${label}: ${value} z ${total}`}>
      <span className="track">
        <span className={`fill is-${tone}`} style={{ width: `${total ? (100 * value) / total : 0}%` }} />
      </span>
      <span className="muted">
        {label} {value}/{total}
      </span>
    </span>
  );
}

function AppointmentDetails({ a, world }: { a: InboundAppointment; world: SimWorldData }) {
  return (
    <div className="details">
      <table>
        <tbody>
          {a.expected.map((l) => (
            <tr key={l.skuId}>
              <td>{world.skus[l.skuId]?.name ?? l.skuId}</td>
              <td className="num">{l.pallets} pal.</td>
            </tr>
          ))}
        </tbody>
      </table>
      {a.palletIds.length > 0 && (
        <ul className="pallets">
          {a.palletIds.map((id) => {
            const p = world.pallets[id];
            if (!p) return null;
            const where = p.carriedBy ? `wiezie ${p.carriedBy}` : (p.locationId ?? '–');
            return (
              <li key={id}>
                <span className="mono">…{id.slice(-6)}</span> {where} · {PALLET_STATUS[p.status] ?? p.status}
                {a.checkingPalletId === id && ' · w kontroli'}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
