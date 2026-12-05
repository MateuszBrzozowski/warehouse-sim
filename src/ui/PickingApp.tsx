// Aplikacja „Kompletacja” w tablecie (4.12, zasady „aleje zamiast podstref”): po lewej aleje
// pod grupami (praca, P&D, kto przypisany; czerwona – praca bez nikogo), po prawej kompletatorzy
// (wprawa, suma pracy, aleje). Aleje zaznacza się kliknięciem (Ctrl – kilka, Shift – zakres, nagłówek – grupa),
// a kompletatorowi daje „Przypisz” / zabiera „Zabierz”. „Jedno zadanie” (5.12, gracz) wysyła wolnego KP
// po jedną część palety do zaznaczonej alei – potem sam wraca do swoich.

import { useEffect } from 'react';
import type { Equipment, Task } from '../sim/model/types';
import { formatClock } from '../sim/time';
import { coversWork } from '../sim/systems/replenishManual';
import { AISLE_KP_MAX, AISLE_PICKER_LIMIT, aislesOf, describeAisles, groupAisles, groupOfAisle, legWorkSeconds, PICK_SUBZONES } from '../sim/wms/pickZones';
import { tempoOn } from '../sim/worldgen/staff';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { type AisleSort, type KpSort, useTabletStore } from '../store/tabletStore';
import { Count } from './Count';
import { cardId, FleetTally, tallyKind } from './FleetTally';
import { handoverIdsByAisle } from './handovers';
import './PickingApp.css';

const AISLE_SORTS: { id: AisleSort; label: string; title: string }[] = [
  { id: 'hall', label: 'kolejność', title: 'W kolejności hali.' },
  { id: 'work', label: 'czas', title: 'Najwięcej pracy (czasu) na górze.' },
  { id: 'pallets', label: 'palety', title: 'Najwięcej palet na górze.' },
  { id: 'stops', label: 'przystanki', title: 'Najwięcej przystanków na górze.' },
];

const LIMIT_KP = Array.from({ length: AISLE_KP_MAX + 1 }, (_, i) => i);

const SORTS: { id: KpSort; label: string; title: string }[] = [
  { id: 'id', label: 'numer', title: 'Po numerze wózka.' },
  { id: 'skill', label: 'wprawa', title: 'Najwprawniejsi na górze.' },
  { id: 'work', label: 'praca', title: 'Najmniej pracy na górze – komu dołożyć alej.' },
];

const hhmm = (t: number) => formatClock(t).slice(0, 5);
const minutes = (s: number) => {
  const m = Math.round(s / 60);
  return m < 90 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
};

interface AisleStat {
  /** Części palet, które KP może wziąć w tej alei teraz. */
  now: number;
  /** Części palet z łańcucha, które dopiero przyjdą z wcześniejszych alej. */
  coming: number;
  stops: number;
  /** Praca z mierzonym tempem grupy (s). */
  work: number;
}

export function PickingApp() {
  const snapshot = useSimStore((s) => s.snapshot);
  const world = useSimStore((s) => s.world);
  const vehicles = useSimStore((s) => s.vehicles);
  const tasks = useSimStore((s) => s.tasks);
  const routes = useSimStore((s) => s.routes);
  const orders = useSimStore((s) => s.orders);
  const setPickZone = useSimStore((s) => s.setPickZone);
  const setOneTask = useSimStore((s) => s.setOneTask);
  const setAisleLimits = useSimStore((s) => s.setAisleLimits);
  const followVehicle = useSelectionStore((s) => s.followVehicle);
  const selected = useTabletStore((s) => s.selectedAisles);
  const clickAisle = useTabletStore((s) => s.clickAisle);
  const markAisles = useTabletStore((s) => s.markAisles);
  const setSelectedAisles = useTabletStore((s) => s.setSelectedAisles);
  const setOpen = useTabletStore((s) => s.setOpen);
  const kpSort = useTabletStore((s) => s.kpSort);
  const kpOrder = useTabletStore((s) => s.kpOrder);
  const sortKps = useTabletStore((s) => s.sortKps);
  const kpFlipped = useTabletStore((s) => s.kpFlipped);
  const aisleFlipped = useTabletStore((s) => s.aisleFlipped);
  const aisleSort = useTabletStore((s) => s.aisleSort);
  const aisleOrder = useTabletStore((s) => s.aisleOrder);
  const sortAisles = useTabletStore((s) => s.sortAisles);
  const focusAisle = useTabletStore((s) => s.focusAisle);
  // Klik w aleję na mapie: przewiń listę do niej (po animacji otwarcia już stoi na miejscu).
  useEffect(() => {
    if (!focusAisle) return;
    document.getElementById(`aisle-row-${focusAisle.aisle}`)?.scrollIntoView({ block: 'center' });
    useTabletStore.setState({ focusAisle: null });
  }, [focusAisle]);
  if (!snapshot || !world) return <p className="muted">Generowanie magazynu…</p>;

  const forecast = snapshot.pickForecast;
  const limits = snapshot.aisleLimits;
  const kpLim = (a: string) => limits[a]?.kp ?? AISLE_PICKER_LIMIT;
  const workers = new Map(snapshot.workers.map((w) => [w.id, w]));
  const kps = vehicles.filter((v) => v.type === 'orderPicker').sort((a, b) => (a.id < b.id ? -1 : 1));
  const staffed = kps.filter((e) => e.operatorId);
  const selectedSet = new Set(selected);

  // Praca w alejach: części palet (także dalsze części w łańcuchu), z tempem grupy.
  const stats = new Map<string, AisleStat>();
  const add = (aisle: string, picks: NonNullable<Task['picks']>, started: boolean, coming: boolean) => {
    const g = groupOfAisle(aisle);
    if (!g) return;
    const s = stats.get(aisle) ?? { now: 0, coming: 0, stops: 0, work: 0 };
    if (coming) s.coming++;
    else s.now++;
    s.stops += picks.filter((p) => !p.done).length;
    s.work += legWorkSeconds(picks, started) * (forecast.subzones[g]?.pace ?? 1);
    stats.set(aisle, s);
  };
  const routeById = new Map(routes.map((r) => [r.id, r]));
  const routeIdOfOrder = new Map(orders.map((o) => [o.id, o.routeId]));
  const taskById = new Map<string, Task>();
  // Aleje z paletą do wzięcia od razu i te, w których palety stoją, bo trasa wstrzymana (jak w WMS).
  const takeNow = new Set<string>();
  const heldNow = new Set<string>();
  for (const t of tasks) {
    if (t.type !== 'pick' || t.status === 'done' || t.status === 'cancelled') continue;
    taskById.set(t.id, t);
    if (t.status === 'open' && t.aisle) {
      const rid = t.orderId ? routeIdOfOrder.get(t.orderId) : undefined;
      if (!t.palletId && rid && routeById.get(rid)?.paused) heldNow.add(t.aisle);
      else takeNow.add(t.aisle);
    }
    if (t.aisle) add(t.aisle, t.picks ?? [], t.status === 'inProgress', false);
    for (const leg of t.legs ?? []) add(leg.aisle, leg.picks, false, true);
  }
  // Dobrania (kompletator zastał pustą półkę, towar już jest): idą w alei przed resztą.
  const topUps = tasks.filter((t) => t.type === 'pick' && t.topUp && t.status === 'open').sort((a, b) => b.priority - a.priority);

  // Kto ma aleję (tylko wózki z człowiekiem pracują).
  const who = new Map<string, Equipment[]>();
  for (const e of staffed)
    for (const a of e.oneTask ? [...aislesOf(e), e.oneTask.aisle] : aislesOf(e)) {
      const list = who.get(a);
      if (list) list.push(e);
      else who.set(a, [e]);
    }
  // Nazwa KP w alei – na „jedno zadanie” z dopiskiem.
  const whoName = (e: Equipment, a: string) => (e.oneTask?.aisle === a ? `${e.id} (1 zad.)` : e.id);
  const nobody = PICK_SUBZONES.flatMap((g) => groupAisles(g.id)).filter((a) => (stats.get(a)?.work ?? 0) > 0 && !who.get(a)?.length);

  // Reach trucki przy alejach (zakładka „Wózki RT”): kto ją ma i czy czeka tam pilne uzupełnienie bez RT.
  const rtStaffed = vehicles.filter((v) => v.type === 'reachTruck' && v.operatorId && v.replenishing);
  const rtWho = new Map<string, Equipment[]>();
  for (const e of rtStaffed) for (const a of e.replenishAisles ?? []) rtWho.set(a, [...(rtWho.get(a) ?? []), e]);
  const rtWhole = rtStaffed.filter((e) => (e.replenishAisles ?? []).length === 0);
  const manualRt = !!snapshot.manual.replenish;
  const urgentHere = new Map<string, number>();
  const rtAlarm = new Set<string>();
  for (const i of snapshot.replenishQueue) {
    if (i.status !== 'open' || i.held || i.kind !== 'urgent' || !i.aisle) continue;
    urgentHere.set(i.aisle, (urgentHere.get(i.aisle) ?? 0) + 1);
    if (manualRt && !i.preferredVehicleId && !rtStaffed.some((e) => coversWork(e, i.type, i.aisle))) rtAlarm.add(i.aisle);
  }
  const rtTitle = (a: string) => {
    const who = rtWho.get(a)?.map((e) => e.id) ?? [];
    const u = urgentHere.get(a) ?? 0;
    return `Reach trucki: ${who.length ? who.join(', ') : rtWhole.length ? `cała hala (${rtWhole.map((e) => e.id).join(', ')})` : 'nikt'}${u ? ` · pilne uzupełnienia: ${u}${rtAlarm.has(a) ? ' – nikt ich nie weźmie' : ''}` : ''}. Przydział w zakładce „Wózki RT”.`;
  };

  const pdIds = handoverIdsByAisle(world.layout, world.locations);
  const pdOf = (a: string) => (pdIds.get(a) ?? []).map((id) => world.locations[id]).filter(Boolean);

  // Suma pracy kompletatora: praca jego alej dzielona między przypisanych do nich.
  const workOf = (e: Equipment) => aislesOf(e).reduce((s, a) => s + (stats.get(a)?.work ?? 0) / Math.max(1, who.get(a)?.length ?? 1), 0);

  const statusOf = (e: Equipment): { text: string; alarm: boolean } => {
    const t = e.taskId ? taskById.get(e.taskId) : undefined;
    const rid = t?.orderId ? routeIdOfOrder.get(t.orderId) : undefined;
    const r = rid ? routeById.get(rid) : undefined;
    const aisles = aislesOf(e);
    // Koniec zmiany (4.12, gracz): z alejami i zadaniem wyglądał, jakby dalej pracował, a jechał na postój.
    const leaving = e.operatorId ? workers.get(e.operatorId)?.leaving : false;
    if (leaving)
      return { text: t ? `koniec zmiany – dokańcza paletę${t.aisle ? ` w ${t.aisle}` : ''}, potem zjeżdża na postój` : 'koniec zmiany – zjeżdża na postój', alarm: false };
    if (t) return { text: `${t.topUp ? 'dobranie' : 'kompletuje'}${t.aisle ? ` w ${t.aisle}` : ''}${r ? ` – trasa ${r.id}, cut-off ${hhmm(r.cutoff)}` : ''}`, alarm: false };
    if (!e.operatorId) return { text: 'bez człowieka', alarm: false };
    // Bez zadania – zawsze mówimy, czemu stoi (4.12, gracz: „jedzie po następną paletę”, a stał na postoju).
    const op = workers.get(e.operatorId);
    if (op?.state === 'break') return { text: op.breakUntil ? `przerwa do ${hhmm(op.breakUntil)}` : 'idzie na przerwę', alarm: false };
    if (op?.leaving) return { text: 'kończy zmianę', alarm: false };
    if (op && op.pendingStation !== undefined) return { text: 'przesiada się na inne stanowisko', alarm: false };
    if (e.oneTask) {
      const why = e.idleReason && e.idleReason !== 'brak pracy' ? ` – czeka: ${e.idleReason}` : '';
      return { text: `jedno zadanie w ${e.oneTask.aisle}${why || ' – jedzie po paletę'}, potem wraca do swoich alej`, alarm: false };
    }
    if (aisles.length === 0) return { text: 'stoi – nie ma alej, daj mu aleje', alarm: true };
    // Przyczyna od dyspozytora WMS (np. pełne P&D następnej alei albo komplet KP w alei).
    if (e.idleReason && e.idleReason !== 'brak pracy') return { text: `stoi – ${e.idleReason}`, alarm: true };
    const ready = aisles.filter((a) => takeNow.has(a));
    if (ready.length) return { text: `jedzie po paletę do ${describeAisles(ready)}`, alarm: false };
    const coming = aisles.reduce((s, a) => s + (stats.get(a)?.coming ?? 0), 0);
    const held = aisles.filter((a) => heldNow.has(a));
    if (held.length) return { text: `stoi – palety w ${describeAisles(held)} wstrzymane (trasa wstrzymana)`, alarm: true };
    if (coming) return { text: `stoi – w jego alejach nic teraz, dopłynie ${coming} pal. z wcześniejszych alej`, alarm: true };
    return { text: 'stoi – brak pracy w jego alejach, przerzuć go', alarm: true };
  };

  // „+ zaznaczone”: dokłada aleje, których nie ma, pomijając pełne (limit KP alei).
  const giveSelected = (e: Equipment) => {
    const mine = aislesOf(e);
    const missing = selected.filter((a) => !mine.includes(a));
    const full = missing.filter((a) => (who.get(a)?.length ?? 0) >= kpLim(a));
    for (const a of missing) if (!full.includes(a)) setPickZone(e.id, a);
    // Po przypisaniu zaznaczenie się czyści (4.12, gracz): zwykle wybiera się aleje dla jednego KP i szuka dalej.
    setSelectedAisles([]);
    if (full.length) useSimStore.setState({ notice: { id: Date.now(), level: 'error', text: `${e.id}: pominięte ${describeAisles(full)} – komplet KP (limit alei).` } });
  };
  // „Jedno zadanie”: tylko wolny KP i jedna zaznaczona aleja, nie jego. Podpowiedź mówi od razu, czy jest tam praca do wzięcia.
  const oneTaskCheck = (e: Equipment): { ok: boolean; title: string } => {
    if (e.oneTask) return { ok: true, title: `Odwołaj jedno zadanie w ${e.oneTask.aisle} – wraca do swoich alej` };
    if (!e.operatorId) return { ok: false, title: 'Bez człowieka' };
    if (e.taskId) return { ok: false, title: 'Ma zadanie – jedno zadanie daje się wolnemu KP' };
    if (selected.length !== 1) return { ok: false, title: 'Zaznacz jedną aleję – KP weźmie tam jedną część palety i wróci do swoich alej' };
    const a = selected[0];
    if (aislesOf(e).includes(a)) return { ok: false, title: `To jego aleja (${a})` };
    if ((who.get(a)?.length ?? 0) >= kpLim(a)) return { ok: false, title: `${a}: komplet KP (limit alei)` };
    if (!takeNow.has(a)) return { ok: false, title: heldNow.has(a) ? `${a}: palety wstrzymane (trasa wstrzymana)` : `${a}: nic teraz nie czeka do wzięcia` };
    return { ok: true, title: `Weź jedną część palety w ${a}, potem wróć do swoich alej. Jak nie weźmie w kilkanaście sekund – zrezygnuje i powie czemu.` };
  };
  const takeSelected = (e: Equipment) => {
    for (const a of selected) if (aislesOf(e).includes(a)) setPickZone(e.id, a);
  };
  // „Odwołaj wszystkich” (4.12, gracz): bez zaznaczenia – wszystkich ze wszystkich alej;
  // z zaznaczeniem – każdemu tylko zaznaczone aleje (inne zostają). Bieżącą część palety dokończą.
  const recallTargets = kps.filter((e) => (selected.length ? aislesOf(e).some((a) => selectedSet.has(a)) : aislesOf(e).length > 0));
  const recallAll = () => {
    const where = selected.length ? ` z alej ${describeAisles(selected)}` : ' ze wszystkich alej';
    if (!window.confirm(`Odwołać ${recallTargets.length} KP${where}? Bieżącą część palety dokończą.`)) return;
    for (const e of recallTargets) {
      if (selected.length) takeSelected(e);
      else setPickZone(e.id, null);
    }
    setSelectedAisles([]);
  };

  const working = staffed.filter((e) => aislesOf(e).length > 0).length;

  // Sortowanie: kolejność zapamiętana przy kliknięciu (praca zmienia się co chwilę – karty nie skaczą).
  const tempoOf = (e: Equipment) => {
    const w = e.operatorId ? workers.get(e.operatorId) : undefined;
    return w ? tempoOn(w, 'KP') : -1;
  };
  // Drugi klik w ten sam przycisk odwraca kierunek; wózki bez człowieka zawsze na końcu.
  const sortedIds = (by: KpSort, flipped: boolean): string[] => {
    const list = kps.filter((e) => e.operatorId);
    if (by === 'skill') list.sort((a, b) => tempoOf(b) - tempoOf(a));
    else if (by === 'work') list.sort((a, b) => workOf(a) - workOf(b));
    if (flipped) list.reverse();
    return list.concat(kps.filter((e) => !e.operatorId)).map((e) => e.id);
  };
  // Sortowanie alej w grupach, grupy według sumy – też zamrożone przy kliknięciu.
  const metric = (by: AisleSort, a: string) => {
    const s = stats.get(a);
    return !s ? 0 : by === 'work' ? s.work : by === 'pallets' ? s.now + s.coming : by === 'stops' ? s.stops : 0;
  };
  const sortedAisleIds = (by: AisleSort, flipped: boolean): string[] => {
    const groups = PICK_SUBZONES.map((g) => ({ g, aisles: [...groupAisles(g.id)] }));
    if (by !== 'hall') {
      const total = (x: (typeof groups)[number]) => x.aisles.reduce((s, a) => s + metric(by, a), 0);
      for (const x of groups) x.aisles.sort((a, b) => metric(by, b) - metric(by, a));
      groups.sort((x, y) => total(y) - total(x));
    }
    const out = groups.flatMap((x) => x.aisles);
    return flipped ? out.reverse() : out;
  };
  const aisleRank = new Map(aisleOrder.map((id, i) => [id, i]));
  const byRank = (a: string, b: string) => (aisleRank.get(a) ?? 1e9) - (aisleRank.get(b) ?? 1e9);
  const plain = aisleSort === 'hall' && !aisleFlipped;
  const groupView = PICK_SUBZONES.map((g) => ({ g, aisles: plain ? groupAisles(g.id) : [...groupAisles(g.id)].sort(byRank) }));
  if (!plain) groupView.sort((x, y) => byRank(x.aisles[0], y.aisles[0]));
  const visibleAisles = groupView.flatMap((x) => x.aisles);

  const rank = new Map(kpOrder.map((id, i) => [id, i]));
  const ordered = kpSort === 'id' && !kpFlipped ? kps : [...kps].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9) || (a.id < b.id ? -1 : 1));

  return (
    <div className="picking-app">
      <div className="picking-summary">
        <p className={`one-line${forecast.needed > working ? ' warning-text' : ''}`}>
          Kompletuje: {working} z {staffed.length} KP na zmianie · potrzeba {forecast.needed} KP
          {forecast.lost > 0 && <span className="warning-text"> · {forecast.lost} {forecast.lost === 1 ? 'trasa nie zdąży' : 'tras nie zdąży'} nawet z kompletem</span>}
          {forecast.finishAt !== null && <> · puszczone trasy skończą ok. {hhmm(forecast.finishAt)}</>}
        </p>
        <p className={`one-line${nobody.length ? ' warning-text' : ' muted'}`} title={nobody.length ? describeAisles(nobody) : undefined}>
          Bez nikogo: {nobody.length} {nobody.length === 1 ? 'aleja' : nobody.length > 1 && nobody.length < 5 ? 'aleje' : 'alej'}
          {nobody.length > 0 && <> ({describeAisles(nobody)})</>}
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
            <span className="muted">Sortuj:</span>
            {AISLE_SORTS.map((o) => (
              <button
                key={o.id}
                type="button"
                aria-pressed={aisleSort === o.id}
                className={aisleSort === o.id ? 'is-active' : undefined}
                title={`${o.title} Aleje układają się w grupach, grupy według sumy. Drugi klik odwraca kierunek. Kolejność ustala się przy kliknięciu.`}
                onClick={() => {
                  const flip = aisleSort === o.id ? !aisleFlipped : false;
                  sortAisles(o.id, sortedAisleIds(o.id, flip), flip);
                }}
              >
                {o.label}
                {aisleSort === o.id && (aisleFlipped ? ' ▲' : ' ▼')}
              </button>
            ))}
          </div>
          {/* Limity hurtem – pasek stoi zawsze, bez zaznaczenia wyszarzony. */}
          <div className="picking-toolbar is-sub">
            <span className="muted">Zaznaczonym ustaw:</span>
            <label title="Limit KP: ilu kompletatorów może mieć aleję. Aleje z większą liczbą przypisanych zostaną pominięte.">
              limit KP{' '}
              <select value="" disabled={selected.length === 0} onChange={(ev) => ev.target.value !== '' && setAisleLimits(selected, { kp: Number(ev.target.value) })}>
                <option value="">–</option>
                {LIMIT_KP.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <span className="muted one-line">domyślnie KP {AISLE_PICKER_LIMIT}; limit RT – w „Wózkach RT”</span>
          </div>
          <div className="picking-scroll">
            {/* Nagłówek kolumn raz u góry – w wierszach same liczby, jak w „Wózkach RT” (4.12, gracz: ciąg tekstu się zlewał). */}
            <div className="aisle-row pk-aisle-row pk-cols">
              <span />
              <span>aleja</span>
              <span title="Części palet, które KP może wziąć w tej alei teraz">teraz</span>
              <span title="Części palet z łańcucha, które dopiero przyjdą z wcześniejszych alej">dopłynie</span>
              <span title="Przystanki przy półkach (teraz i to, co dopłynie)">przyst.</span>
              <span title="Praca jednego KP z mierzonym tempem grupy (teraz i to, co dopłynie)">praca</span>
              <span title="Palety na P&D przy wjeździe do alei / miejsc na P&D">P&D</span>
              <span>kompletatorzy</span>
              <span title="Przypisanych KP / limit KP alei">KP / limit</span>
              <span title="Reach trucki przy alei">RT</span>
            </div>
            {groupView.map(({ g, aisles }) => {
              const all = aisles.every((a) => selectedSet.has(a));
              const some = !all && aisles.some((a) => selectedSet.has(a));
              const sum = (k: keyof AisleStat) => aisles.reduce((s, a) => s + (stats.get(a)?.[k] ?? 0), 0);
              const gWork = sum('work');
              const gWho = new Set(aisles.flatMap((a) => who.get(a) ?? []));
              const f = forecast.subzones[g.id];
              const short = gWork > 0 && gWho.size < (f?.suggested ?? 0);
              return (
                <div key={g.id} className="aisle-group">
                  <label className="aisle-group-head pk-group-head">
                    <input
                      type="checkbox"
                      checked={all}
                      ref={(el) => {
                        if (el) el.indeterminate = some;
                      }}
                      onChange={() => markAisles(aisles, !all)}
                    />
                    <strong>{g.id}</strong>
                    <Count n={sum('now')} />
                    <Count n={sum('coming')} quiet />
                    <Count n={sum('stops')} quiet />
                    <span className={`pk-time${gWork > 0 ? '' : ' is-zero'}`}>{gWork > 0 ? minutes(gWork) : '–'}</span>
                    <span />
                    <span className="muted one-line">{describeAisles(aisles)}</span>
                    <span className={`pk-kp${short ? ' warning-text' : ''}`} title="KP z aleją w grupie / ilu przydałoby się przy najlepszym rozstawieniu">
                      {gWho.size}/{f?.suggested ?? 0}
                    </span>
                    <span />
                  </label>
                  {aisles.map((a) => {
                    const s = stats.get(a);
                    const here = who.get(a) ?? [];
                    const alarm = !!s && s.work > 0 && here.length === 0;
                    const pd = pdOf(a);
                    const pdUsed = pd.filter((l) => l.palletIds.length > 0).length;
                    return (
                      <div
                        key={a}
                        id={`aisle-row-${a}`}
                        className={`aisle-row pk-aisle-row${selectedSet.has(a) ? ' is-selected' : ''}${alarm ? ' is-alarm' : ''}${!s ? ' is-empty' : ''}`}
                        onClick={(ev) => clickAisle(a, ev.shiftKey ? 'range' : ev.ctrlKey || ev.metaKey ? 'toggle' : 'only', visibleAisles)}
                        onMouseDown={(ev) => ev.shiftKey && ev.preventDefault()}
                      >
                        <input type="checkbox" checked={selectedSet.has(a)} readOnly tabIndex={-1} />
                        <strong className="aisle-id">{a}</strong>
                        <Count n={s?.now ?? 0} />
                        <Count n={s?.coming ?? 0} quiet />
                        <Count n={s?.stops ?? 0} quiet />
                        <span className={`pk-time${s?.work ? '' : ' is-zero'}`}>{s?.work ? minutes(s.work) : '–'}</span>
                        <span
                          className={`pk-pd${!pd.length || !pdUsed ? ' is-zero' : pdUsed === pd.length ? ' warning-text' : ''}`}
                          title="Palety na P&D przy wjeździe do alei / miejsc na P&D"
                        >
                          {pd.length ? `${pdUsed}/${pd.length}` : '–'}
                        </span>
                        <span className={`who one-line${alarm ? ' warning-text' : here.length ? '' : ' muted'}`}>
                          {here.length ? here.map((e) => whoName(e, a)).join(', ') : alarm ? 'nikt – praca stoi' : 'nikt'}
                        </span>
                        <span className="limit" onClick={(ev) => ev.stopPropagation()} title="Przypisanych KP / limit KP alei – ilu kompletatorów może mieć tę aleję">
                          <span className={here.length >= kpLim(a) ? 'warning-text' : 'muted'}>{here.length}/</span>
                          <select value={kpLim(a)} onChange={(ev) => setAisleLimits([a], { kp: Number(ev.target.value) })}>
                            {LIMIT_KP.map((n) => (
                              <option key={n} value={n} disabled={n < here.length}>
                                {n}
                              </option>
                            ))}
                          </select>
                        </span>
                        <span className={`pk-rt${rtAlarm.has(a) ? ' warning-text' : ' muted'}`} title={rtTitle(a)}>
                          {rtAlarm.has(a) ? '⚠' : rtWho.get(a)?.length ? rtWho.get(a)!.length : rtWhole.length ? '✓' : '–'}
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
          <div className="picking-toolbar">
            <span>
              KP z człowiekiem: <strong>{staffed.length}</strong>
            </span>
            <span className="muted">Sortuj:</span>
            {SORTS.map((o) => (
              <button
                key={o.id}
                type="button"
                aria-pressed={kpSort === o.id}
                className={kpSort === o.id ? 'is-active' : undefined}
                title={`${o.title} Drugi klik odwraca kierunek. Kolejność ustala się przy kliknięciu.`}
                onClick={() => {
                  const flip = kpSort === o.id ? !kpFlipped : false;
                  sortKps(o.id, sortedIds(o.id, flip), flip);
                }}
              >
                {o.label}
                {kpSort === o.id && (kpFlipped ? ' ▲' : ' ▼')}
              </button>
            ))}
          </div>
          <div className="picking-toolbar is-sub">
            <span className="muted one-line">
              {selected.length ? `W zaznaczonych alejach: ${recallTargets.length} KP` : `Z alejami: ${recallTargets.length} KP`}
            </span>
            <button
              type="button"
              disabled={recallTargets.length === 0}
              onClick={recallAll}
              title="Bez zaznaczenia: zdejmuje wszystkich KP ze wszystkich alej. Z zaznaczonymi alejami: zabiera je każdemu, kto je ma (inne aleje zostają). Bieżącą część palety dokończą."
            >
              {selected.length ? 'Odwołaj wszystkich z zaznaczonych' : 'Odwołaj wszystkich'}
            </button>
          </div>
          {/* Dobrania – stała wysokość, własne przewijanie; pusta lista też stoi („Nic nie czeka”). */}
          <div className="topup-box">
            <div className="topup-head">
              <strong>Dobrania ({topUps.length})</strong>
              <span className="muted"> – idą w alei przed resztą; klik zaznacza aleję</span>
            </div>
            <div className="topup-list">
              {topUps.length === 0 && <p className="muted">Nic nie czeka na dobranie.</p>}
              {topUps.map((t) => {
                const rid = t.orderId ? routeIdOfOrder.get(t.orderId) : undefined;
                const r = rid ? routeById.get(rid) : undefined;
                const cartons = (t.picks ?? []).reduce((s, p) => s + p.cartons, 0);
                const none = !!t.aisle && !who.get(t.aisle)?.length;
                return (
                  <div key={t.id} className={`topup-row${none ? ' is-alarm' : ''}`} onClick={() => t.aisle && setSelectedAisles([t.aisle])}>
                    <strong>{t.aisle ?? '?'}</strong>
                    <span className="num">{cartons} kart.</span>
                    <span className={`one-line${r && r.cutoff < snapshot.time ? ' warning-text' : ' muted'}`}>{r ? `trasa ${r.id}, cut-off ${hhmm(r.cutoff)}` : ''}</span>
                    <span className={none ? 'warning-text' : 'muted'}>{none ? 'nikt nie przypisany' : (who.get(t.aisle!) ?? []).map((e) => e.id).join(', ')}</span>
                  </div>
                );
              })}
            </div>
          </div>
          <FleetTally items={ordered.filter((e) => e.operatorId).map((e) => ({ id: e.id, kind: tallyKind(!!e.taskId, statusOf(e)) }))} />
          <div className="picking-scroll">
            {ordered.map((e) => {
              const w = e.operatorId ? workers.get(e.operatorId) : undefined;
              const tempo = w ? Math.round(tempoOn(w, 'KP') * 100) : null;
              const mine = aislesOf(e);
              const st = statusOf(e);
              const work = workOf(e);
              const canGive = !!e.operatorId && selected.some((a) => !mine.includes(a));
              const canTake = selected.some((a) => mine.includes(a));
              const leaving = !!w?.leaving;
              const one = oneTaskCheck(e);
              return (
                <div key={e.id} id={cardId(e.id)} className={`kp-card${leaving ? ' is-leaving' : st.alarm ? ' is-alarm' : mine.length && e.operatorId ? ' is-working' : ''}`}>
                  <div className="row one-line">
                    <strong>{e.id}</strong>
                    <span className="one-line">{w ? w.name : <span className="muted">bez człowieka</span>}</span>
                    <span className="gap" />
                    {tempo !== null && (
                      <span className={tempo < 85 ? 'warning-text' : 'muted'} title="Tempo na wózku KP (wprawa)">
                        wprawa {tempo}%
                      </span>
                    )}
                    <span title="Praca jego alej, podzielona między przypisanych">{work > 0 ? `praca ${minutes(work)}` : <span className="muted">praca 0 min</span>}</span>
                  </div>
                  <div className="row one-line muted">
                    <span className="one-line">
                      {mine.length ? (
                        <>
                          <span className={leaving ? 'leaving-aisles' : undefined}>{`${mine.length > 1 ? 'aleje' : 'aleja'} ${describeAisles(mine)}`}</span>
                          {leaving && ' – zdejmowane z końcem zmiany'}
                        </>
                      ) : (
                        'bez alej'
                      )}
                    </span>
                  </div>
                  <div className={`row one-line${leaving ? ' leaving-text' : st.alarm ? ' warning-text' : ' muted'}`}>{st.text}</div>
                  <div className="kp-actions">
                    <button type="button" disabled={!canGive} onClick={() => giveSelected(e)} title="Przypisz mu zaznaczone aleje (pełne pomija)">
                      Przypisz
                    </button>
                    <button type="button" disabled={!canTake} onClick={() => {
                        takeSelected(e);
                        setSelectedAisles([]);
                      }} title="Zabierz mu zaznaczone aleje (inne zostają); dokończy bieżącą część palety">
                      Zabierz
                    </button>
                    <button
                      type="button"
                      aria-disabled={!one.ok}
                      className={e.oneTask ? 'is-active' : !one.ok ? 'is-off' : undefined}
                      onClick={() => {
                        // Wyszarzony też da się kliknąć – mówi, czemu nie (podpowiedź na najechaniu łatwo przeoczyć).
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
                    <button type="button" disabled={mine.length === 0} onClick={() => setSelectedAisles(mine)} title="Zaznacz na liście aleje przypisane temu KP – np. żeby dać te same aleje komuś jeszcze">
                      Zaznacz przypisane
                    </button>
                    <button type="button" disabled={mine.length === 0} onClick={() => {
                        setPickZone(e.id, null);
                        setSelectedAisles([]);
                      }} title="Zdejmij ze wszystkich alej: dokończy bieżącą część palety i zjedzie na postój">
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
