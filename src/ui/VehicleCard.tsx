import { useState } from 'react';
import type { Equipment, Location, Pallet, Sku, Task, TaskType, Worker } from '../sim/model/types';
import { noPutaway, noReplenish, rolesFor } from '../sim/wms/roles';
import { aislesOf, describeAisles, hasGroup, PICK_SUBZONE_IDS } from '../sim/wms/pickZones';
import { motionEnd, sampleMotion } from '../sim/movement/motion';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';
import { PERMIT_FOR } from '../sim/systems/staff';
import { tempoOn } from '../sim/worldgen/staff';
import './VehicleCard.css';

const meters = (cm: number) => `${(cm / 100).toFixed(1).replace('.', ',')} m`;

const TYPE_LABELS: Partial<Record<Equipment['type'], string>> = {
  reachTruck: 'wózek wysokiego składowania',
  palletTruck: 'paleciak elektryczny',
  orderPicker: 'wózek kompletacyjny',
};

const ROLE_LABELS: Partial<Record<TaskType, string>> = {
  putaway: 'rozlokowanie',
  replenish: 'uzupełnianie',
  move: 'przeniesienia',
  unload: 'rozładunek',
  load: 'załadunek',
};

/** Rodzaje zadań po ludzku: nazwa i jedno zdanie, co to za praca. */
const TASK_INFO: Partial<Record<TaskType, { name: string; about: string }>> = {
  unload: { name: 'Rozładunek', about: 'Paleciak zdejmuje paletę z naczepy TIR-a na bufor przyjęć przed dokiem.' },
  load: {
    name: 'Załadunek',
    about: 'Paleciak wiezie owiniętą paletę z pola trasy na naczepę TIR-a – ostatni sklep na trasie pierwszy, w głąb naczepy.',
  },
  putaway: { name: 'Rozlokowanie', about: 'Sprawdzona paleta z bufora przyjęć jedzie na miejsce w regale (rezerwa), które wskazał WMS.' },
  replenish: {
    name: 'Uzupełnianie',
    about: 'Pełna paleta z rezerwy (wysoko) jedzie na półkę kompletacyjną (poziom 0), bo kompletatorom kończy się tam towar.',
  },
  move: { name: 'Przeniesienie', about: 'Przewiezienie palety z miejsca na miejsce na polecenie gracza (albo w trybie demo).' },
  pick: { name: 'Kompletacja', about: 'Wózek kompletacyjny zbiera kartony z półek na paletę dla jednego sklepu i odstawia ją na pole wysyłki trasy.' },
  fullPallet: { name: 'Pełna paleta', about: 'Sklep zamówił całą paletę towaru – reach truck wiezie ją z rezerwy prosto na pole wysyłki trasy.' },
};

const PLACE_LABELS: Record<Location['type'], string> = {
  pick: 'półka kompletacyjna',
  reserve: 'regał – rezerwa',
  buffer: 'bufor przyjęć',
  dock: 'naczepa TIR-a',
  staging: 'pole wysyłki',
  quarantine: 'kwarantanna',
  handover: 'stanowisko przekazania P&D',
};

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

type Activity = 'idle' | 'work' | 'wait';

/** Co wózek robi teraz – po polsku, jak napisałby to kierownik zmiany. */
function describe(v: Equipment, task: Task | undefined, t: number, leaving = false): { text: string; activity: Activity } {
  if (!v.motion && v.checkingAppointmentId) return { text: `Kontroluje palety dostawy ${v.checkingAppointmentId}`, activity: 'work' };
  if (!v.motion) {
    const atHome = Math.hypot(v.x - v.home.x, v.y - v.home.y) < 0.5;
    // Przyczyna postoju z przydziału zadań (2.12): „aleja A-03 pełna (KP-04, RT-02)”, „brak pracy”…
    if (v.idleReason && v.idleReason !== 'brak pracy') return { text: `Stoi – ${v.idleReason}`, activity: 'wait' };
    return { text: atHome ? 'Wolny – na postoju' : 'Wolny', activity: 'idle' };
  }
  const s = sampleMotion(v.motion, t);
  const phase = s.phase;
  if (!phase) return { text: 'Wolny', activity: 'idle' };
  const work = (text: string) => ({ text, activity: 'work' as const });
  switch (phase.kind) {
    case 'drive':
      if (!task) return { text: leaving ? 'Zjeżdża na postój – koniec zmiany' : 'Wraca na postój', activity: 'idle' };
      if (phase.end === motionEnd(v.motion) && !s.loaded) return work('Wyjeżdża z alei');
      if (task.type === 'unload') {
        return work(s.loaded ? `Rozładunek: wiezie paletę na bufor ${task.toLocationId}` : `Rozładunek: jedzie na naczepę ${task.fromLocationId}`);
      }
      if (task.type === 'pick') {
        // Dokąd jedzie: lokacja następnej czynności w planie (przystanek albo pole odkładcze).
        const next = v.motion.phases.find((p) => p.start >= phase.end - 1e-6 && p.locationId)?.locationId;
        if (next === task.toLocationId) return work(task.legs?.length ? `Kompletacja: wiezie paletę na P&D ${next}` : `Kompletacja: wiezie paletę na pole ${next}`);
        if (next === task.fromLocationId) return work(`Kompletacja: jedzie po paletę na P&D ${next}`);
        return work(`Kompletacja: jedzie do ${next ?? 'lokacji'}`);
      }
      if (task.type === 'fullPallet') {
        return work(s.loaded ? `Pełna paleta: wiezie na pole ${task.toLocationId}` : `Pełna paleta: jedzie do rezerwy ${task.fromLocationId}`);
      }
      if (task.type === 'replenish') {
        return work(s.loaded ? `Uzupełnianie: wiezie paletę do ${task.toLocationId}` : `Uzupełnianie: jedzie po paletę do ${task.fromLocationId}`);
      }
      if (task.type === 'putaway') {
        return work(s.loaded ? `Rozlokowanie: wiezie paletę do ${task.toLocationId}` : `Rozlokowanie: jedzie po paletę do ${task.fromLocationId}`);
      }
      return work(s.loaded ? `Wiezie paletę do ${task.toLocationId}` : `Jedzie po paletę do ${task.fromLocationId}`);
    case 'scan':
      return work(`Skanuje lokację ${phase.locationId ?? ''}`);
    case 'lift':
      return work(`Podnosi widły: ${meters(s.forkCm)}`);
    case 'forks':
      return work(phase.event === 'take' ? 'Pobiera paletę' : 'Odkłada paletę');
    case 'lower':
      return work(`Opuszcza widły: ${meters(s.forkCm)}`);
    case 'wait':
      return {
        text: `${phase.aisleKey ? `Czeka na wjazd do alei ${phase.aisleKey}` : 'Czeka na wolny odcinek'}${phase.waitFor ? ` – zajmuje go ${phase.waitFor}` : ''}`,
        activity: 'wait',
      };
    case 'pick':
      return work(`Kompletacja: zdejmuje kartony z ${phase.locationId ?? ''}`);
    case 'wrap':
      return work(`Owija paletę folią na ${phase.locationId ?? ''}`);
  }
}

const NO_WORKERS: Worker[] = [];

/** Kto siedzi na wózku – krótko do listy (null = świat bez ludzi). */
function crewNote(v: Equipment, workers: Worker[]): { text: string; idle: boolean } | null {
  if (workers.length === 0) return null;
  const op = v.operatorId ? workers.find((w) => w.id === v.operatorId) : undefined;
  if (!op) return { text: 'bez człowieka', idle: true };
  if (op.state === 'break') return { text: `${op.name} – przerwa`, idle: !v.taskId };
  if (op.leaving) return { text: `${op.name} – kończy zmianę`, idle: false };
  return { text: op.name, idle: false };
}

export function VehicleCard() {
  const snapshot = useSimStore((s) => s.snapshot);
  const workers = useSimStore((s) => s.snapshot?.workers ?? NO_WORKERS);
  const vehicles = useSimStore((s) => s.vehicles);
  const tasks = useSimStore((s) => s.tasks);
  const appointments = useSimStore((s) => s.appointments);
  const routes = useSimStore((s) => s.routes);
  const setVehicleRoles = useSimStore((s) => s.setVehicleRoles);
  const setPickZone = useSimStore((s) => s.setPickZone);
  const setDemo = useSimStore((s) => s.setDemo);
  const setOvertaking = useSimStore((s) => s.setOvertaking);
  const fitHall = useSelectionStore((s) => s.fitHall);
  const followVehicle = useSelectionStore((s) => s.followVehicle);
  const goToLocation = useSelectionStore((s) => s.goToLocation);
  const world = useSimStore((s) => s.world);
  const selectVehicle = useSelectionStore((s) => s.selectVehicle);
  const selectedVehicleId = useSelectionStore((s) => s.selectedVehicleId);
  const [collapsed, setCollapsed] = useState(false);

  if (!snapshot || vehicles.length === 0) return null;
  const t = snapshot.displayTime;
  const queued = tasks.filter((task) => task.status === 'open').length;
  const selected = vehicles.find((v) => v.id === selectedVehicleId);
  const selectedTask = selected?.taskId ? tasks.find((x) => x.id === selected.taskId) : undefined;
  const remaining = selected?.motion && selectedTask ? motionEnd(selected.motion) - t : null;
  const isLeaving = (v: Equipment) => !!workers.find((w) => w.id === v.operatorId)?.leaving;
  const selectedState = selected ? describe(selected, selectedTask, t, isLeaving(selected)).text : '';

  // Klik: kamera na wózku i za nim; dwuklik: cała hala i cała trasa wózka.
  const showWhole = (v: Equipment) => {
    selectVehicle(v.id);
    fitHall();
  };

  return (
    <section className="vehicle-card">
      <header>
        <strong>Flota</strong>
        <span className="muted">w kolejce: {queued}</span>
        <label className="toggle">
          <input type="checkbox" checked={snapshot.demo} onChange={(e) => setDemo(e.target.checked)} />
          Demo
        </label>
        <label className="toggle" title="Wózek czekający za stojącym (pracuje albo czeka na wjazd do innej alei) objeżdża go lewym pasem – tylko na drogach dwukierunkowych.">
          <input type="checkbox" checked={snapshot.overtaking} onChange={(e) => setOvertaking(e.target.checked)} />
          Omijanie stojących
        </label>
        <button type="button" className="collapse" onClick={() => setCollapsed((c) => !c)} title={collapsed ? 'Pokaż listę wózków' : 'Zwiń listę wózków – karta zasłoni mniej planu'}>
          {collapsed ? 'Rozwiń' : 'Zwiń'}
        </button>
      </header>

      {noPutaway(vehicles) && <p className="warning">Żaden reach truck nie robi rozlokowania – palety z przyjęć zostaną w buforze.</p>}
      {noReplenish(vehicles) && <p className="warning">Żaden reach truck nie robi uzupełniania – półki kompletacyjne się opróżnią.</p>}

      {!collapsed && (
      <ul className="fleet">
        {vehicles.map((v) => {
          const task = v.taskId ? tasks.find((x) => x.id === v.taskId) : undefined;
          const d = describe(v, task, t, isLeaving(v));
          const crew = crewNote(v, workers);
          const at = v.assignedAppointmentId ? appointments.find((a) => a.id === v.assignedAppointmentId) : undefined;
          const route = v.assignedRouteId ? routes.find((r) => r.id === v.assignedRouteId) : undefined;
          const full = `${d.text}${at ? ` · przy TIR-ze ${at.id} (dok ${at.dockId})` : ''}${route ? ` · ładuje TIR-a trasy ${route.id} (dok ${route.dockId})` : ''}`;
          return (
            <li key={v.id}>
              <button
                type="button"
                className={v.id === selectedVehicleId ? 'is-selected' : undefined}
                onClick={() => followVehicle(v.id)}
                onDoubleClick={() => showWhole(v)}
              >
                <span className={`dot is-${crew && !v.operatorId ? 'off' : d.activity}`} />
                <span className="id">
                  {v.id}
                  {v.type === 'orderPicker' && aislesOf(v).length > 0 && <span className="zone" title={`Aleje kompletacji ${describeAisles(aislesOf(v))}${v.pickAislesManual ? ' (od gracza)' : ' (automat)'}`}>{describeAisles(aislesOf(v))}</span>}
                </span>
                <span className="state" title={full}>
                  {d.text}
                  {at && <span className="muted"> · przy TIR-ze {at.id} (dok {at.dockId})</span>}
                  {crew && <span className={crew.idle ? 'crew is-off' : 'crew muted'}> · {crew.text}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      )}

      {selected && (
        <div className="details">
          <p>
            <button type="button" className="close" onClick={() => selectVehicle(null)} title="Zamknij szczegóły wózka">
              ×
            </button>
            <strong>{selected.id}</strong> <span className="muted">– {TYPE_LABELS[selected.type] ?? selected.type}</span>
            {selected.roles && (
              <span className="muted"> · robi: {selected.roles.length ? selected.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'nic'}</span>
            )}
          </p>
          <p className="now">{selectedState}</p>
          <OperatorLine v={selected} workers={workers} />
          {selectedTask && (
            <TaskInfo
              task={selectedTask}
              locations={world?.locations ?? {}}
              stopsDone={selectedTask.picks?.filter((p) => p.done).length ?? 0}
              goTo={goToLocation}
              pallet={selectedTask.palletId ? world?.pallets[selectedTask.palletId] : undefined}
              skus={world?.skus ?? {}}
            />
          )}
          <p className="muted hint">Klik w wózek: kamera jedzie za nim. Dwuklik na liście: cała hala i cała trasa wózka.</p>
          {selected.type === 'orderPicker' && (
            <div className="roles" title="Aleje kompletacji: kompletator zbiera tylko w swoich alejach (A1 = aleje A-01–05 itd.), najwyżej 3 KP na aleję. Paletę od innego kompletatora bierze ze stanowiska P&D. Automat układa bloki sąsiednich alej według pracy.">
              <span className="muted">Aleje:</span>
              <div className="segmented">
                <button type="button" className={!selected.pickAislesManual ? 'is-active' : undefined} onClick={() => setPickZone(selected.id, null)}>
                  automat{!selected.pickAislesManual && aislesOf(selected).length ? ` (${describeAisles(aislesOf(selected))})` : ''}
                </button>
                {PICK_SUBZONE_IDS.map((z) => (
                  <button key={z} type="button" className={selected.pickAislesManual && hasGroup(selected, z) ? 'is-active' : undefined} onClick={() => setPickZone(selected.id, z)}>
                    {z}
                  </button>
                ))}
              </div>
            </div>
          )}
          {rolesFor(selected.type).length > 0 && (
            <div className="roles">
              <span className="muted">Wykonuje:</span>
              {rolesFor(selected.type).map((role) => {
                const on = !selected.roles || selected.roles.includes(role);
                const current = selected.roles ?? rolesFor(selected.type);
                return (
                  <label key={role} className="toggle">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => setVehicleRoles(selected.id, on ? current.filter((r) => r !== role) : [...current, role])}
                    />
                    {ROLE_LABELS[role]}
                  </label>
                );
              })}
            </div>
          )}
          <dl>
            <div>
              <dt>Do końca zadania</dt>
              <dd>{remaining !== null ? formatDuration(remaining) : '–'}</dd>
            </div>
            <div>
              <dt>Wykonane</dt>
              <dd>{selected.tasksDone}</dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}

/** Zadanie wózka po ludzku: numer, rodzaj (z wyjaśnieniem), skąd i dokąd – lokacje do kliknięcia. */
function TaskInfo({
  task,
  locations,
  stopsDone,
  goTo,
  pallet,
  skus,
}: {
  task: Task;
  locations: Record<string, Location>;
  stopsDone: number;
  goTo: (locationId: string) => void;
  pallet: Pallet | undefined;
  skus: Record<string, Sku>;
}) {
  const info = TASK_INFO[task.type];
  const place = (id: string | undefined) => {
    if (!id) return <span className="muted">–</span>;
    const loc = locations[id];
    return (
      <button type="button" className="loc" onClick={() => goTo(id)} title="Pokaż tę lokację na planie i w panelu">
        {id}
        {loc && <span className="muted"> ({PLACE_LABELS[loc.type]})</span>}
      </button>
    );
  };
  const picks = task.picks ?? [];
  const next = picks.find((p) => !p.done);
  return (
    <div className="task">
      <p>
        <span className="muted" title="Numer zadania w WMS – każda praca zlecona wózkowi ma swój numer, jak zlecenie.">
          Zadanie {task.id}
        </span>{' '}
        · <strong title={info?.about}>{info?.name ?? task.type}</strong>
      </p>
      {info && <p className="muted about">{info.about}</p>}
      {task.type === 'pick' ? (
        <>
          <p>
            Zamówienie {task.orderId}
            {task.aisle && <> · aleja {task.aisle}</>} · przystanki {stopsDone}/{picks.length}
          </p>
          {task.fromLocationId && <p>Paletę bierze z: {place(task.fromLocationId)}</p>}
          {next && <p>Następny przystanek: {place(next.locationId)}</p>}
          <p>Odstawi na: {task.toLocationId ? place(task.toLocationId) : <span className="muted">P&D – wybierze przy starcie</span>}</p>
          {task.legs && task.legs.length > 0 && <p className="muted">Dalej paleta jedzie przez: {task.legs.map((l) => l.aisle).join(' → ')} i na pole</p>}
        </>
      ) : (
        <>
          <p>Skąd: {place(task.fromLocationId)}</p>
          <p>Dokąd: {place(task.toLocationId)}</p>
        </>
      )}
      {pallet && <Cargo pallet={pallet} skus={skus} />}
    </div>
  );
}

/** Co jest na palecie: towar, liczba kartonów, data ważności (przy kompletacji – co już zebrano). */
function Cargo({ pallet, skus }: { pallet: Pallet; skus: Record<string, Sku> }) {
  const SHOW = 6;
  const lines = pallet.lines.filter((l) => l.cartons > 0);
  const total = lines.reduce((s, l) => s + l.cartons, 0);
  return (
    <div>
      <p>
        Na palecie <span className="muted mono">{pallet.id}</span>
        {lines.length === 0 ? <span className="muted"> – pusta (kompletator dopiero zbiera)</span> : <span className="muted"> – {total} kart.</span>}
      </p>
      {lines.length > 0 && (
        <ul className="cargo">
          {lines.slice(0, SHOW).map((l, i) => (
            <li key={`${l.skuId}-${l.batch}-${i}`}>
              {skus[l.skuId]?.name ?? l.skuId} <span className="muted">– {l.cartons} kart., ważne do {l.bestBefore}</span>
            </li>
          ))}
          {lines.length > SHOW && <li className="muted">i jeszcze {lines.length - SHOW} produktów</li>}
        </ul>
      )}
    </div>
  );
}

/** Operator zaznaczonego wózka: kto, tempo, stan; zmiana obsady – w „Ludziach” w tablecie. */
function OperatorLine({ v, workers }: { v: Equipment; workers: Worker[] }) {
  const openApp = useTabletStore((s) => s.openApp);
  if (workers.length === 0) return null;
  const op = v.operatorId ? workers.find((w) => w.id === v.operatorId) : undefined;
  return (
    <p className="operator">
      <span className="muted">Operator:</span>{' '}
      {op ? (
        <>
          <strong>{op.name}</strong>
          <span className="muted">
            {' '}
            · tempo {Math.round(tempoOn(op, PERMIT_FOR[v.type]) * 100)}%{op.employment === 'agency' ? ' · agencja' : ''}
            {op.state === 'break' ? ' · na przerwie' : op.leaving ? ' · kończy zmianę' : ''}
          </span>
        </>
      ) : (
        <span className="crew is-off">nikt – wózek stoi</span>
      )}{' '}
      <button type="button" className="link" onClick={() => openApp('people')}>
        zmień
      </button>
    </p>
  );
}
