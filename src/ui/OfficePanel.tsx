// Biuro dokumentów (zakładka „Biuro” w tablecie; klik w „Biuro i socjal” na planie ją otwiera):
// kolejka PZ/WZ, którą gracz ustawia ręcznie strzałkami – kto jest teraz robiony, kiedy
// każde dokumenty będą gotowe i czy zdążą przed terminem (cut-off trasy, przestój dostawy).
// Pod spodem: dokumenty, na które TIR-y czekają, a których jeszcze nikt nie zlecił.

import type { Id, InboundAppointment, Route } from '../sim/model/types';
import type { PaperworkPlace } from '../sim/systems/paperwork';
import { deskFinishTimes } from '../sim/systems/paperwork';
import { truckPlate } from '../sim/plates';
import { formatClock } from '../sim/time';
import { showTruckInTablet } from './truckLinks';
import { useSimStore } from '../store/simStore';
import { releaseDeadline } from './truckDeadlines';

const hhmm = (t: number) => formatClock(t).slice(0, 5);
const minutes = (s: number) => `${Math.max(0, Math.ceil(s / 60))} min`;
const PZ_SECONDS = 10 * 60;
const wzSeconds = (r: Route) => 8 * 60 + 3 * 60 * r.stopOrder.length;

const PLACES: [PaperworkPlace, string][] = [
  ['urgent', 'od razu'],
  ['next', 'następne'],
  ['end', 'na koniec'],
];

type Doc = { id: Id; kind: 'PZ' | 'WZ'; a?: InboundAppointment; r?: Route };

export function OfficePanel({ board = false }: { board?: boolean }) {
  const snapshot = useSimStore((s) => s.snapshot);
  const appointments = useSimStore((s) => s.appointments);
  const routes = useSimStore((s) => s.routes);
  const movePaperwork = useSimStore((s) => s.movePaperwork);
  const startPaperwork = useSimStore((s) => s.startPaperwork);
  if (!snapshot) return <p className="hint">Generowanie magazynu…</p>;

  const now = snapshot.time;
  const desks = snapshot.officeDesks;
  const plate = (id: Id) => truckPlate(snapshot.seed, id);
  const docOf = (id: Id): Doc | null => {
    const r = routes.find((x) => x.id === id);
    if (r) return { id, kind: 'WZ', r };
    const a = appointments.find((x) => x.id === id);
    return a ? { id, kind: 'PZ', a } : null;
  };
  const queue = snapshot.paperworkQueue.map(docOf).filter((d): d is Doc => !!d && !!(d.r?.paperwork ?? d.a?.paperwork));
  const paper = (d: Doc) => (d.r?.paperwork ?? d.a?.paperwork)!;
  const finish = deskFinishTimes(
    queue.map((d) => paper(d).remaining),
    desks,
  );
  const deadlineOf = (d: Doc) => (d.r ? releaseDeadline({ kind: 'route', r: d.r }) : releaseDeadline({ kind: 'inbound', a: d.a! }));

  // Czekają na zlecenie: trasa załadowana bez dokumentów, dostawa sprawdzona bez dokumentów.
  const waitingWz = routes.filter((r) => r.loadDone && !r.paperwork && r.status !== 'departed');
  const waitingPz = appointments.filter((a) => a.status === 'checked' && a.departAt === null && !a.paperwork);
  const toOrder: (Doc & { seconds: number })[] = [
    ...waitingWz.map((r) => ({ id: r.id, kind: 'WZ' as const, r, seconds: wzSeconds(r) })),
    ...waitingPz.map((a) => ({ id: a.id, kind: 'PZ' as const, a, seconds: PZ_SECONDS })),
  ];

  const name = (d: Doc) => (d.r ? `Trasa ${d.r.id} ${d.r.name}` : `Dostawa ${d.a!.id} · ${d.a!.carrier}`);
  const deadlineText = (d: Doc) => (d.r ? 'bez kary do' : 'przestój od');

  return (
    <div className={`office-panel yard-tab inbound-tab${board ? ' office-app' : ''}`}>
      <p className="summary-line">
        {desks === 0 ? (
          <span className="warning-text">W biurze nikogo nie ma – dokumenty stoją. Obsadę zmieniasz w zakładce „Ludzie”.</span>
        ) : (
          <>
            W biurze {desks === 1 ? '1 osoba' : `${desks} os.`} – naraz robią {desks === 1 ? 'jedne dokumenty' : `${desks} dokumenty`} (pierwsze w kolejce).
          </>
        )}
      </p>

      <div className={board ? 'office-columns' : undefined}>
      <div className={board ? 'office-col' : undefined}>
      <h5 className="office-head">Kolejka dokumentów ({queue.length})</h5>
      {queue.length === 0 && <p className="muted">Pusto – biuro nie ma nic do zrobienia.</p>}
      <ol className="office-queue">
        {queue.map((d, i) => {
          const p = paper(d);
          const done = finish[i];
          const doneAt = done === null ? null : now + done;
          const deadline = deadlineOf(d);
          const late = doneAt !== null && deadline !== null && doneAt > deadline;
          const working = i < desks;
          return (
            <li key={d.id} className={[working && 'is-working', late && 'is-late-doc'].filter(Boolean).join(' ') || undefined}>
              <div className="office-pos">{i + 1}.</div>
              <div className="office-body">
                <div className="row">
                  <span className={`doc-badge doc-${d.kind.toLowerCase()}`}>{d.kind}</span>
                  <span className="plate">{plate(d.id)}</span>
                  <button type="button" className="link" onClick={() => showTruckInTablet(d.id)} title="Pokaż TIR-a w tablecie">
                    {name(d)}
                  </button>
                </div>
                <div className="row small">
                  <span className={working ? 'office-now' : 'muted'}>{working ? 'robi teraz' : 'czeka'}</span>
                  <span className="muted">
                    zostało {minutes(p.remaining)} z {minutes(p.total)}
                  </span>
                  <span className={late ? 'warning-text' : undefined}>gotowe {doneAt === null ? '?' : hhmm(doneAt)}</span>
                  {deadline !== null && (
                    <span className={late ? 'warning-text' : 'muted'}>
                      · {deadlineText(d)} {hhmm(deadline)}
                    </span>
                  )}
                </div>
              </div>
              <div className="office-move">
                <button type="button" disabled={i === 0} onClick={() => movePaperwork(d.id, 0)} title="Na samą górę – robione od razu (przerywa ostatnie z robionych)">
                  ⤒
                </button>
                <button type="button" disabled={i === 0} onClick={() => movePaperwork(d.id, i - 1)} title="O jedno w górę">
                  ↑
                </button>
                <button type="button" disabled={i === queue.length - 1} onClick={() => movePaperwork(d.id, i + 1)} title="O jedno w dół">
                  ↓
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      </div>

      <div className={board ? 'office-col' : undefined}>
      <h5 className="office-head">Czekają na zlecenie ({toOrder.length})</h5>
      {toOrder.length === 0 && <p className="muted">Żaden TIR nie czeka na zlecenie dokumentów.</p>}
      <ul className="office-waiting">
        {toOrder.map((d) => {
          const deadline = deadlineOf(d);
          return (
            <li key={d.id}>
              <div className="row">
                <span className={`doc-badge doc-${d.kind.toLowerCase()}`}>{d.kind}</span>
                <span className="plate">{plate(d.id)}</span>
                <button type="button" className="link" onClick={() => showTruckInTablet(d.id)}>
                  {name(d)}
                </button>
              </div>
              <div className="row small muted">
                dokumenty {minutes(d.seconds)}
                {deadline !== null && (
                  <>
                    {' '}· {deadlineText(d)} {hhmm(deadline)}
                  </>
                )}
              </div>
              <div className="assign">
                <span>Zleć:</span>
                {PLACES.map(([place, label]) => (
                  <button key={place} type="button" onClick={() => startPaperwork(d.id, place)}>
                    {label}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      </div>
      </div>
    </div>
  );
}
