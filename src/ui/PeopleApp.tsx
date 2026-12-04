// „Ludzie” w tablecie (4.12, dawniej zakładka paska): po lewej plan zmian (kto jest przydzielony), agencja na jedną zmianę, rynek pracy
// i lista ludzi po prawej. Każda decyzja od razu mówi, kiedy zadziała.

import { useState } from 'react';
import type { Candidate, Equipment, Permit, Shift, Worker } from '../sim/model/types';
import { agencyArrival, hireArrival, PERMIT_FOR } from '../sim/systems/staff';
import { dateAt, readClock, shiftAt } from '../sim/time';
import { tempoOn } from '../sim/worldgen/staff';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';
import { ForecastTable } from './PlanPanels';

const SHIFTS: Shift[] = ['morning', 'afternoon', 'night'];
const SHIFT_NAME: Record<Shift, string> = { morning: 'Rano 6–14', afternoon: 'Popołudnie 14–22', night: 'Noc 22–6' };
const SHIFT_GEN: Record<Shift, string> = { morning: 'poranną', afternoon: 'popołudniową', night: 'nocną' };
const PERMITS: Permit[] = ['RT', 'PT', 'KP', 'office'];
const PERMIT_LABEL: Record<Permit, string> = { RT: 'RT', PT: 'PT', KP: 'KP', office: 'biuro' };
const PERMIT_TITLE: Record<Permit, string> = {
  RT: 'RT – reach truck (wózek wysokiego składowania): rozlokowanie palet, uzupełnianie półek',
  PT: 'PT – paleciak elektryczny: rozładunek i załadunek TIR-ów',
  KP: 'KP – wózek kompletacyjny: zbieranie kartonów dla sklepów',
  office: 'Biuro wysyłek: dokumenty tras przed odjazdem TIR-a',
};
const FLEET_TYPE: Partial<Record<Permit, Equipment['type']>> = { RT: 'reachTruck', PT: 'palletTruck', KP: 'orderPicker' };

const NO_WORKERS: Worker[] = [];
const NO_CANDIDATES: Candidate[] = [];
const WEEKDAYS = ['nd.', 'pon.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.'];

const hhmm = (t: number) => {
  const c = readClock(t);
  return `${c.hours}:${String(c.minutes).padStart(2, '0')}`;
};

/** „dziś o 22:00”, „jutro o 6:00”, „śr. 03.03 o 14:00”. */
function when(t: number, now: number): string {
  const d = readClock(t).day - readClock(now).day;
  if (d === 0) return `dziś o ${hhmm(t)}`;
  if (d === 1) return `jutro o ${hhmm(t)}`;
  const iso = dateAt(t);
  const [, m, day] = iso.split('-');
  return `${WEEKDAYS[new Date(`${iso}T00:00:00Z`).getUTCDay()]} ${day}.${m} o ${hhmm(t)}`;
}

function PermitBadge({ p }: { p: Permit }) {
  return (
    <span className={`permit is-${p}`} title={PERMIT_TITLE[p]}>
      {PERMIT_LABEL[p]}
    </span>
  );
}

export function PeopleApp() {
  const workers = useSimStore((s) => s.snapshot?.workers ?? NO_WORKERS);
  const candidates = useSimStore((s) => s.snapshot?.candidates ?? NO_CANDIDATES);
  const now = useSimStore((s) => s.snapshot?.time ?? 0);
  const desks = useSimStore((s) => s.snapshot?.officeDesks ?? 0);
  const queue = useSimStore((s) => s.snapshot?.paperworkQueue.length ?? 0);

  if (workers.length === 0)
    return (
      <section className="inbound-tab people-tab people-app">
        <p className="hint">W tej grze wózki jeżdżą bez ludzi.</p>
      </section>
    );

  const current = shiftAt(now);
  return (
    <section className="inbound-tab people-tab people-app">
      <div className="people-side">
        <p className="legend">
          Uprawnienia: {PERMITS.map((p) => <PermitBadge key={p} p={p} />)}
          <span className="muted"> · najedź, żeby zobaczyć, co to za praca</span>
        </p>
        {desks === 0 && queue > 0 && <p className="warning">Nikogo nie ma w biurze – trasy czekają na dokumenty.</p>}

        <ShiftPlan workers={workers} current={current} />
        <ForecastTable />
        <AgencyOrder now={now} />
        <Market candidates={candidates} now={now} />
      </div>

      <div className="people-list">
        <h4>Pracownicy ({workers.length})</h4>
        <div className="person person-cols">
          <span>pracownik</span>
          <span className="p-permits">
            {PERMITS.map((p) => (
              <span key={p} title={PERMIT_TITLE[p]}>
                {PERMIT_LABEL[p]}
              </span>
            ))}
          </span>
          <span>teraz</span>
          <span>stanowisko</span>
          <span>zmiana</span>
          <span />
        </div>
        {[current, ...SHIFTS.filter((s) => s !== current)].map((s) => (
          <ShiftGroup key={s} shift={s} current={s === current} workers={workers.filter((w) => w.shift === s)} now={now} />
        ))}
      </div>
    </section>
  );
}

/** Plan zmian: ilu ludzi jest przydzielonych do każdej zmiany (według głównego uprawnienia) na tle liczby wózków. */
function ShiftPlan({ workers, current }: { workers: Worker[]; current: Shift }) {
  const vehicles = useSimStore((s) => s.vehicles);
  return (
    <table className="shift-plan">
      <thead>
        <tr>
          <th>Zmiana</th>
          {PERMITS.map((p) => (
            <th key={p} title={PERMIT_TITLE[p]}>
              <PermitBadge p={p} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {SHIFTS.map((s) => (
          <tr key={s} className={s === current ? 'is-current' : undefined}>
            <td>
              {SHIFT_NAME[s]}
              {s === current && <span className="now-tag">teraz</span>}
            </td>
            {PERMITS.map((p) => {
              const people = workers.filter((w) => w.shift === s && w.permits[0] === p);
              const agency = people.filter((w) => w.employment === 'agency').length;
              const type = FLEET_TYPE[p];
              const total = type ? vehicles.filter((v) => v.type === type).length : null;
              return (
                <td
                  key={p}
                  title={`Ludzie przydzieleni do tej zmiany, dla których to główne uprawnienie${total !== null ? ` / liczba wózków (${total})` : ''}${agency ? `; w tym z agencji: ${agency}` : ''}.`}
                >
                  {people.length}
                  {total !== null && <span className="muted">/{total}</span>}
                  {agency > 0 && <span className="agency-count"> +{agency} ag.</span>}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AgencyOrder({ now }: { now: number }) {
  const orderAgency = useSimStore((s) => s.orderAgency);
  const [permit, setPermit] = useState<Permit>('KP');
  const [shift, setShift] = useState<Shift>('afternoon');
  const [count, setCount] = useState(2);
  const arrives = agencyArrival(now, shift);
  return (
    <div className="people-box">
      <h4>Agencja pracy tymczasowej</h4>
      <div className="form-row">
        <input type="number" min={1} max={10} value={count} onChange={(e) => setCount(Number(e.target.value))} />
        <select value={permit} onChange={(e) => setPermit(e.target.value as Permit)}>
          <option value="KP">KP – kompletacja</option>
          <option value="PT">PT – paleciak</option>
        </select>
        <span>na zmianę</span>
        <select value={shift} onChange={(e) => setShift(e.target.value as Shift)}>
          {SHIFTS.map((s) => (
            <option key={s} value={s}>
              {SHIFT_NAME[s]}
            </option>
          ))}
        </select>
        <button type="button" className="release" onClick={() => orderAgency(permit, shift, count)}>
          Zamów
        </button>
      </div>
      <p className="effect">
        Przyjdą <strong>{when(arrives, now)}</strong> i pracują tylko tę jedną zmianę, potem odchodzą.
      </p>
      <p className="hint">Agencja potrzebuje co najmniej 2 h. Ludzie z agencji nie znają magazynu: pracują w tempie 70%.</p>
    </div>
  );
}

function Market({ candidates, now }: { candidates: Candidate[]; now: number }) {
  const hireCandidate = useSimStore((s) => s.hireCandidate);
  const [shift, setShift] = useState<Shift>('morning');
  return (
    <div className="people-box">
      <h4>Rynek pracy – kandydaci na dziś</h4>
      <div className="form-row">
        <span>Zatrudniam na zmianę</span>
        <select value={shift} onChange={(e) => setShift(e.target.value as Shift)}>
          {SHIFTS.map((s) => (
            <option key={s} value={s}>
              {SHIFT_NAME[s]}
            </option>
          ))}
        </select>
      </div>
      <p className="effect">
        Zatrudniony przyjdzie <strong>{when(hireArrival(now, shift), now)}</strong> (od jutra) i zostaje na stałe.
      </p>
      {candidates.length === 0 ? (
        <p className="hint">Dziś nikt więcej nie szuka pracy – nowi kandydaci jutro.</p>
      ) : (
        <ul className="people">
          {candidates.map((c) => {
            const fresh = c.daysWorked === 0;
            return (
              <li key={c.id} className="person">
                <div className="row">
                  <strong>{c.name}</strong>
                  {c.permits.map((p) => (
                    <PermitBadge key={p} p={p} />
                  ))}
                  <span className="muted">{fresh ? 'bez doświadczenia – zaczyna od 70%' : `doświadczony (${c.daysWorked} dni)`}</span>
                  <span className="tempo" title="Tempo, do którego dojdzie po nauce (ok. 10 dni)">
                    pułap {Math.round(c.productivityCap * 100)}%
                  </span>
                  <button type="button" onClick={() => hireCandidate(c.id, shift)}>
                    Zatrudnij
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * Zmiana: lista ludzi liczy się tylko rozwinięta (4.12). Wózków nie podajemy w propsach – React w trybie
 * dev porównuje zmienione propsy w głąb, a każdy wiersz dostawał całą flotę przy każdej migawce.
 */
function ShiftGroup({ shift, current, workers, now }: { shift: Shift; current: boolean; workers: Worker[]; now: number }) {
  const [open, setOpen] = useState(current);
  // Jak dotąd: o zmianie zmiany rozwija się bieżąca, a poprzednia zwija.
  const [wasCurrent, setWasCurrent] = useState(current);
  if (wasCurrent !== current) {
    setWasCurrent(current);
    setOpen(current);
  }
  const order = (w: Worker) => PERMITS.indexOf(w.permits[0]);
  const sorted = [...workers].sort((a, b) => order(a) - order(b) || (a.id < b.id ? -1 : 1));
  return (
    <details className="shift-group" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <strong>{SHIFT_NAME[shift]}</strong>
        {current && <span className="now-tag">teraz</span>}
        <span className="muted"> · {workers.length} osób</span>
      </summary>
      {open && (
        <ul className="people">
          {sorted.map((w) => (
            <PersonRow key={w.id} w={w} now={now} />
          ))}
        </ul>
      )}
    </details>
  );
}

/** Co pracownik robi teraz i co się z nim stanie – krótko. */
function stateText(w: Worker, now: number): string {
  if (w.state === 'off') {
    if (w.arrivesAt !== undefined && w.arrivesAt > now) return `przyjdzie na ${SHIFT_GEN[w.shift]} ${when(w.arrivesAt, now)}`;
    return 'poza zmianą';
  }
  const where = w.atDesk ? 'w biurze' : w.equipmentId ? `na ${w.equipmentId}` : 'bez stanowiska';
  if (w.pendingStation !== undefined) {
    const to = w.pendingStation === null ? 'zejdzie z wózka' : w.pendingStation === 'office' ? 'przejdzie do biura' : `przesiądzie się na ${w.pendingStation}`;
    return `${where} – ${to} po zadaniu`;
  }
  if (w.state === 'break') return w.breakUntil ? `przerwa do ${hhmm(w.breakUntil)} (${where})` : `kończy zadanie i idzie na przerwę (${where})`;
  if (w.leaving) return `kończy zmianę (${where})`;
  return where;
}

function PersonRow({ w, now }: { w: Worker; now: number }) {
  const vehicles = useSimStore((s) => s.vehicles);
  const assignOperator = useSimStore((s) => s.assignOperator);
  const moveWorkerShift = useSimStore((s) => s.moveWorkerShift);
  const dismissWorker = useSimStore((s) => s.dismissWorker);
  const follow = useSelectionStore((s) => s.followVehicle);
  const closeTablet = useTabletStore((s) => s.setOpen);
  // Wózek jest na mapie pod tabletem – pokazanie go zamyka tablet.
  const followVehicle = (id: string) => {
    closeTablet(false);
    follow(id);
  };
  const present = w.state !== 'off';
  const agency = w.employment === 'agency';
  const station = w.pendingStation !== undefined ? (w.pendingStation ?? '') : w.atDesk ? 'office' : (w.equipmentId ?? '');
  // Wózki, na które ma uprawnienia: wolne, jego obecny i zajęte (przesiadka po zadaniu tamtego).
  const options = vehicles.filter((v) => w.permits.includes(PERMIT_FOR[v.type])).sort((a, b) => (a.id < b.id ? -1 : 1));
  // Dopiski do stanu – w wierszu ucinane, w całości w podpowiedzi.
  const extra = [
    w.manual && present && w.pendingStation === undefined ? 'ustawione ręcznie' : '',
    w.nextShift && w.nextShiftAt !== undefined ? `potem na ${SHIFT_GEN[w.nextShift]}: ${when(w.nextShiftAt, now)}` : '',
    w.released ? 'zwolniony – odchodzi po tej zmianie' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const stateTitle = `${stateText(w, now)}${extra ? ` · ${extra}` : ''}`;
  return (
    // Jedna linia, stałe kolumny (4.12, gracz: wiersze łamały się różnie zależnie od uprawnień):
    // imię · RT PT KP biuro (zawsze w tych samych miejscach) · co robi · stanowisko · zmiana · Zwolnij.
    <li className={`person is-${w.state}${w.leaving ? ' is-leaving' : ''}`}>
      <span className="p-name one-line" title={`${w.name}${agency ? ' – z agencji pracy tymczasowej, tylko na jedną zmianę' : ''}`}>
        <strong>{w.name}</strong>
        {agency && <span className="tag-agency"> ag.</span>}
      </span>
      <span className="p-permits">
        {PERMITS.map((p) => {
          if (!w.permits.includes(p)) return <span key={p} className="permit-tempo is-none" />;
          const tempo = Math.round(tempoOn(w, p) * 100);
          const days = w.skillDays?.[p] ?? w.daysWorked;
          return (
            <span key={p} className="permit-tempo">
              <PermitBadge p={p} />
              {p !== 'office' && (
                <span
                  className={`tempo${tempo < 85 ? ' is-slow' : ''}`}
                  title={`${PERMIT_LABEL[p]}: tempo czynności ręcznych (skan, kartony, owijanie) ${tempo}% normy. Wprawa: ${days} ${days === 1 ? 'dzień' : 'dni'} na tym stanowisku; dojdzie do ${Math.round(w.productivityCap * 100)}%. Dzień wprawy daje zmiana z co najmniej 2 h na tym stanowisku.`}
                >
                  {tempo}%
                </span>
              )}
            </span>
          );
        })}
      </span>
      <span className="state one-line" title={stateTitle}>
        {w.equipmentId && present ? (
          <button type="button" className="link" onClick={() => followVehicle(w.equipmentId!)}>
            {stateText(w, now)}
          </button>
        ) : (
          stateText(w, now)
        )}
        {extra && <span className={w.nextShift ? 'effect' : 'muted'}> · {extra}</span>}
      </span>
      <span className="p-station">
        {present && !w.leaving && (
          <select
            value={station}
            onChange={(e) => assignOperator(w.id, e.target.value === '' ? null : e.target.value)}
            title="Stanowisko: wózek, na który ma uprawnienia. Zajęty wózek albo wózek w trakcie zadania – przesiadka po zadaniu."
          >
              <option value="">brak</option>
              {w.permits.includes('office') && <option value="office">biuro</option>}
              {options.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.id}
                  {v.operatorId && v.operatorId !== w.id ? ' (zajęty)' : ''}
                </option>
              ))}
          </select>
        )}
      </span>
      <span className="p-shift">
        {agency ? (
          <span className="muted" title="Z agencji – pracuje tylko tę jedną zmianę">
            tylko ta
          </span>
        ) : (
          <select
            value={w.nextShift ?? w.shift}
            onChange={(e) => moveWorkerShift(w.id, e.target.value as Shift)}
            title="Przeniesienie na inną zmianę: po bieżącej zmianie i co najmniej 11 h odpoczynku."
          >
            {SHIFTS.map((s) => (
              <option key={s} value={s}>
                {SHIFT_NAME[s]}
              </option>
            ))}
          </select>
        )}
      </span>
      <span className="p-action">
        {agency && !present && (
          <button type="button" onClick={() => dismissWorker(w.id)} title="Anuluj zamówienie z agencji">
            Anuluj
          </button>
        )}
        {!agency && !w.released && (
          <button
            type="button"
            className="danger"
            onClick={() => window.confirm(`Zwolnić ${w.name}? ${present ? 'Odejdzie po tej zmianie.' : 'Odejdzie od razu.'}`) && dismissWorker(w.id)}
            title="Zwolnij: w pracy – po tej zmianie, poza pracą – od razu"
          >
            Zwolnij
          </button>
        )}
      </span>
    </li>
  );
}
