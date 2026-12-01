// Godziny TIR-a na karcie w zakładce „Plac” (etap 10a): awizacja, przyjazd, pod dokiem,
// rozładowany / sprawdzony albo załadowany, cut-off i od kiedy grozi kara za przestój –
// żeby przy decyzji o dokumentach było widać, kto ile czeka. Do tego link do Przyjęć / Wysyłek.

import { routeDeadline } from '../sim/economy/ledger';
import { plannedTruckArrival } from '../sim/systems/yard';
import { demurrageFrom, type TruckRef } from './truckDeadlines';
import { formatClock } from '../sim/time';
import { useSelectionStore } from '../store/selectionStore';

const hhmm = (t: number) => formatClock(t).slice(0, 5);

export function TruckTimes({ t, now }: { t: TruckRef; now: number }) {
  const openTruckInTab = useSelectionStore((s) => s.openTruckInTab);
  const parts: [string, number | null | undefined][] =
    t.kind === 'inbound'
      ? [
          ['awizacja', t.a.slotStart],
          ['przyjazd', t.a.arrivedAt],
          ['pod dokiem', t.a.dockedAt],
          ['rozładowany', t.a.unloadedAt],
          ['sprawdzony', t.a.checkedAt],
        ]
      : [
          ['awizacja', plannedTruckArrival(t.r)],
          ['przyjazd', t.r.truckArrivedAt],
          ['pod dokiem', t.r.dockedAt],
          ['załadowany', t.r.loadedAt],
        ];
  const shown = parts.filter(([, v]) => v != null) as [string, number][];
  const penalty = demurrageFrom(t);
  const id = t.kind === 'inbound' ? t.a.id : t.r.id;
  return (
    <span className="row muted truck-times">
      {shown.map(([label, v]) => (
        <span key={label}>
          {label} <strong>{hhmm(v)}</strong>
        </span>
      ))}
      {t.kind === 'route' && (
        <span className={now > routeDeadline(t.r) ? 'is-late' : undefined}>
          cut-off <strong>{hhmm(t.r.cutoff)}</strong>
          {routeDeadline(t.r) > t.r.cutoff && <> (bez kary do {hhmm(routeDeadline(t.r))})</>}
        </span>
      )}
      {penalty !== null && (
        <span className={now >= penalty ? 'is-late' : undefined} title="Ponad 2 h na placu (od późniejszej z godzin: awizacja, przyjazd) przewoźnik liczy przestój.">
          przestój od <strong>{hhmm(penalty)}</strong>
        </span>
      )}
      <button
        type="button"
        className="link"
        onClick={(e) => {
          e.stopPropagation();
          openTruckInTab(id);
        }}
      >
        → {t.kind === 'inbound' ? 'Przyjęcia' : 'Wysyłki'}
      </button>
    </span>
  );
}
