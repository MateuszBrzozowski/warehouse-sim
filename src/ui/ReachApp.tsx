// Zakładka „Wózki RT” w tablecie (4.12): układ jak „Kompletacja” – po lewej aleje z pracą dla
// reach trucków (uzupełnienia, pilne, pełne palety), po prawej kolejka uzupełnień i karty RT.
// Zaznaczenie alej jest wspólne z „Kompletacją”: zaznaczasz aleje tam, przechodzisz tutaj i dajesz
// je RT. RT ma rodzaj pracy (uzupełnianie, pełne palety) i aleje; bez alej jeździ po całej hali.
// Rozlokowanie przydziela się w „Dokach” przy dostawie – tutaj tylko widać je na karcie.
// „Jedno zadanie” (5.12, gracz): wolny RT bierze jedną pozycję z zaznaczonej alei i wraca do swojej roboty.

import { useEffect, useState } from 'react';
import type { Equipment, ReplenishWork, Task } from '../sim/model/types';
import { coversWork, REPLENISH_WORK } from '../sim/systems/replenishManual';
import { formatClock } from '../sim/time';
import { AISLE_RT_LIMIT, AISLE_RT_MAX, aislesOf, describeAisles, groupAisles, PICK_SUBZONES } from '../sim/wms/pickZones';
import type { ReplenishItem } from '../sim/wms/replenishQueue';
import { tempoOn } from '../sim/worldgen/staff';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';
import { Count } from './Count';
import { cardId, FleetTally, tallyKind } from './FleetTally';
import { rtAislesText, rtSavedText } from './rtJob';
import './PickingApp.css';

const hhmm = (t: number) => formatClock(t).slice(0, 5);
const LIMIT_RT = Array.from({ length: AISLE_RT_MAX + 1 }, (_, i) => i);
const WORK_LABEL: Record<ReplenishWork, string> = { replenish: 'Uzupełnianie', fullPallet: 'Pełne palety' };
/** Rodzaj pozycji półki (uzupełnienie) – pole trasy ma swój znaczek „POLE”. */
const KIND_LABEL: Record<ReplenishItem['kind'], string> = { urgent: 'pilne', field: 'na pole', wave: 'pod falę', stock: 'na zapas' };
type QueueFilter = 'all' | 'shelf' | 'field';
const QUEUE_FILTERS: { id: QueueFilter; label: string; title: string }[] = [
  { id: 'all', label: 'wszystko', title: 'Cała kolejka w kolejności WMS' },
  { id: 'shelf', label: 'półka', title: 'Tylko uzupełnienia półek kompletacyjnych (pilne, pod falę, na zapas)' },
  { id: 'field', label: 'pole', title: 'Tylko pełne palety z rezerwy na pole trasy' },
];
const TASK_NAMES: Record<string, string> = { putaway: 'rozlokowuje', replenish: 'uzupełnia', fullPallet: 'wiezie pełną paletę', move: 'przenosi' };
const QUEUE_SHOWN = 60;

interface AisleStat {
  replenish: number;
  urgent: number;
  field: number;
  onTheWay: number;
}

/** Liczba w kolumnie alei: zero – blada kreska, reszta – pogrubiona w „pigułce” (pilne na czerwono). */
/** Robota RT, którą widać na karcie – w trakcie rozlokowania ta, do której wróci. */
const jobOf = (e: Equipment): { work: ReplenishWork[]; aisles: string[] } =>
  e.putawayAppointmentId && e.replenishSaved ? e.replenishSaved : { work: e.replenishWork ?? [], aisles: e.replenishAisles ?? [] };

export function ReachApp() {
  const snapshot = useSimStore((s) => s.snapshot);
  const world = useSimStore((s) => s.world);
  const vehicles = useSimStore((s) => s.vehicles);
  const tasks = useSimStore((s) => s.tasks);
  const appointments = useSimStore((s) => s.appointments);
  const setReplenishing = useSimStore((s) => s.setReplenishing);
  const setAisleLimits = useSimStore((s) => s.setAisleLimits);
  const replenishNow = useSimStore((s) => s.replenishNow);
  const bumpReplenish = useSimStore((s) => s.bumpReplenish);
  const holdReplenish = useSimStore((s) => s.holdReplenish);
  const setOneTask = useSimStore((s) => s.setOneTask);
  const followVehicle = useSelectionStore((s) => s.followVehicle);
  const selected = useTabletStore((s) => s.selectedAisles);
  const clickAisle = useTabletStore((s) => s.clickAisle);
  const markAisles = useTabletStore((s) => s.markAisles);
  const setSelectedAisles = useTabletStore((s) => s.setSelectedAisles);
  const setOpen = useTabletStore((s) => s.setOpen);
  const showDock = useTabletStore((s) => s.showDock);
  const focusAisle = useTabletStore((s) => s.focusAisle);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  useEffect(() => {
    if (!focusAisle) return;
    document.getElementById(`aisle-row-${focusAisle.aisle}`)?.scrollIntoView({ block: 'center' });
    useTabletStore.setState({ focusAisle: null });
  }, [focusAisle]);
  if (!snapshot || !world) return <p className="muted">Generowanie magazynu…</p>;

  const manual = !!snapshot.manual.replenish;
  const limits = snapshot.aisleLimits;
  const rtLim = (a: string) => limits[a]?.rt ?? AISLE_RT_LIMIT;
  const workers = new Map(snapshot.workers.map((w) => [w.id, w]));
  const rts = vehicles.filter((v) => v.type === 'reachTruck').sort((a, b) => (a.id < b.id ? -1 : 1));
  const staffed = rts.filter((e) => e.operatorId);
  const replenishers = staffed.filter((e) => e.replenishing);
  const selectedSet = new Set(selected);
  const taskById = new Map<string, Task>(tasks.map((t) => [t.id, t]));

  const queue = snapshot.replenishQueue;
  const waiting = queue.filter((i) => i.status === 'open');
  const onTheWay = queue.filter((i) => i.status === 'inProgress');
  const covered = (i: ReplenishItem) => !!i.preferredVehicleId || replenishers.some((e) => coversWork(e, i.type, i.aisle));
  const orphan = (i: ReplenishItem) => manual && i.status === 'open' && !i.held && !covered(i);
  const urgent = waiting.filter((i) => i.kind === 'urgent' && !i.held);
  const urgentOrphans = urgent.filter(orphan);
  const shelfWaiting = waiting.filter((i) => i.type === 'replenish');
  const fieldWaiting = waiting.filter((i) => i.type === 'fullPallet');
  const pass = (i: ReplenishItem) => queueFilter === 'all' || (queueFilter === 'shelf') === (i.type === 'replenish');
  // Czekające w kolejności WMS, pod nimi jadące.
  const shown = [...waiting.filter(pass), ...onTheWay.filter(pass)];

  const stats = new Map<string, AisleStat>();
  for (const i of queue) {
    if (!i.aisle) continue;
    const s = stats.get(i.aisle) ?? { replenish: 0, urgent: 0, field: 0, onTheWay: 0 };
    if (i.status === 'inProgress') s.onTheWay++;
    else if (!i.held) {
      if (i.type === 'fullPallet') s.field++;
      else s.replenish++;
      if (i.kind === 'urgent') s.urgent++;
    }
    stats.set(i.aisle, s);
  }
  const alarmAisles = new Set(urgentOrphans.map((i) => i.aisle).filter(Boolean) as string[]);

  // Kto ma aleję: RT przypisane wprost (z robotą) i KP – do porównania, kto tam jeszcze jeździ.
  const rtWho = new Map<string, Equipment[]>();
  for (const e of replenishers) for (const a of e.replenishAisles ?? []) rtWho.set(a, [...(rtWho.get(a) ?? []), e]);
  for (const e of staffed) if (e.oneTask) rtWho.set(e.oneTask.aisle, [...(rtWho.get(e.oneTask.aisle) ?? []), e]);
  const wholeHall = replenishers.filter((e) => (e.replenishAisles ?? []).length === 0);
  // Przypisani, ale teraz na rozlokowaniu (4.12, gracz): wrócą do tych alej po dostawie – pomarańczowo.
  const rtLater = new Map<string, Equipment[]>();
  for (const e of staffed) if (e.putawayAppointmentId && e.replenishSaved) for (const a of e.replenishSaved.aisles) rtLater.set(a, [...(rtLater.get(a) ?? []), e]);
  const kpCount = new Map<string, number>();
  for (const e of vehicles) if (e.type === 'orderPicker' && e.operatorId) for (const a of aislesOf(e)) kpCount.set(a, (kpCount.get(a) ?? 0) + 1);

  const visibleAisles = PICK_SUBZONES.flatMap((g) => groupAisles(g.id));

  const statusOf = (e: Equipment): { text: string; alarm: boolean } => {
    const t = e.taskId ? taskById.get(e.taskId) : undefined;
    const doing = t ? `${TASK_NAMES[t.type] ?? t.type}${t.toLocationId ? ` → ${t.toLocationId}` : ''}` : null;
    if (!e.operatorId) return { text: 'bez człowieka', alarm: false };
    // Koniec zmiany (4.12, gracz): dokańcza bieżącą paletę i zjeżdża, choć aleje i praca jeszcze wiszą.
    if (workers.get(e.operatorId)?.leaving) return { text: doing ? `koniec zmiany – dokańcza: ${doing}, potem zjeżdża na postój` : 'koniec zmiany – zjeżdża na postój', alarm: false };
    if (e.putawayAppointmentId) return { text: doing ?? (e.idleReason && e.idleReason !== 'brak pracy' ? `czeka: ${e.idleReason}` : 'czeka na paletę do rozlokowania'), alarm: false };
    if (doing) return { text: doing, alarm: false };
    if (e.oneTask) {
      const why = e.idleReason && e.idleReason !== 'brak pracy' ? ` – czeka: ${e.idleReason}` : ' – jedzie po paletę';
      return { text: `jedno zadanie w ${e.oneTask.aisle}${why}, potem wraca do swojej roboty`, alarm: false };
    }
    if (!e.replenishing) return { text: 'wolny – czeka na robotę', alarm: manual };
    const mine = waiting.some((i) => !i.held && coversWork(e, i.type, i.aisle));
    if (!mine) return { text: 'brak pracy w jego alejach – przerzuć go', alarm: true };
    return { text: e.idleReason && e.idleReason !== 'brak pracy' ? `czeka: ${e.idleReason}` : 'jedzie po następną paletę', alarm: false };
  };

  // „Jedno zadanie”: wolny RT i jedna zaznaczona aleja, w której czeka uzupełnienie albo pełna paleta.
  const oneTaskCheck = (e: Equipment): { ok: boolean; title: string } => {
    if (e.oneTask) return { ok: true, title: `Odwołaj jedno zadanie w ${e.oneTask.aisle} – wraca do swojej roboty` };
    if (!e.operatorId) return { ok: false, title: 'Bez człowieka' };
    if (e.putawayAppointmentId) return { ok: false, title: `Rozlokowuje dostawę ${e.putawayAppointmentId}` };
    if (e.taskId) return { ok: false, title: 'Ma zadanie – jedno zadanie daje się wolnemu RT' };
    if (selected.length !== 1) return { ok: false, title: 'Zaznacz jedną aleję – RT weźmie tam jedną paletę i wróci do swojej roboty' };
    const a = selected[0];
    if (e.replenishing && (e.replenishAisles ?? []).includes(a)) return { ok: false, title: `To jego aleja (${a})` };
    if (!waiting.some((i) => i.aisle === a && !i.held)) return { ok: false, title: `${a}: nic teraz nie czeka (uzupełnienie ani pełna paleta)` };
    if ((stats.get(a)?.onTheWay ?? 0) >= rtLim(a)) return { ok: false, title: `${a}: pracuje już RT (limit RT alei) – poczeka albo zrezygnuje` };
    return { ok: true, title: `Weź jedną paletę w ${a} (uzupełnienie albo pełną), potem wróć do swojej roboty. Jak nie weźmie w kilkanaście sekund – zrezygnuje i powie czemu.` };
  };

  const give = (e: Equipment) => {
    const job = jobOf(e);
    setReplenishing(e.id, [...job.aisles, ...selected.filter((a) => !job.aisles.includes(a))], job.work.length ? job.work : REPLENISH_WORK);
    setSelectedAisles([]);
  };
  const take = (e: Equipment) => {
    const job = jobOf(e);
    const left = job.aisles.filter((a) => !selectedSet.has(a));
    // Zabranie ostatniej alei nie robi z niego „całej hali” – zdejmuje robotę.
    if (left.length === 0) setReplenishing(e.id, [], []);
    else setReplenishing(e.id, left, job.work);
  };
  // „Odwołaj wszystkich” (4.12, gracz): bez zaznaczenia – każdy RT jak jego „Odwołaj”;
  // z zaznaczeniem – każdemu tylko zaznaczone aleje, jak „Zabierz” (RT na całą halę nie mają alej do zabrania).
  const recallTargets = rts.filter((e) => {
    const job = jobOf(e);
    return selected.length ? job.aisles.some((a) => selectedSet.has(a)) : job.work.length > 0 || job.aisles.length > 0 || !!e.putawayAppointmentId;
  });
  const recallAll = () => {
    const where = selected.length ? ` z alej ${describeAisles(selected)}` : ' z roboty';
    if (!window.confirm(`Odwołać ${recallTargets.length} RT${where}? Bieżącą paletę dokończą.`)) return;
    for (const e of recallTargets) {
      if (selected.length) take(e);
      else setReplenishing(e.id, [], []);
    }
    setSelectedAisles([]);
  };
  const toggleWork = (e: Equipment, w: ReplenishWork) => {
    const job = jobOf(e);
    const next = job.work.includes(w) ? job.work.filter((x) => x !== w) : [...job.work, w];
    // Wyłączenie pracy zostawia aleje (przydział nie ginie); bez pracy i bez alej = odwołanie.
    setReplenishing(e.id, job.aisles, next);
  };

  const queueRow = (i: ReplenishItem) => {
    const sku = i.skuId ? world.skus[i.skuId] : undefined;
    const late = i.cutoff !== null && i.cutoff < snapshot.time;
    const lost = orphan(i);
    return (
      <div key={i.taskId} className={`rt-queue-row repl-${i.kind}${i.held ? ' is-held' : ''}${lost && i.kind === 'urgent' ? ' is-alarm' : ''}`} onClick={() => i.aisle && setSelectedAisles([i.aisle])}>
        <div className="row rt-queue-main">
          <span className={`rt-type ${i.type === 'fullPallet' ? 'is-field' : 'is-shelf'}`} title={i.type === 'fullPallet' ? 'Pełna paleta z rezerwy prosto na pole trasy' : 'Uzupełnienie półki kompletacyjnej'}>
            {i.type === 'fullPallet' ? 'POLE' : 'PÓŁKA'}
          </span>
          <span className={`rt-kind${i.kind === 'urgent' ? ' warning-text' : ''}`}>{i.held ? 'wstrzymane' : i.bumped ? 'na początek' : i.type === 'fullPallet' ? 'dla trasy' : KIND_LABEL[i.kind]}</span>
          <strong>{i.aisle ?? '?'}</strong>
          <span className="one-line rt-sku" title={sku?.name ?? i.palletId ?? undefined}>{sku?.name ?? i.palletId}</span>
          {/* Trasa w stałej kolumnie z prawej, cała (5.12, gracz) – ucina się nazwa towaru. */}
          <span className={`rt-route${late ? ' warning-text' : ' muted'}`}>{i.routeId && i.cutoff !== null ? `${i.routeId} ${hhmm(i.cutoff)}` : ''}</span>
        </div>
        <div className="row one-line">
          <span className="muted one-line">
            {i.fromLocationId} → {i.type === 'fullPallet' ? `pole ${i.toLocationId ?? ''}` : i.toLocationId}
            {i.type === 'replenish' && ` · półka ${i.projected}/${i.min}`}
          </span>
          <span className="gap" />
          {i.status === 'inProgress' ? (
            <span className="muted">wiezie {i.assignedTo}</span>
          ) : (
            <span className="rt-queue-actions" onClick={(ev) => ev.stopPropagation()}>
              {lost && <span className="warning-text">nikt nie ma tej alei</span>}
              {i.preferredVehicleId && <span className="muted">następne: {i.preferredVehicleId}</span>}
              {!i.bumped && !i.held && (
                <button type="button" onClick={() => bumpReplenish(i.taskId)} title="Na samą górę kolejki – przed pilne">
                  ⇡
                </button>
              )}
              <button type="button" onClick={() => holdReplenish(i.taskId, !i.held)} title={i.held ? 'Wznów – wraca do kolejki' : 'Wstrzymaj – nikt jej nie weźmie, dopóki nie wznowisz'}>
                {i.held ? '▶' : '⏸'}
              </button>
              <select value="" title="Zrób teraz: wskazany wózek bierze tę pozycję jako następną (także RT bez tej alei)" onChange={(ev) => ev.target.value && replenishNow(i.taskId, ev.target.value)}>
                <option value="">Zrób teraz…</option>
                {staffed.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.id}
                  </option>
                ))}
              </select>
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="picking-app">
      <div className="picking-summary">
        <p className={`one-line${urgentOrphans.length ? ' warning-text' : ''}`}>
          Pracuje: {replenishers.length} z {staffed.length} RT na zmianie · czeka {waiting.length} · pilnych {urgent.length}
          {urgentOrphans.length > 0 && <> (bez RT: {urgentOrphans.length})</>} · w drodze {onTheWay.length}
        </p>
        <p className="one-line muted">
          {manual ? (
            <>Cała hala: {wholeHall.length ? wholeHall.map((e) => e.id).join(', ') : 'nikt'} · rozlokowanie przydzielasz w „Dokach”</>
          ) : (
            'Uzupełnianie prowadzi automat (debug) – przydział RT nie jest potrzebny.'
          )}
        </p>
      </div>

      <div className="picking-columns">
        <section className="picking-col">
          <div className="picking-toolbar">
            <span className="one-line">
              Zaznaczone: <strong>{selected.length}</strong>
              {selected.length > 0 && <span className="muted"> ({describeAisles(selected)})</span>}
            </span>
            <button type="button" disabled={selected.length === 0} onClick={() => setSelectedAisles([])}>
              Wyczyść
            </button>
            <label title="Limit RT: ile reach trucków naraz z uzupełnianiem i pełnymi paletami. Wszystkich wózków naraz w alei: limit KP + limit RT.">
              limit RT{' '}
              <select value="" disabled={selected.length === 0} onChange={(ev) => ev.target.value !== '' && setAisleLimits(selected, { rt: Number(ev.target.value) })}>
                <option value="">–</option>
                {LIMIT_RT.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="picking-scroll">
            {/* Nagłówek kolumn raz u góry – w wierszach same liczby (4.12, gracz: „półka 0 pilne 0 pole 0” zlewało się). */}
            <div className="aisle-row rt-aisle-row rt-cols">
              <span />
              <span>aleja</span>
              <span title="Uzupełnienia półek kompletacyjnych (pilne, pod falę, na zapas)">półka</span>
              <span title="W tym pilne: kompletator zastał pustą półkę, trasa czeka">pilne</span>
              <span title="Pełne palety z rezerwy prosto na pole trasy">pole</span>
              <span title="RT w drodze z pozycją z tej alei">w drodze</span>
              <span>reach trucki</span>
              <span title="Kompletatorzy przypisani do alei">KP</span>
              <span title="Limit RT alei">limit</span>
            </div>
            {PICK_SUBZONES.map((g) => {
              const aisles = groupAisles(g.id);
              const all = aisles.every((a) => selectedSet.has(a));
              const some = !all && aisles.some((a) => selectedSet.has(a));
              const sum = (k: keyof AisleStat) => aisles.reduce((s, a) => s + (stats.get(a)?.[k] ?? 0), 0);
              const gWho = new Set(aisles.flatMap((a) => [...(rtWho.get(a) ?? []), ...(rtLater.get(a) ?? [])]));
              return (
                <div key={g.id} className="aisle-group">
                  <label className="aisle-group-head rt-group-head">
                    <input
                      type="checkbox"
                      checked={all}
                      ref={(el) => {
                        if (el) el.indeterminate = some;
                      }}
                      onChange={() => markAisles(aisles, !all)}
                    />
                    <strong>{g.id}</strong>
                    <Count n={sum('replenish')} />
                    <Count n={sum('urgent')} urgent />
                    <Count n={sum('field')} />
                    <Count n={sum('onTheWay')} quiet />
                    <span className="muted one-line">
                      {describeAisles(aisles)} · RT {gWho.size}
                    </span>
                    <span />
                    <span />
                  </label>
                  {aisles.map((a) => {
                    const s = stats.get(a);
                    const here = rtWho.get(a) ?? [];
                    const later = rtLater.get(a) ?? [];
                    const alarm = alarmAisles.has(a);
                    const kp = kpCount.get(a) ?? 0;
                    const busy = !!s && s.replenish + s.field + s.onTheWay > 0;
                    return (
                      <div
                        key={a}
                        id={`aisle-row-${a}`}
                        className={`aisle-row rt-aisle-row${selectedSet.has(a) ? ' is-selected' : ''}${alarm ? ' is-alarm' : ''}${!busy ? ' is-empty' : ''}`}
                        onClick={(ev) => clickAisle(a, ev.shiftKey ? 'range' : ev.ctrlKey || ev.metaKey ? 'toggle' : 'only', visibleAisles)}
                        onMouseDown={(ev) => ev.shiftKey && ev.preventDefault()}
                      >
                        <input type="checkbox" checked={selectedSet.has(a)} readOnly tabIndex={-1} />
                        <strong className="aisle-id">{a}</strong>
                        <Count n={s?.replenish ?? 0} />
                        <Count n={s?.urgent ?? 0} urgent />
                        <Count n={s?.field ?? 0} />
                        <Count n={s?.onTheWay ?? 0} quiet />
                        <span className={`who one-line${alarm && !later.length ? ' warning-text' : ''}`}>
                          {here.length || later.length ? (
                            <>
                              {here.map((e) => (e.oneTask?.aisle === a ? `${e.id} (1 zad.)` : e.id)).join(', ')}
                              {here.length > 0 && later.length > 0 && ', '}
                              {later.length > 0 && (
                                <span className="rt-later" title={later.map((e) => `${e.id} rozlokowuje dostawę ${e.putawayAppointmentId} – wróci tutaj, jak skończy`).join(' · ')}>
                                  {later.map((e) => e.id).join(', ')}
                                </span>
                              )}
                            </>
                          ) : alarm ? (
                            'nikt – pilne czeka'
                          ) : wholeHall.length ? (
                            <span className="muted">cała hala</span>
                          ) : (
                            <span className="muted">nikt</span>
                          )}
                        </span>
                        <span className={`rt-count${kp ? '' : ' is-zero'}`}>{kp || '–'}</span>
                        <span className="limit" onClick={(ev) => ev.stopPropagation()} title="Limit RT alei – ile reach trucków naraz z uzupełnianiem i pełnymi paletami">
                          <select value={rtLim(a)} onChange={(ev) => setAisleLimits([a], { rt: Number(ev.target.value) })}>
                            {LIMIT_RT.map((n) => (
                              <option key={n} value={n}>
                                {n}
                              </option>
                            ))}
                          </select>
                        </span>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </section>

        <section className="picking-col">
          <div className="topup-box">
            <div className="topup-head rt-queue-head">
              <strong className="one-line">
                Kolejka: półka {shelfWaiting.length}
                {urgent.length > 0 && <span className="warning-text"> (pilne {urgent.length})</span>} · pole {fieldWaiting.length}
              </strong>
              <span className="gap" />
              {QUEUE_FILTERS.map((f) => (
                <button key={f.id} type="button" aria-pressed={queueFilter === f.id} className={queueFilter === f.id ? 'is-active' : undefined} title={f.title} onClick={() => setQueueFilter(f.id)}>
                  {f.label}
                </button>
              ))}
            </div>
            <div className="rt-queue-list">
              {shown.length === 0 && (
                <p className="muted">
                  {queueFilter === 'field'
                    ? 'Nie czeka żadna pełna paleta na pole.'
                    : 'Nie czeka żadne uzupełnienie półki – pojawią się, gdy na półce zostanie mało towaru (z tym, co zabiorą puszczone fale).'}
                </p>
              )}
              {shown.slice(0, QUEUE_SHOWN).map(queueRow)}
              {shown.length > QUEUE_SHOWN && <p className="muted">…i {shown.length - QUEUE_SHOWN} więcej.</p>}
            </div>
          </div>
          <div className="picking-toolbar is-sub">
            <span className="muted one-line">
              {selected.length ? `W zaznaczonych alejach: ${recallTargets.length} RT` : `Z robotą: ${recallTargets.length} RT`}
            </span>
            <button
              type="button"
              disabled={recallTargets.length === 0}
              onClick={recallAll}
              title="Bez zaznaczenia: odwołuje wszystkie RT z roboty (jak „Odwołaj” na każdej karcie). Z zaznaczonymi alejami: zabiera je każdemu RT, który je ma (inne aleje zostają). Bieżącą paletę dokończą."
            >
              {selected.length ? 'Odwołaj wszystkich z zaznaczonych' : 'Odwołaj wszystkich'}
            </button>
          </div>
          <FleetTally items={rts.filter((e) => e.operatorId).map((e) => ({ id: e.id, kind: tallyKind(!!e.taskId, statusOf(e)) }))} />
          <div className="picking-scroll">
            {rts.map((e) => {
              const w = e.operatorId ? workers.get(e.operatorId) : undefined;
              const tempo = w ? Math.round(tempoOn(w, 'RT') * 100) : null;
              const job = jobOf(e);
              const st = statusOf(e);
              const appt = e.putawayAppointmentId ? appointments.find((x) => x.id === e.putawayAppointmentId) : undefined;
              const canGive = !!e.operatorId && selected.some((a) => !job.aisles.includes(a));
              const canTake = selected.some((a) => job.aisles.includes(a));
              const hasJob = job.work.length > 0 || job.aisles.length > 0 || !!e.putawayAppointmentId;
              const one = oneTaskCheck(e);
              return (
                <div key={e.id} id={cardId(e.id)} className={`kp-card${w?.leaving ? ' is-leaving' : st.alarm ? ' is-alarm' : e.replenishing || e.putawayAppointmentId ? ' is-working' : ''}`}>
                  <div className="row one-line">
                    <strong>{e.id}</strong>
                    <span className="one-line">{w ? w.name : <span className="muted">bez człowieka</span>}</span>
                    <span className="gap" />
                    {tempo !== null && (
                      <span className={tempo < 85 ? 'warning-text' : 'muted'} title="Tempo na reach trucku (wprawa)">
                        wprawa {tempo}%
                      </span>
                    )}
                  </div>
                  {e.putawayAppointmentId && (
                    <div className="row one-line">
                      <span>rozlokowanie {e.putawayAppointmentId}</span>
                      {appt?.dockId && (
                        <button type="button" className="link-btn" onClick={() => showDock(appt.dockId!)} title="Otwórz „Doki” na tej dostawie">
                          {appt.dockId} ↗
                        </button>
                      )}
                      <span className="muted one-line">{rtSavedText(e) ? '· potem wraca:' : ''}</span>
                    </div>
                  )}
                  <div className="row one-line">
                    {REPLENISH_WORK.map((wk) => {
                      const on = job.work.includes(wk);
                      return (
                        <button
                          key={wk}
                          type="button"
                          disabled={!e.operatorId || !manual}
                          aria-pressed={on}
                          className={on ? 'is-active' : undefined}
                          onClick={() => toggleWork(e, wk)}
                          title={on ? `Wyłącz: ${WORK_LABEL[wk].toLowerCase()}` : `Włącz: ${WORK_LABEL[wk].toLowerCase()}`}
                        >
                          {on ? '✓ ' : ''}
                          {WORK_LABEL[wk]}
                        </button>
                      );
                    })}
                    <span className="muted one-line">
                      {job.work.length || job.aisles.length ? (
                        <>
                          <span className={w?.leaving ? 'leaving-aisles' : undefined}>{rtAislesText(job.aisles)}</span>
                          {w?.leaving && ' – zdejmowane z końcem zmiany'}
                        </>
                      ) : (
                        'bez roboty'
                      )}
                    </span>
                  </div>
                  <div className={`row one-line${w?.leaving ? ' leaving-text' : st.alarm ? ' warning-text' : ' muted'}`}>{st.text}</div>
                  <div className="kp-actions">
                    <button type="button" disabled={!canGive || !manual} onClick={() => give(e)} title="Przypisz mu zaznaczone aleje (bez rodzaju pracy włącza oba)">
                      Przypisz
                    </button>
                    <button type="button" disabled={!canTake} onClick={() => {
                        take(e);
                        setSelectedAisles([]);
                      }} title="Zabierz mu zaznaczone aleje (inne zostają); bieżącą paletę dokończy">
                      Zabierz
                    </button>
                    <button
                      type="button"
                      aria-disabled={!one.ok}
                      className={e.oneTask ? 'is-active' : !one.ok ? 'is-off' : undefined}
                      onClick={() => {
                        if (!one.ok) {
                          useSimStore.setState({ notice: { id: Date.now(), level: 'error', text: `${e.id}: ${one.title}.` } });
                          return;
                        }
                        setOneTask(e.id, e.oneTask ? null : selected[0]);
                        if (!e.oneTask) setSelectedAisles([]);
                      }}
                      title={one.title}
                    >
                      Jedno zadanie
                    </button>
                    <button type="button" disabled={job.aisles.length === 0} onClick={() => setSelectedAisles(job.aisles)} title="Zaznacz na liście aleje tego RT">
                      Zaznacz przypisane
                    </button>
                    <button
                      type="button"
                      disabled={!hasJob}
                      onClick={() => {
                        setReplenishing(e.id, [], []);
                        setSelectedAisles([]);
                      }}
                      title={e.putawayAppointmentId && e.replenishSaved ? 'Odwołaj z rozlokowania: dokończy paletę i wróci do swojej roboty' : 'Odwołaj z roboty: dokończy bieżącą paletę i zjedzie na postój'}
                    >
                      Odwołaj
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        followVehicle(e.id);
                        setOpen(false);
                      }}
                      title="Zamknij tablet i jedź kamerą za wózkiem"
                    >
                      📍
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
