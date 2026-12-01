// Zakładka „Reach trucki” (etap 10c): kto co robi i kolejka uzupełnień.
// Gracz daje wózkowi robotę „uzupełniaj” (strefy A, B, C – kilka naraz) albo go zwalnia; rozlokowanie
// przydziela się w „Placu” przy dostawie. Kolejkę sortuje WMS (pilne, na falę, na zapas),
// a gracz może pozycję dać na początek, wstrzymać albo dać konkretnemu wózkowi jako następną.

import type { Equipment, Task } from '../sim/model/types';
import type { ReplenishItem } from '../sim/wms/replenishQueue';
import { formatClock } from '../sim/time';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';

const hhmm = (t: number) => formatClock(t).slice(0, 5);
const ZONES = ['A', 'B', 'C'];
/** Strefy wózka jako tekst: „A, C” albo „cała hala”, gdy wszystkie. */
const zonesText = (e: Equipment) => {
  const z = e.replenishZones ?? [];
  return z.length === ZONES.length ? 'cała hala' : `strefa ${z.join(', ')}`;
};
const covers = (e: Equipment, zone: string | null) => !!e.replenishing && !!zone && (e.replenishZones ?? []).includes(zone);
const KIND_LABEL: Record<ReplenishItem['kind'], string> = { urgent: 'pilne', field: 'pełna paleta na pole', wave: 'pod kompletację', stock: 'na zapas' };
const SHOWN = 40;

const TASK_NAMES: Record<string, string> = { putaway: 'rozlokowanie', replenish: 'uzupełnienie', fullPallet: 'pełna paleta na pole', move: 'przeniesienie' };

/** Robota wózka i co teraz robi – jednym zdaniem. */
function jobOf(e: Equipment, tasks: Task[], queue: ReplenishItem[]): { job: string; now: string } {
  const t = e.taskId ? tasks.find((x) => x.id === e.taskId) : undefined;
  const doing = t ? `${TASK_NAMES[t.type] ?? t.type}${t.toLocationId ? ` → ${t.toLocationId}` : ''}` : null;
  if (!e.operatorId) return { job: 'bez człowieka', now: doing ?? '' };
  if (e.putawayAppointmentId) {
    const back = e.replenishZonesSaved ?? [];
    return { job: `rozlokowanie ${e.putawayAppointmentId}${back.length ? ` · potem wraca do: ${back.join(', ')}` : ''}`, now: doing ?? 'czeka (kontrola albo wolna aleja)' };
  }
  if (e.replenishing) {
    const mine = queue.filter((i) => i.status === 'open' && !i.held && covers(e, i.zone));
    const idle = mine.length === 0 ? `nic do uzupełnienia (${zonesText(e)})` : 'czeka na wolną aleję';
    return { job: `uzupełnianie – ${zonesText(e)}`, now: doing ?? idle };
  }
  // Bez roboty, ale z zadaniem: dokańcza to, co zaczął przed zmianą roboty („Odwołaj”, przejście do rozlokowania) albo „Zrób teraz”.
  if (doing) return { job: t?.preferredVehicleId === e.id ? 'zadanie od Ciebie („Zrób teraz”)' : 'bez roboty – dokańcza zadanie', now: doing };
  return { job: 'wolny – czeka na polecenie', now: '' };
}

export function ReachTab() {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const vehicles = useSimStore((s) => s.vehicles);
  const tasks = useSimStore((s) => s.tasks);
  const setReplenishing = useSimStore((s) => s.setReplenishing);
  const replenishNow = useSimStore((s) => s.replenishNow);
  const bumpReplenish = useSimStore((s) => s.bumpReplenish);
  const holdReplenish = useSimStore((s) => s.holdReplenish);
  const goToLocation = useSelectionStore((s) => s.goToLocation);
  const followVehicle = useSelectionStore((s) => s.followVehicle);
  if (!world || !snapshot) return <p className="hint">Generowanie magazynu…</p>;

  const manual = !!snapshot.manual.replenish;
  const queue = snapshot.replenishQueue;
  const rts = vehicles.filter((v) => v.type === 'reachTruck').sort((a, b) => (a.id < b.id ? -1 : 1));
  const replenishers = rts.filter((e) => e.replenishing && e.operatorId);
  const onTheWay = queue.filter((i) => i.status === 'inProgress');
  const waiting = queue.filter((i) => i.status === 'open');
  const urgent = waiting.filter((i) => i.kind === 'urgent' && !i.held).length;
  /** Czy jakiś wózek z rolą „uzupełniaj” obsługuje strefę pozycji (ma tę strefę zaznaczoną). */
  const covered = (zone: string | null) => replenishers.some((e) => covers(e, zone));
  const uncoveredUrgent = waiting.filter((i) => i.kind === 'urgent' && !i.held && !i.preferredVehicleId && !covered(i.zone)).length;
  const alarm = manual && uncoveredUrgent > 0;

  const itemRow = (i: ReplenishItem) => {
    const sku = i.skuId ? world.skus[i.skuId] : undefined;
    const target = i.type === 'fullPallet' ? `pole trasy ${i.routeId ?? ''} (${i.toLocationId ?? ''})` : i.toLocationId;
    const orphan = manual && i.status === 'open' && !i.held && !i.preferredVehicleId && !covered(i.zone);
    const classes = ['repl-item', `repl-${i.kind}`, i.held && 'is-held', i.kind === 'urgent' && orphan && 'needs-action'].filter(Boolean).join(' ');
    return (
      <li key={i.taskId} className={classes}>
        <div className="row">
          <span className="repl-kind">{i.held ? 'wstrzymane' : i.bumped ? 'na początek' : KIND_LABEL[i.kind]}</span>
          <strong>{sku?.name ?? i.palletId}</strong>
        </div>
        <div className="row muted">
          {i.fromLocationId && (
            <button type="button" className="link mono" onClick={() => goToLocation(i.fromLocationId!)} title="Paleta w rezerwie">
              {i.fromLocationId}
            </button>
          )}{' '}
          →{' '}
          {i.type === 'replenish' && i.toLocationId ? (
            <button type="button" className="link mono" onClick={() => goToLocation(i.toLocationId!)} title="Miejsce kompletacyjne">
              {target}
            </button>
          ) : (
            target
          )}
          {i.type === 'replenish' && (
            <>
              {' '}· półka {i.shelf} kart.{i.projected !== i.shelf && <> (po kompletacjach {i.projected})</>}, min {i.min}
            </>
          )}
          {i.routeId && i.cutoff !== null && (
            <span className={i.cutoff < snapshot.time ? 'warning-text' : undefined}>
              {' '}· {i.kind === 'urgent' ? 'czeka trasa' : i.kind === 'field' ? 'dla trasy' : 'towar zabierze trasa'} {i.routeId}, cut-off {hhmm(i.cutoff)}
            </span>
          )}
          {i.zone && <> · strefa {i.zone}</>}
        </div>
        {orphan && <div className="row warning-text">nikt nie uzupełnia strefy {i.zone} – daj komuś „uzupełniaj” w tej strefie albo na całą halę</div>}
        {i.status === 'inProgress' ? (
          <div className="row muted">
            w drodze:{' '}
            <button type="button" className="link" onClick={() => i.assignedTo && followVehicle(i.assignedTo)}>
              {i.assignedTo}
            </button>
          </div>
        ) : (
          <div className="assign">
            {i.preferredVehicleId && <span>następne dla {i.preferredVehicleId} ·</span>}
            {!i.bumped && !i.held && (
              <button type="button" onClick={() => bumpReplenish(i.taskId)} title="Na samą górę kolejki – przed pilne">
                Na początek
              </button>
            )}
            <button type="button" onClick={() => holdReplenish(i.taskId, !i.held)} title={i.held ? 'Wraca do kolejki' : 'Nikt jej nie weźmie, dopóki nie wznowisz'}>
              {i.held ? 'Wznów' : 'Wstrzymaj'}
            </button>
            <label title="Wskazany wózek bierze tę pozycję jako następną – po zadaniu, które właśnie robi. Także wózek bez roli „uzupełniaj”.">
              Zrób teraz:{' '}
              <select value="" onChange={(e) => e.target.value && replenishNow(i.taskId, e.target.value)}>
                <option value="">wózek…</option>
                {rts
                  .filter((e) => e.operatorId)
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.id} – {jobOf(e, tasks, queue).job}
                    </option>
                  ))}
              </select>
            </label>
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="yard-tab reach-tab">
      {!manual && <p className="hint">Uzupełnianie prowadzi automat (debug) – role poniżej nie są potrzebne.</p>}

      <h4>Reach trucki</h4>
      <ul className="appointments">
        {rts.map((e) => {
          const { job, now } = jobOf(e, tasks, queue);
          return (
            <li key={e.id}>
              <div className="row">
                <button type="button" className="link" onClick={() => followVehicle(e.id)}>
                  <strong>{e.id}</strong>
                </button>
                <span>{job}</span>
              </div>
              <div className="row muted">{now || '–'}</div>
              {manual && e.operatorId && (
                <div className="assign">
                  <span>Uzupełniaj strefy:</span>
                  {ZONES.map((z) => {
                    const on = covers(e, z);
                    // Strefy, do których wróci po rozlokowaniu – przerywana ramka.
                    const saved = !!e.putawayAppointmentId && (e.replenishZonesSaved ?? []).includes(z);
                    const mine = e.replenishing ? (e.replenishZones ?? []) : [];
                    const next = on ? mine.filter((x) => x !== z) : [...mine, z];
                    return (
                      <button
                        key={z}
                        type="button"
                        className={on ? 'is-active' : saved ? 'is-saved' : undefined}
                        aria-pressed={on}
                        title={
                          e.putawayAppointmentId
                            ? `Zabierzesz go z rozlokowania ${e.putawayAppointmentId} – dokończy bieżącą paletę`
                            : on
                              ? `Odznacz strefę ${z}${next.length === 0 ? ' – wózek przestanie uzupełniać' : ''}`
                              : saved
                                ? `Wróci do strefy ${z} po rozlokowaniu`
                              : `Dodaj strefę ${z} – można zaznaczyć kilka`
                        }
                        onClick={() => setReplenishing(e.id, next)}
                      >
                        {on ? '✓ ' : ''}
                        {z}
                      </button>
                    );
                  })}
                  {(e.replenishing || e.putawayAppointmentId) && (
                    <button type="button" onClick={() => setReplenishing(e.id, [])} title={
                        e.putawayAppointmentId && (e.replenishZonesSaved ?? []).length
                          ? `Odwołaj z rozlokowania: dokończy bieżącą paletę i wróci do uzupełniania ${(e.replenishZonesSaved ?? []).join(', ')}`
                          : 'Odwołaj z roboty (uzupełnianie albo rozlokowanie): dokończy bieżącą paletę i zjedzie na postój'
                      }
                    >
                      Odwołaj
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <h4>Kolejka uzupełnień</h4>
      <p className={`summary-line${alarm ? ' warning-text' : ''}`}>
        Uzupełnia: {replenishers.length > 0 ? replenishers.map((e) => `${e.id} (${(e.replenishZones ?? []).join(', ')})`).join(', ') : 'nikt'} · czeka {waiting.length}
        {' '}· pilnych {urgent} (bez wózka w swojej strefie: {uncoveredUrgent}) · w drodze {onTheWay.length}
      </p>
      {/* Stały układ: tabela i obie listy zawsze widoczne, żeby widok nie skakał przy małej liczbie zadań. */}
      <table className="repl-zones">
        <thead>
          <tr>
            <th>Strefa</th>
            <th>czeka</th>
            <th>pilne</th>
            <th>na pole</th>
            <th>w drodze</th>
            <th>uzupełnia</th>
          </tr>
        </thead>
        <tbody>
          {['A', 'B', 'C'].map((z) => {
            const inZone = waiting.filter((i) => i.zone === z && !i.held);
            const who = replenishers.filter((e) => covers(e, z)).map((e) => e.id);
            const pilne = inZone.filter((i) => i.kind === 'urgent').length;
            return (
              <tr key={z} className={manual && inZone.length > 0 && who.length === 0 ? 'warning-text' : undefined}>
                <td>{z}</td>
                <td>{inZone.length}</td>
                <td>{pilne > 0 ? <strong className="repl-urgent-text">{pilne}</strong> : 0}</td>
                <td>{inZone.filter((i) => i.kind === 'field').length}</td>
                <td>{onTheWay.filter((i) => i.zone === z).length}</td>
                <td>{who.length > 0 ? who.join(', ') : 'nikt'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <h5>Czeka na wózek ({waiting.length}) – kolejność WMS: pilne, pełne palety na pole, pod kompletację, na zapas</h5>
      {waiting.length === 0 && <p className="muted">Nic nie czeka.</p>}
      <ul className="appointments repl-list">{waiting.slice(0, SHOWN).map(itemRow)}</ul>
      {waiting.length > SHOWN && <p className="muted">…i {waiting.length - SHOWN} więcej.</p>}
      <h5>W drodze ({onTheWay.length})</h5>
      {onTheWay.length === 0 && <p className="muted">Nikt nic nie wiezie.</p>}
      <ul className="appointments repl-list">{onTheWay.map(itemRow)}</ul>
    </div>
  );
}
