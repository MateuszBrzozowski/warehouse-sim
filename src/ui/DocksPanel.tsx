// Doki w zakładce „Plac” (etap 10a): co się dzieje przy każdym zajętym doku, co czeka na gracza
// (miga) i polecenia: „Rozładuj”, „Kontroluj”, „Załaduj” wskazanym paleciakiem oraz dokumenty
// PZ/WZ do wspólnego biura – od razu, jako następne albo na koniec kolejki.

import type { Dock, Equipment, Id, InboundAppointment, Route, Task, Worker } from '../sim/model/types';

const NO_WORKERS: Worker[] = [];
import { hasPalletsToPutAway } from '../sim/systems/putawayManual';
import { coversWork } from '../sim/systems/replenishManual';
import type { ReplenishItem } from '../sim/wms/replenishQueue';
import type { PaperworkPlace } from '../sim/systems/paperwork';
import { deskFinishTimes } from '../sim/systems/paperwork';
import { truckPlate } from '../sim/plates';
import { formatClock } from '../sim/time';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useEffect, useState } from 'react';
import { useTabletStore } from '../store/tabletStore';
import { bufferIdsByDock, bufferState, DockBuffer } from './DockBuffer';
import { dockTurnOf } from './dockUtils';
import { TruckTimes } from './TruckTimes';
import { releaseDeadline } from './truckDeadlines';
import { rtAislesText, rtSavedText, rtWorkText } from './rtJob';

const hhmm = (t: number) => formatClock(t).slice(0, 5);

/** Czym zajmuje się paleciak – podpowiedź na przycisku. */
function jobOf(e: Equipment): string {
  if (e.checkingAppointmentId && e.checkingAppointmentId === e.assignedAppointmentId) return `rozładunek z kontrolą ${e.assignedAppointmentId}`;
  if (e.checkingAppointmentId) return `kontrola ${e.checkingAppointmentId}`;
  if (e.assignedAppointmentId) return `rozładunek ${e.assignedAppointmentId}`;
  if (e.assignedRouteId) return `załadunek ${e.assignedRouteId}`;
  return 'wolny';
}

/**
 * Paleciaki przy TIR-ze: klik – „rób to”. Z `onStop` (rozładunek, załadunek – 2.12): przydzielony tu
 * jest zawsze podświetlony z ✕ (także na przerwie), a ponowny klik go odwołuje – dowiezie paletę,
 * którą wiezie. Drugiego paleciaka do tego samego TIR-a gra nie da (najpierw odwołaj tamtego).
 */
/** Gdzie stoi TIR, przy którym pracuje paleciak: dok dostawy albo trasy (do dopisku na przycisku). */
type DockOf = (kind: 'in' | 'out', id: Id) => string;

/** Na kafelku: krótko co i przy którym doku (pełny opis w podpowiedzi) – „rozł. PZ-01”. */
function jobTile(e: Equipment, dockOf: DockOf): string {
  const at = (kind: 'in' | 'out', id: Id) => dockOf(kind, id).replace(', dok ', '') || id;
  if (e.checkingAppointmentId && e.checkingAppointmentId === e.assignedAppointmentId) return `rozł.+kontr. ${at('in', e.assignedAppointmentId)}`;
  if (e.checkingAppointmentId) return `kontr. ${at('in', e.checkingAppointmentId)}`;
  if (e.assignedAppointmentId) return `rozł. ${at('in', e.assignedAppointmentId)}`;
  if (e.assignedRouteId) return `zał. ${at('out', e.assignedRouteId)}`;
  return '';
}

function PalletTruckButtons({ label, pts, workers, dockOf, active, onPick, onStop, own, off = false }: {
  label: string;
  /** Nie ma tu nic do zrobienia (np. naczepa pusta): rząd zostaje na miejscu, przyciski wyszarzone (4.12 – nic nie skacze). */
  off?: boolean;
  /** „Kontroluj:” (2.12): paleciak, który rozładowuje ten TIR – klik przełącza tryb kontroli; zwraca dopisek. */
  own?: (e: Equipment) => string | null;
  dockOf: DockOf;
  pts: Equipment[];
  workers: Worker[];
  active: (e: Equipment) => boolean;
  onPick: (id: Id) => void;
  onStop?: (id: Id) => void;
}) {
  return (
    <div className={`assign tiles${off ? ' is-off' : ''}`}>
      <span className="tiles-label">{label}</span>
      {pts.map((e) => {
        const here = active(e);
        const job = jobOf(e);
        const op = workers.find((w) => w.id === e.operatorId);
        const onBreak = op?.state === 'break';
        // Koniec zmiany (4.12, gracz): dokańcza bieżącą paletę i zjeżdża na postój.
        const leaving = !!op?.leaving;
        const note = onBreak ? ', przerwa' : leaving ? ', schodzi' : '';
        const stoppable = here && !!onStop;
        const mine = own?.(e) ?? null;
        if (mine !== null)
          return (
            <button
              key={e.id}
              type="button"
              className={here ? 'is-active' : 'is-free'}
              disabled={off}
              title={`${e.id} rozładowuje ten TIR. Klik: kontrola po rozładunku → kontrola na bieżąco (każda paleta zaraz po odstawieniu) → bez kontroli.`}
              onClick={() => onPick(e.id)}
            >
              <span className="tile-id">{e.id}</span>
              <span className="tile-job">{mine}</span>
            </button>
          );
        // Zajęty gdzie indziej (2.12): pomarańczowy z krótkim „co robi” – widać od razu, że go stamtąd zabierzesz.
        const busy = !here && !!e.operatorId && job !== 'wolny';
        return (
          <button
            key={e.id}
            type="button"
            className={here ? 'is-active' : busy ? 'is-replenishing' : job === 'wolny' ? 'is-free' : undefined}
            disabled={stoppable ? false : off || here || !e.operatorId}
            title={
              stoppable
                ? `${job}${onBreak ? ' – operator na przerwie, potem wraca do tego TIR-a' : leaving ? ' – operator kończy zmianę: dokańcza paletę i zjeżdża na postój' : ''} – kliknij, żeby odwołać (dowiezie paletę, którą wiezie)`
                : !e.operatorId
                  ? 'Nikt na nim nie siedzi'
                  : leaving
                    ? `${op?.name ?? 'Operator'} kończy zmianę – zjeżdża na postój`
                  : here
                    ? 'Już to robi'
                    : job === 'wolny'
                      ? 'Wolny'
                      : `Teraz: ${job} – zabierzesz go stamtąd`
            }
            onClick={() => (stoppable ? onStop!(e.id) : onPick(e.id))}
          >
            <span className="tile-id">
              {e.id}
              {stoppable && ' ✕'}
            </span>
            <span className="tile-job">
              {here ? `tutaj${note}` : busy ? `${jobTile(e, dockOf)}${note}` : !e.operatorId ? 'bez człowieka' : leaving ? 'schodzi' : job === 'wolny' ? 'wolny' : '\u00a0'}
            </span>
          </button>
        );
      })}
    </div>
  );
}

const TASK_NAMES: Record<string, string> = { putaway: 'rozlokowanie', replenish: 'uzupełnianie', fullPallet: 'pełna paleta na pole', move: 'przeniesienie' };

/** Na co czeka reach truck przydzielony do rozlokowania, gdy stoi bez palety – przyczyna postoju z przydziału zadań. */
function putawayWait(e: Equipment): string | null {
  if (!e.putawayAppointmentId || e.taskId) return null;
  return e.idleReason && e.idleReason !== 'brak pracy' ? e.idleReason : null;
}

/** Czym zajmuje się reach truck – podpowiedź na przycisku. */
function rtJobOf(e: Equipment, tasks: Task[]): string {
  if (e.putawayAppointmentId) {
    const wait = putawayWait(e);
    const back = rtSavedText(e);
    return `rozlokowanie ${e.putawayAppointmentId}${wait ? ` (${wait})` : ''}${back ? `, potem wraca do: ${back}` : ''}`;
  }
  const t = e.taskId ? tasks.find((x) => x.id === e.taskId) : undefined;
  if (e.replenishing) return `uzupełnianie (${rtWorkText(e.replenishWork, e.replenishAisles)})`;
  if (t) return `dokańcza: ${TASK_NAMES[t.type] ?? t.type}`;
  return 'wolny';
}

/**
 * Reach trucki przy dostawie (etap 10b): klik w wolny albo zajęty – „rozlokuj tę dostawę”
 * (zajęty kończy bieżącą paletę), klik w przydzielony tu – „odwołaj”.
 */
function ReachTruckButtons({ rts, tasks, workers, queue, appointmentId, onPick, onStop, off = false }: { rts: Equipment[]; tasks: Task[]; workers: Worker[]; queue: ReplenishItem[]; appointmentId: Id; onPick: (id: Id) => void; onStop: (id: Id) => void; off?: boolean }) {
  // Uzupełnia, ale teraz nic nie wiezie i w jego alejach nic nie czeka (5.12, gracz): można go wziąć
  // do rozlokowania bez zabierania pracy – po dostawie wraca do uzupełniania.
  const replIdle = (e: Equipment) => !!e.replenishing && !e.taskId && !queue.some((i) => i.status === 'open' && !i.held && coversWork(e, i.type, i.aisle));
  return (
    <>
      <div className={`assign tiles${off ? ' is-off' : ''}`}>
        <span className="tiles-label">Rozlokuj:</span>
        {rts.map((e) => {
          const here = e.putawayAppointmentId === appointmentId;
          const job = rtJobOf(e, tasks);
          const leaving = !!workers.find((w) => w.id === e.operatorId)?.leaving;
          // Kolor mówi, skąd zabierasz wózek: wolny, z uzupełniania (z alejami), z innej dostawy.
          const idleRepl = replIdle(e);
          const state = here ? 'is-active' : !e.operatorId ? undefined : idleRepl ? 'is-repl-idle' : e.replenishing ? 'is-replenishing' : e.putawayAppointmentId ? 'is-other' : job === 'wolny' ? 'is-free' : 'is-other';
          return (
            <button
              key={e.id}
              type="button"
              className={state}
              disabled={!e.operatorId || (off && !here)}
              title={!e.operatorId ? 'Nikt na nim nie siedzi' : leaving ? `Operator kończy zmianę – ${job === 'wolny' ? 'zjeżdża na postój' : `dokańcza: ${job}, potem zjeżdża na postój`}` : here ? `${job} – kliknij, żeby odwołać go z rozlokowania (dokończy bieżącą paletę)` : idleRepl ? `${job} – teraz bez pracy w jego alejach; po rozlokowaniu wróci do uzupełniania` : job === 'wolny' ? 'Wolny' : `Teraz: ${job} – dokończy bieżącą paletę i przejdzie tutaj`}
              onClick={() => (here ? onStop(e.id) : onPick(e.id))}
            >
              <span className="tile-id">
                {e.id}
                {here && ' ✕'}
              </span>
              <span className="tile-job">
                {!e.operatorId
                  ? 'bez człowieka'
                  : leaving
                    ? here
                      ? 'ta dostawa, schodzi'
                      : 'schodzi'
                  : here
                    ? 'ta dostawa'
                    : e.replenishing
                      ? `${rtAislesText(e.replenishAisles)} · ${idleRepl ? 'bez pracy' : 'wiezie'}`
                      : e.putawayAppointmentId
                        ? `dostawa ${e.putawayAppointmentId}`
                        : job === 'wolny'
                          ? 'wolny'
                          : 'inne zadanie'}
              </span>
            </button>
          );
        })}
      </div>
      <div className="rt-legend">
        <span className="is-free">wolny</span>
        <span className="is-active">ta dostawa</span>
        <span className="is-replenishing">uzupełnia – wiezie</span>
        <span className="is-repl-idle">uzupełnia – bez pracy (weź śmiało)</span>
        <span className="is-other">inna dostawa / inne zadanie</span>
      </div>
    </>
  );
}

const PLACES: [PaperworkPlace, string][] = [
  ['urgent', 'od razu'],
  ['next', 'następne'],
  ['end', 'na koniec'],
];

/** Dokumenty: trzy miejsca w kolejce, przy każdym – kiedy będą gotowe; czerwone, gdy po terminie (cut-off albo przestój). */
function PaperButtons({ label, onPick, finishAt, deadline, deadlineLabel }: {
  label: string;
  onPick: (p: PaperworkPlace) => void;
  finishAt: (p: PaperworkPlace) => number | null;
  deadline: number | null;
  deadlineLabel: string;
}) {
  return (
    <div className="assign">
      <span>{label}</span>
      {PLACES.map(([place, name]) => {
        const t = finishAt(place);
        const late = t !== null && deadline !== null && t > deadline;
        return (
          <button
            key={place}
            type="button"
            className={late ? 'is-late' : undefined}
            title={t === null ? 'Nikogo nie ma w biurze' : late ? `Gotowe po terminie (${deadlineLabel} ${hhmm(deadline!)})` : `Gotowe przed terminem (${deadlineLabel} ${deadline !== null ? hhmm(deadline) : '–'})`}
            onClick={() => onPick(place)}
          >
            {name} · {t === null ? '?' : hhmm(t)}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Bez parametrów – wszystkie doki (zakładka „Plac”). `dockId` – tylko ten dok. `board` – tablica w tablecie (4.12): wszystkie
 * doki w dwóch kolumnach (PZ, WZ), każdy dok ma stałe miejsce z nagłówkiem (zamknij/otwórz, bufor).
 */
export function DocksPanel({ dockId, board = false }: { dockId?: Id; board?: boolean } = {}) {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const appointments = useSimStore((s) => s.appointments);
  const routes = useSimStore((s) => s.routes);
  const vehicles = useSimStore((s) => s.vehicles);
  const tasks = useSimStore((s) => s.tasks);
  const startUnload = useSimStore((s) => s.startUnload);
  const startCheck = useSimStore((s) => s.startCheck);
  const startPutaway = useSimStore((s) => s.startPutaway);
  const stopPutaway = useSimStore((s) => s.stopPutaway);
  const startLoad = useSimStore((s) => s.startLoad);
  const departNow = useSimStore((s) => s.departNow);
  const stopLoad = useSimStore((s) => s.stopLoad);
  const stopUnload = useSimStore((s) => s.stopUnload);
  const workers = useSimStore((s) => s.snapshot?.workers ?? NO_WORKERS);
  const startPaperwork = useSimStore((s) => s.startPaperwork);
  const focusPoint = useSelectionStore((s) => s.focusPoint);
  const selected = useSelectionStore((s) => s.selectedTruckId);
  const setDockOpen = useSimStore((s) => s.setDockOpen);
  const focusDock = useTabletStore((s) => s.focusDock);
  // Rozwinięte bufory doków PZ w tablicy (przycisk „Pokaż bufor”).
  const [buffersOpen, setBuffersOpen] = useState<Set<Id>>(() => new Set());
  // Klik w dok na mapie: przewiń tablicę do doku i mrugnij nim raz.
  useEffect(() => {
    if (!board || !focusDock) return;
    const el = document.getElementById(`dock-slot-${focusDock.dockId}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.classList.remove('is-flash');
    void el.offsetWidth; // restart animacji przy ponownym kliknięciu tego samego doku
    el.classList.add('is-flash');
    // Prośba zużyta – ponowne otwarcie tabletu przyciskiem albo T już nie mruga (4.12).
    useTabletStore.setState({ focusDock: null });
  }, [board, focusDock]);
  if (!world || !snapshot) return null;

  const now = snapshot.time;
  const plate = (id: Id) => truckPlate(snapshot.seed, id);
  const dockOf: DockOf = (kind, id) => {
    const d = kind === 'in' ? appointments.find((x) => x.id === id)?.dockId : routes.find((x) => x.id === id)?.dockId;
    return d ? `, dok ${d}` : '';
  };
  // Przydzielony paleciak na przerwie też ma być widać przy TIR-ze (2.12).
  const breakNote = (e: Equipment) => {
    const op = workers.find((w) => w.id === e.operatorId);
    return op?.state === 'break' ? ' (przerwa)' : op?.leaving ? ' (schodzi ze zmiany)' : '';
  };
  const pts = vehicles.filter((v) => v.type === 'palletTruck').sort((a, b) => (a.id < b.id ? -1 : 1));
  const rts = vehicles.filter((v) => v.type === 'reachTruck').sort((a, b) => (a.id < b.id ? -1 : 1));
  const manualPutaway = !!snapshot.manual.putaway;
  const queue = snapshot.paperworkQueue;
  const desks = snapshot.officeDesks;
  const remainingOf = (id: Id) =>
    routes.find((r) => r.id === id)?.paperwork?.remaining ?? appointments.find((a) => a.id === id)?.paperwork?.remaining ?? 0;
  const remaining = queue.map(remainingOf);
  /** Kiedy biuro skończyłoby nowe dokumenty (seconds) postawione na danym miejscu kolejki. */
  const finishAt = (seconds: number) => (place: PaperworkPlace) => {
    const busy = Math.max(1, desks);
    const pos = place === 'urgent' ? 0 : place === 'next' ? Math.min(busy, remaining.length) : remaining.length;
    const order = [...remaining];
    order.splice(pos, 0, seconds);
    const t = deskFinishTimes(order, desks)[pos];
    return t === null ? null : now + t;
  };
  const officePlace = (id: Id) => {
    const at = queue.indexOf(id);
    if (at < 0) return null;
    const t = deskFinishTimes(remaining, desks)[at];
    return `${at < desks ? 'biuro robi teraz' : `w kolejce ${at - desks + 1}.`}${t !== null ? `, gotowe ok. ${hhmm(now + t)}` : ''}`;
  };

  const docked = (stage: string | undefined) => stage === 'toDock' || stage === 'docked';
  // Dostawa zostaje na liście także po odjeździe TIR-a, dopóki ma palety w buforze (etap 10b).
  const inbound = appointments
    .filter((a) => docked(a.truck?.stage) || (manualPutaway && a.status !== 'atDock' && hasPalletsToPutAway(world, a)))
    .filter((a) => !dockId || a.dockId === dockId)
    .sort((x, y) => (x.dockId ?? '').localeCompare(y.dockId ?? ''));
  const outbound = routes.filter((r) => r.status !== 'departed' && docked(r.truck?.stage) && (!dockId || r.dockId === dockId)).sort((x, y) => (x.dockId ?? '').localeCompare(y.dockId ?? ''));

  const inboundCard = (a: InboundAppointment) => {
    const onTrailer = a.dockId ? (world.locations[a.dockId]?.palletIds.length ?? 0) : 0;
    const pallets = a.palletIds.map((id) => world.pallets[id]).filter(Boolean);
    const unchecked = pallets.filter((p) => p.status === 'inbound').length;
    const toCheck = pallets.filter((p) => p.status === 'inbound' && p.locationId !== a.dockId && p.carriedBy === null).length;
    const unloaders = pts.filter((e) => e.assignedAppointmentId === a.id);
    const checkers = pts.filter((e) => e.checkingAppointmentId === a.id);
    const putters = rts.filter((e) => e.putawayAppointmentId === a.id);
    const arriving = a.truck?.stage === 'toDock';
    const gone = !docked(a.truck?.stage);
    // Rozlokowanie: palety w buforze, sprawdzone, bez miejsca (sprawdzona bez zadania = WMS nie znalazł miejsca).
    const inBuffer = pallets.filter((p) => p.locationId && world.locations[p.locationId]?.type === 'buffer');
    const checkedInBuffer = inBuffer.filter((p) => p.status === 'checked');
    const noPlace = checkedInBuffer.filter((p) => !tasks.some((t) => t.palletId === p.id)).length;
    const total = a.palletIds.length || a.expected.reduce((n, e) => n + e.pallets, 0);
    const carried = pallets.filter((p) => p.carriedBy).length;
    const placed = a.palletIds.length > 0 ? a.palletIds.length - onTrailer - inBuffer.length - carried : 0;
    const putawayOpen = manualPutaway && (onTrailer > 0 || inBuffer.length > 0 || a.status === 'atDock');
    const waitDocs = a.status === 'checked' && a.departAt === null && !a.paperwork;
    const needs: string[] = [];
    if (!arriving && onTrailer > 0 && unloaders.length === 0) needs.push('do rozładunku');
    if (!arriving && toCheck > 0 && checkers.length === 0) needs.push('czeka na kontrolę');
    if (manualPutaway && checkedInBuffer.length > noPlace && putters.length === 0) needs.push('do rozlokowania');
    if (waitDocs) needs.push('czeka na dokumenty PZ');
    const doing = [
      unloaders.length > 0 && `rozładunek: ${unloaders.map((e) => `${e.id}${breakNote(e)}`).join(', ')}`,
      checkers.length > 0 && `kontrola: ${checkers.map((e) => e.id).join(', ')}`,
      putters.length > 0 && `rozlokowanie: ${putters.map((e) => `${e.id}${putawayWait(e) ? ` (${putawayWait(e)})` : ''}`).join(', ')}`,
      a.paperwork && `dokumenty PZ – ${officePlace(a.id) ?? 'w biurze'}`,
      a.status === 'checked' && a.departAt !== null && 'dokumenty gotowe – odjeżdża',
    ].filter(Boolean);
    return (
      <li key={a.id} id={`yard-${a.id}`} className={[needs.length > 0 && 'needs-action', selected === a.id && 'is-selected'].filter(Boolean).join(' ') || undefined}>
        <button type="button" onClick={() => a.truck && focusPoint(a.truck.x, a.truck.y)}>
          <span className="row">
            <strong>{a.dockId}</strong>
            <span className="plate">{plate(a.id)}</span>
            <span className="muted">Dostawa {a.id}</span>
            <span className="status">{arriving ? 'podjeżdża' : needs.join(' · ') || (gone ? 'TIR odjechał' : '')}</span>
          </span>
          <span className="row muted one-line">
            na naczepie {onTrailer} · do kontroli {unchecked} z {total}
            {manualPutaway && (
              <>
                {' '}· w buforze {inBuffer.length} (sprawdzone {checkedInBuffer.length}) · rozlokowane {placed} z {total}
              </>
            )}
            {noPlace > 0 && <span className="warning-text"> · brak miejsca: {noPlace}</span>}
          </span>
          <span className="row muted one-line" title={doing.join(' · ')}>
            {doing.length > 0 ? doing.join(' · ') : '\u00a0'}
          </span>
        </button>
        {/* Rzędy wózków stoją, dopóki TIR jest pod dokiem – po skończonej robocie wyszarzone, żeby nic nie skakało pod kursorem (4.12). */}
        {!arriving && !gone && (
          <PalletTruckButtons dockOf={dockOf} label={onTrailer > 0 ? 'Rozładuj:' : 'Rozładuj (pusto):'} off={onTrailer === 0} pts={pts} workers={workers} active={(e) => e.assignedAppointmentId === a.id} onPick={(id) => startUnload(a.id, id)} onStop={(id) => stopUnload(a.id, id)} />
        )}
        {!arriving && (!gone || unchecked > 0) && (
          <PalletTruckButtons dockOf={dockOf} label={unchecked > 0 ? 'Kontroluj:' : 'Kontroluj (gotowe):'} off={unchecked === 0} pts={pts} workers={workers} active={(e) => e.checkingAppointmentId === a.id} onPick={(id) => startCheck(a.id, id)}
            own={(e) => (e.assignedAppointmentId !== a.id ? null : e.checkingAppointmentId !== a.id ? 'rozładowuje – dodaj kontrolę' : e.checkMode === 'live' ? 'na bieżąco ✕' : 'po rozładunku')}
          />
        )}
        {manualPutaway && !arriving && (
          <ReachTruckButtons rts={rts} tasks={tasks} workers={workers} queue={snapshot.replenishQueue} appointmentId={a.id} off={!putawayOpen} onPick={(id) => startPutaway(a.id, id)} onStop={stopPutaway} />
        )}
        {!gone && <TruckTimes t={{ kind: 'inbound', a }} now={now} />}
        {waitDocs && (
          <PaperButtons
            label="Dokumenty PZ:"
            onPick={(p) => startPaperwork(a.id, p)}
            finishAt={finishAt(10 * 60)}
            deadline={releaseDeadline({ kind: 'inbound', a })}
            deadlineLabel="przestój od"
          />
        )}
      </li>
    );
  };

  const routeCard = (r: Route) => {
    const onTrailer = r.dockId ? (world.locations[r.dockId]?.palletIds.length ?? 0) : 0;
    const loadTasks = tasks.filter((t) => t.type === 'load' && t.routeId === r.id).length;
    const loaders = pts.filter((e) => e.assignedRouteId === r.id);
    const arriving = r.truck?.stage === 'toDock';
    const needs: string[] = [];
    if (!arriving && !r.paperwork && !r.loadDone && loadTasks > 0 && loaders.length === 0) needs.push('do załadunku');
    if (r.loadDone && !r.paperwork) needs.push('czeka na dokumenty WZ');
    const doing = [
      loaders.length > 0 && `załadunek: ${loaders.map((e) => `${e.id}${breakNote(e)}`).join(', ')}`,
      r.paperwork && `dokumenty WZ – ${officePlace(r.id) ?? 'w biurze'}`,
      !arriving && !r.paperwork && !r.loadDone && loadTasks === 0 && (r.status === 'released' ? 'czeka na palety z kompletacji' : 'trasa jeszcze niepuszczona'),
    ].filter(Boolean);
    const seconds = 8 * 60 + 3 * 60 * r.stopOrder.length;
    return (
      <li key={r.id} id={`yard-${r.id}`} className={[needs.length > 0 && 'needs-action', selected === r.id && 'is-selected'].filter(Boolean).join(' ') || undefined}>
        <button type="button" onClick={() => r.truck && focusPoint(r.truck.x, r.truck.y)}>
          <span className="row">
            <strong>{r.dockId}</strong>
            <span className="plate">{plate(r.id)}</span>
            <span className="muted">
              Trasa {r.id} · cut-off {hhmm(r.cutoff)}
            </span>
            <span className={`status${now > r.cutoff ? ' is-late' : ''}`}>{arriving ? 'podjeżdża' : needs.join(' · ')}</span>
          </span>
          <span className="row muted one-line">
            na naczepie {onTrailer} · palet na polu do załadunku {loadTasks}
          </span>
          <span className="row muted one-line" title={doing.join(' · ')}>
            {doing.length > 0 ? doing.join(' · ') : '\u00a0'}
          </span>
        </button>
        {!arriving && r.status === 'released' && !r.paperwork && !r.loadDone && (
          <PalletTruckButtons dockOf={dockOf} label="Załaduj:" pts={pts} workers={workers} active={(e) => e.assignedRouteId === r.id} onPick={(id) => startLoad(r.id, id)} onStop={(id) => stopLoad(r.id, id)} />
        )}
        {/* „Odjazd teraz” (4.12 z zakładki Wysyłki): TIR jedzie z tym, co ma – decyzja przy rampie. */}
        {r.status === 'released' && r.truck?.stage === 'docked' && !r.paperwork && (
          <div className="assign">
            <button
              type="button"
              disabled={r.departRequested}
              onClick={() => departNow(r.id)}
              title="Kończy załadunek: TIR pojedzie z tym, co ma (poczeka tylko na paletę wiezioną właśnie na pole), po dokumentach w biurze. Reszta to brak."
            >
              {r.departRequested ? 'Kończy załadunek…' : 'Odjazd teraz'}
            </button>
          </div>
        )}
        <TruckTimes t={{ kind: 'route', r }} now={now} />
        {r.loadDone && !r.paperwork && (
          <PaperButtons
            label="Dokumenty WZ:"
            onPick={(p) => startPaperwork(r.id, p)}
            finishAt={finishAt(seconds)}
            deadline={releaseDeadline({ kind: 'route', r })}
            deadlineLabel="termin bez kary"
          />
        )}
      </li>
    );
  };

  const freePts = pts.filter((e) => jobOf(e) === 'wolny' && e.operatorId).map((e) => e.id);
  const freeRts = rts.filter((e) => !e.putawayAppointmentId && !e.replenishing && !e.taskId && e.operatorId).map((e) => e.id);
  const kind = dockId ? world.layout.docks.find((d) => d.id === dockId)?.kind : undefined;
  const summary = (
    <>
      <p className="summary-line one-line" title={`Wolne paleciaki: ${freePts.join(', ') || 'brak'}${manualPutaway ? ` · Wolne reach trucki: ${freeRts.join(', ') || 'brak'}` : ''}`}>
        Wolne paleciaki: {freePts.length > 0 ? freePts.join(', ') : 'brak'}
        {manualPutaway && <> · Wolne reach trucki: {freeRts.length > 0 ? freeRts.join(', ') : 'brak'}</>}
      </p>
      <p className="summary-line one-line">
        Biuro ({desks === 1 ? '1 osoba' : `${desks} os.`}):{' '}
        {queue.length === 0 ? 'wolne' : desks === 0 ? <span className="warning-text">nikogo nie ma – w kolejce {queue.length}</span> : <>robi {queue.slice(0, desks).join(', ')}{queue.length > desks && <> · w kolejce {queue.slice(desks).join(', ')}</>}</>}
      </p>
    </>
  );

  if (board) {
    const closed = new Set(snapshot.closedDocks);
    const docksOf = (k: Dock['kind']) => world.layout.docks.filter((d) => d.kind === k).sort((x, y) => x.number - y.number);
    const buffers = bufferIdsByDock(world.layout, world.locations);
    // Dok w tablicy: nagłówek (stan, bufor, kolejka, zamknij/otwórz), karta TIR-a, a pod dokiem PZ – bufor.
    const slot = (d: Dock, cards: React.ReactNode[]) => {
      const isClosed = closed.has(d.id);
      const pz = d.kind === 'inbound';
      const bufLocs = pz ? (buffers.get(d.number) ?? []).map((id) => world.locations[id]).filter(Boolean) : [];
      const buf = bufferState(bufLocs);
      const turn = pz ? dockTurnOf(world, snapshot, appointments, d.id) : null;
      const open = buffersOpen.has(d.id);
      const state = isClosed ? 'zamknięty' : cards.length > 0 ? '' : (world.locations[d.id]?.palletIds.length ?? 0) > 0 ? 'bez TIR-a, palety przy bramie' : 'wolny';
      return (
        <li key={d.id} id={`dock-slot-${d.id}`} className={`dock-slot${isClosed ? ' is-closed' : ''}${cards.length === 0 ? ' is-free' : ''}`}>
          <div className="dock-slot-head">
            <strong>{d.id}</strong>
            {state && <span className="muted">{state}</span>}
            {pz && (
              <span className="muted one-line">
                bufor wolne {buf.free} z {buf.total}
                {turn ? ` · kolejka: ${turn.id}` : ''}
              </span>
            )}
            <span className="gap" />
            <button type="button" onClick={() => setDockOpen(d.id, isClosed)} title={isClosed ? 'Dok znowu przyjmuje TIR-y' : 'Obecny TIR zostaje obsłużony, nowy nie podjedzie'}>
              {isClosed ? 'Otwórz dok' : 'Zamknij dok'}
            </button>
          </div>
          {cards.length > 0 && <ul className="appointments docks-list">{cards}</ul>}
          {pz && (
            <button
              type="button"
              className="buffer-toggle"
              onClick={() =>
                setBuffersOpen((s) => {
                  const n = new Set(s);
                  if (n.has(d.id)) n.delete(d.id);
                  else n.add(d.id);
                  return n;
                })
              }
            >
              {open ? 'Schowaj bufor' : 'Pokaż bufor'} ({buf.pallets} pal.) {open ? '▴' : '▾'}
            </button>
          )}
          {pz && open && <DockBuffer locations={bufLocs} />}
        </li>
      );
    };
    const column = (k: Dock['kind']) => {
      const docks = docksOf(k);
      const busy = k === 'inbound' ? inbound : outbound;
      const taken = new Set(busy.map((x) => x.dockId));
      return (
        <section className="docks-col">
          <h5 className={`docks-divider ${k === 'inbound' ? 'docks-pz' : 'docks-wz'}`}>
            {k === 'inbound' ? 'Doki PZ – przyjęcia' : 'Doki WZ – wysyłki'} · zajęte {docks.filter((d) => taken.has(d.id)).length} z {docks.length}
          </h5>
          <div className="docks-col-scroll">
            <ul className="dock-slots">
              {docks.map((d) => slot(d, k === 'inbound' ? inbound.filter((a) => a.dockId === d.id).map(inboundCard) : outbound.filter((r) => r.dockId === d.id).map(routeCard)))}
            </ul>
          </div>
        </section>
      );
    };
    return (
      <div className="docks-board">
        {summary}
        <div className="docks-columns">
          {column('inbound')}
          {column('outbound')}
        </div>
      </div>
    );
  }

  return (
    <>
      {!dockId && <h4>Doki</h4>}
      {summary}
      {/* Dwie stałe sekcje z wyraźnym nagłówkiem – przy szybkim przewijaniu widać, gdzie zaczynają się WZ. */}
      {kind !== 'outbound' && (
        <>
          {!dockId && <h5 className="docks-divider docks-pz">Doki PZ – przyjęcia ({inbound.length})</h5>}
          {inbound.length === 0 && <p className="muted">{dockId ? 'Pod dokiem nie stoi żadna dostawa.' : 'Żadna dostawa nie stoi pod dokiem.'}</p>}
          <ul className="appointments docks-list">{inbound.map(inboundCard)}</ul>
        </>
      )}
      {kind !== 'inbound' && (
        <>
          {!dockId && <h5 className="docks-divider docks-wz">Doki WZ – wysyłki ({outbound.length})</h5>}
          {outbound.length === 0 && <p className="muted">{dockId ? 'Pod dokiem nie stoi żadna trasa.' : 'Żadna trasa nie stoi pod dokiem.'}</p>}
          <ul className="appointments docks-list">{outbound.map(routeCard)}</ul>
        </>
      )}
    </>
  );
}
