// Zakładka „Wózki KP” (etap 10d): gracz daje kompletatorom podstrefy (A1…C), najwyżej 3 w podstrefie.
// Kompletator bierze części palet ze swojej podstrefy w kolejności WMS (trasy „na początek”,
// dobrania, cut-off). Kto skończył robotę w podstrefie, miga „brak pracy”. Na górze podstrefy:
// co jest do wzięcia teraz, co dopłynie z wcześniejszych podstref, P&D, najpilniejsza trasa
// i kiedy skończą; pod nimi dobrania, na dole kompletatorzy.

import type { Equipment, Location, Task } from '../sim/model/types';
import { formatClock } from '../sim/time';
import { MAX_PICKERS_PER_SUBZONE, PICK_SUBZONE_IDS, zonesOf } from '../sim/wms/pickZones';
import { handoverIds } from './handovers';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';

const hhmm = (t: number) => formatClock(t).slice(0, 5);
/** Dobrania na górze zakładki – tylko pierwsze, żeby nie zepchnęły listy kompletatorów. */
const TOP_UPS_SHOWN = 10;

export function PickerTab() {
  const snapshot = useSimStore((s) => s.snapshot);
  const world = useSimStore((s) => s.world);
  const vehicles = useSimStore((s) => s.vehicles);
  const tasks = useSimStore((s) => s.tasks);
  const routes = useSimStore((s) => s.routes);
  const orders = useSimStore((s) => s.orders);
  const setPickZone = useSimStore((s) => s.setPickZone);
  const followVehicle = useSelectionStore((s) => s.followVehicle);
  const selectSubzone = useSelectionStore((s) => s.selectSubzone);
  if (!snapshot || !world) return <p className="hint">Generowanie magazynu…</p>;

  const manual = !!snapshot.manual.picking;
  const forecast = snapshot.pickForecast;
  const kps = vehicles.filter((v) => v.type === 'orderPicker').sort((a, b) => (a.id < b.id ? -1 : 1));
  const staffed = kps.filter((e) => e.operatorId);
  // Mapy zamiast szukania po listach – zakładka liczy się przy każdej migawce.
  const routeById = new Map(routes.map((r) => [r.id, r]));
  const routeIdOfOrder = new Map(orders.map((o) => [o.id, o.routeId]));
  const routeOfTask = (t: Task) => {
    const rid = t.orderId ? routeIdOfOrder.get(t.orderId) : undefined;
    return rid ? routeById.get(rid) : undefined;
  };
  const picks = tasks.filter((t) => t.type === 'pick');
  const taskById = new Map(picks.map((t) => [t.id, t]));
  const openPicks = picks.filter((t) => t.status === 'open' && !routeOfTask(t)?.paused);
  // Jedno przejście po zadaniach: do wzięcia teraz i dopływające (dalsze części) według podstrefy.
  const nowBy = new Map<string, Task[]>();
  const comingBy = new Map<string, Task[]>();
  const push = (m: Map<string, Task[]>, k: string, t: Task) => {
    const list = m.get(k);
    if (list) list.push(t);
    else m.set(k, [t]);
  };
  for (const t of openPicks) if (t.subzone) push(nowBy, t.subzone, t);
  for (const t of picks) for (const l of new Set((t.legs ?? []).map((x) => x.subzone))) push(comingBy, l, t);
  const hasWork = (sub: string) => (nowBy.get(sub)?.length ?? 0) > 0;
  const inZone = (sub: string) => staffed.filter((e) => zonesOf(e).includes(sub));
  const idle = (e: Equipment) => manual && !!e.operatorId && !!e.pickZone && !e.taskId && !zonesOf(e).some(hasWork);

  // Stanowiska P&D na wejściu do podstrefy (pierwsza podstrefa strefy i C ich nie mają).
  const pdIds = handoverIds(world.layout, world.locations);
  const handovers = new Map<string, Location[]>();
  for (const [sub, ids] of pdIds) handovers.set(sub, ids.map((id) => world.locations[id]).filter(Boolean));
  const pdFull = (sub: string) => {
    const locs = handovers.get(sub) ?? [];
    return locs.length > 0 && locs.every((l) => l.palletIds.length > 0 || !!l.reservedByTaskId);
  };
  // KP stoi, bo każda paleta do wzięcia w jego podstrefie jedzie dalej, a P&D następnej podstrefy jest pełne.
  const blockedBy = (sub: string): string | null => {
    const mine = nowBy.get(sub) ?? [];
    if (mine.length === 0) return null;
    const next = mine.map((t) => (t.legs?.length && !t.toLocationId ? t.legs[0].subzone : null));
    return next.every((n) => n !== null && pdFull(n)) ? next[0] : null;
  };

  const jobOf = (e: Equipment): { job: string; now: string } => {
    const t = e.taskId ? taskById.get(e.taskId) : undefined;
    const r = t ? routeOfTask(t) : undefined;
    const zones = zonesOf(e);
    const doing = t ? `${t.topUp ? 'dobranie' : 'kompletacja'}${r ? ` – trasa ${r.id}, cut-off ${hhmm(r.cutoff)}` : ''}${t.subzone && !zones.includes(t.subzone) ? ` (dokańcza w ${t.subzone})` : ''}` : null;
    if (!e.operatorId) return { job: 'bez człowieka', now: doing ?? '' };
    if (zones.length === 0) return { job: doing ? 'bez podstrefy – dokańcza paletę' : 'wolny – czeka na polecenie', now: doing ?? '' };
    const job = `${zones.length > 1 ? 'podstrefy' : 'podstrefa'} ${zones.join(', ')}`;
    if (doing) return { job, now: doing };
    if (idle(e)) return { job, now: `brak pracy w ${zones.join(', ')} – przerzuć go` };
    const jam = zones.map(blockedBy).find((j) => !!j);
    if (jam) return { job, now: `czeka: P&D przed ${jam} pełne – daj KP do ${jam}` };
    return { job, now: 'jedzie po następną paletę' };
  };

  // Dobrania, które czekają: kompletator zastał pustą półkę, towar już jest – migają, gdy nikt nie ma ich podstrefy.
  const topUps = openPicks.filter((t) => t.topUp).sort((a, b) => b.priority - a.priority);
  const lostRoutes = forecast.lost;

  return (
    <div className="yard-tab reach-tab picker-tab">
      {!manual && <p className="hint">Podstrefy rozdziela automat (debug) – przyciski działają jak przypięcie.</p>}

      <p className={`summary-line one-line${forecast.needed > staffed.filter((e) => e.pickZone).length ? ' warning-text' : ''}`}>
        Kompletuje: {staffed.filter((e) => e.pickZone).length} z {staffed.length} KP na zmianie · potrzeba {forecast.needed} KP
        {lostRoutes > 0 && <span className="warning-text"> · {lostRoutes} {lostRoutes === 1 ? 'trasa nie zdąży' : 'tras nie zdąży'} nawet z kompletem</span>}
        {forecast.finishAt !== null && <> · puszczone trasy skończą ok. {hhmm(forecast.finishAt)}</>}
      </p>

      <h4>Podstrefy</h4>
      <ul className="appointments subzone-list">
        {PICK_SUBZONE_IDS.map((z) => {
          const f = forecast.subzones[z];
          const who = inZone(z);
          const now = nowBy.get(z) ?? [];
          const cartons = now.reduce((n, t) => n + (t.picks ?? []).filter((p) => !p.done).reduce((m, p) => m + p.cartons, 0), 0);
          // Palety, które dopiero przyjdą z wcześniejszych podstref (dalsze części w łańcuchu).
          const comingTasks = comingBy.get(z) ?? [];
          const coming = comingTasks.length;
          const pd = handovers.get(z) ?? [];
          const pdUsed = pd.filter((l) => l.palletIds.length > 0).length;
          const jammed = pd.length > 0 && pdUsed === pd.length;
          let first: (typeof routes)[number] | undefined;
          let last: (typeof routes)[number] | undefined;
          for (const t of now.concat(comingTasks)) {
            const r = routeOfTask(t);
            if (!r) continue;
            if (!first || r.cutoff < first.cutoff) first = r;
            if (!last || r.cutoff > last.cutoff) last = r;
          }
          const hasAny = now.length > 0 || coming > 0;
          // Koniec całej pracy podstrefy przy obecnej obsadzie (z mierzonym tempem).
          const finish = f.work > 0 && who.length > 0 ? snapshot.time + f.work / who.length : null;
          const finishClass = finish === null ? '' : last && finish > last.cutoff ? 'warning-text' : first && finish > first.cutoff ? 'repl-wave-text' : 'ok-text';
          const alarm = manual && ((hasAny && who.length === 0) || jammed);
          return (
            <li key={z} className={`subzone-row${alarm ? ' is-alarm' : ''}${!hasAny ? ' is-empty' : ''}`}>
              <div className="row one-line">
                <button type="button" className="link" onClick={() => selectSubzone(z)} title="Pokaż okienko podstrefy">
                  <strong>{z}</strong>
                </button>
                <span className={hasAny && who.length < f.suggested ? 'warning-text' : undefined} title="KP teraz / ilu przydałoby się tu przy najlepszym rozstawieniu tylu, ilu potrzeba">
                  KP {who.length}/{f.suggested}
                </span>
                <span className="subzone-finish">
                  {!hasAny ? (
                    <span className="muted">nic nie ma</span>
                  ) : who.length === 0 ? (
                    <span className="warning-text">nikt nie zbiera!</span>
                  ) : blockedBy(z) ? (
                    <span className="warning-text" title="Każda paleta do wzięcia jedzie dalej, a P&D następnej podstrefy jest pełne – daj tam KP.">
                      stoi: P&D przed {blockedBy(z)} pełne
                    </span>
                  ) : finish !== null ? (
                    <span className={finishClass} title="Kiedy skończą całą pracę podstrefy przy obecnej obsadzie (z mierzonym tempem). Zielone – przed najpilniejszym cut-off, żółte – po nim, czerwone – po ostatnim.">
                      koniec ok. {hhmm(finish)}
                    </span>
                  ) : null}
                </span>
              </div>
              <div className="row muted one-line">
                <span title="Części palet, które KP może wziąć teraz">
                  teraz <strong>{now.length}</strong> pal. ({cartons} kart.)
                </span>
                <span title="Palety, które dopiero przyjdą z wcześniejszych podstref">· dopłynie {coming}</span>
                {pd.length > 0 && (
                  <span className={jammed ? 'warning-text' : undefined} title="Stanowisko przekazania (P&D) przed podstrefą – palety czekają tu na KP tej podstrefy">
                    · P&D {pdUsed}/{pd.length}
                    {jammed ? ' pełne!' : ''}
                  </span>
                )}
                {first && (
                  <span className={first.cutoff < snapshot.time + 3600 ? 'warning-text' : undefined}>
                    · pilna {first.id} {hhmm(first.cutoff)}
                  </span>
                )}
              </div>
              {/* Linijka „kto tu jest” stoi zawsze – po przypisaniu nic pod nią nie zjeżdża (4.12). */}
              <div className="row muted one-line">{who.length > 0 ? who.map((e) => e.id).join(', ') : 'nikt'}</div>
            </li>
          );
        })}
      </ul>

      <h4>Kompletatorzy</h4>
      <ul className="appointments">
        {kps.map((e) => {
          const { job, now } = jobOf(e);
          const flash = idle(e);
          return (
            <li key={e.id} className={`repl-item${flash ? ' repl-wave needs-action' : e.pickZone && e.operatorId ? ' repl-field' : ''}`}>
              <div className="row one-line">
                <button type="button" className="link" onClick={() => followVehicle(e.id)}>
                  <strong>{e.id}</strong>
                </button>
                <span title={job}>{job}</span>
              </div>
              <div className={`row one-line ${flash ? 'warning-text' : 'muted'}`} title={now}>
                {now || '–'}
              </div>
              <div className="assign">
                <span>Podstrefa:</span>
                {PICK_SUBZONE_IDS.map((z) => {
                  const on = zonesOf(e).includes(z);
                  const full = !on && inZone(z).length >= MAX_PICKERS_PER_SUBZONE;
                  // Klik przełącza (2.12): KP może mieć kilka podstref – paletę przez nie wiezie dalej bez P&D.
                  return (
                    <button
                      key={z}
                      type="button"
                      aria-pressed={on}
                      disabled={full || !e.operatorId}
                      title={
                        full
                          ? `W ${z} jest już ${MAX_PICKERS_PER_SUBZONE} KP`
                          : on
                            ? `Pracuje w ${z} – kliknij, żeby zabrać mu tę podstrefę`
                            : `Dodaj ${z} – może mieć kilka podstref; paletę, która przez nie przechodzi, wiezie dalej bez odstawiania na P&D`
                      }
                      onClick={() => setPickZone(e.id, z)}
                    >
                      {z}
                      <small> {inZone(z).length}/{MAX_PICKERS_PER_SUBZONE}</small>
                    </button>
                  );
                })}
                {/* „Odwołaj” stoi zawsze (wyszarzony bez podstref) – rząd ma stałą szerokość. */}
                <button type="button" disabled={!e.pickZone} onClick={() => setPickZone(e.id, null)} title="Zdejmij ze wszystkich podstref: dokończy bieżącą część palety i zjedzie na postój">
                  Odwołaj
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <h5>Dobrania ({topUps.length}) – idą w podstrefie przed resztą</h5>
      {topUps.length === 0 && <p className="muted">Nic nie czeka na dobranie.</p>}
      <ul className="appointments repl-list">
        {topUps.slice(0, TOP_UPS_SHOWN).map((t) => {
          const r = routeOfTask(t);
          const cartons = (t.picks ?? []).reduce((s, p) => s + p.cartons, 0);
          const nobody = manual && !!t.subzone && inZone(t.subzone).length === 0;
          return (
            <li key={t.id} className={`repl-item repl-urgent${nobody ? ' needs-action' : ''}`}>
              <div className="row">
                <span className="repl-kind">dobranie</span>
                <strong>{t.subzone}</strong>
                <span>{cartons} kart.</span>
                {r && (
                  <span className={r.cutoff < snapshot.time ? 'warning-text' : 'muted'}>
                    trasa {r.id}, cut-off {hhmm(r.cutoff)}
                  </span>
                )}
              </div>
              {nobody && <div className="row warning-text">nikt nie kompletuje w {t.subzone} – daj tam KP</div>}
            </li>
          );
        })}
      </ul>
      {topUps.length > TOP_UPS_SHOWN && <p className="muted">…i {topUps.length - TOP_UPS_SHOWN} więcej.</p>}
    </div>
  );
}
