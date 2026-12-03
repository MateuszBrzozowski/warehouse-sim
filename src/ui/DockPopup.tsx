// Okienko doku na planie: klik w kwadrat doku (PZ – niebieski, WZ – pomarańczowy) pokazuje przy nim
// to, co zakładka „Plac” ma dla tego jednego doku – kto stoi, co czeka na polecenie, paleciaki,
// kontrola, rozlokowanie z bufora, dokumenty – a przy wolnym doku: kogo można pod niego podstawić.

import { useEffect } from 'react';
import type { Id, InboundAppointment, Pallet, Route, YardTruck } from '../sim/model/types';
import { putawayRating } from '../sim/wms/putaway';
import { truckPlate } from '../sim/plates';
import { formatClock } from '../sim/time';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { DocksPanel } from './DocksPanel';
import { dockTurnOf, freeDockIds, seriesHint } from './dockUtils';

const WIDTH = 400;
const hhmm = (t: number) => formatClock(t).slice(0, 5);

type Candidate = { id: Id; truck: YardTruck; label: string; send: () => void };

export function DockPopup() {
  const popup = useSelectionStore((s) => s.dockPopup);
  const close = useSelectionStore((s) => s.closeDockPopup);
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const appointments = useSimStore((s) => s.appointments);
  const routes = useSimStore((s) => s.routes);
  const gateSend = useSimStore((s) => s.gateSend);
  const assignDock = useSimStore((s) => s.assignDock);
  const sendRouteTruck = useSimStore((s) => s.sendRouteTruck);
  const setDockOpen = useSimStore((s) => s.setDockOpen);

  useEffect(() => {
    if (!popup) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [popup, close]);

  if (!popup || !world || !snapshot) return null;
  const dock = world.layout.docks.find((d) => d.id === popup.dockId);
  if (!dock) return null;
  const inbound = dock.kind === 'inbound';
  const closed = snapshot.closedDocks.includes(dock.id);
  const plate = (id: Id) => truckPlate(snapshot.seed, id);
  const free = freeDockIds(world, snapshot, appointments, routes);

  // Kogo można tu podstawić: TIR czekający na decyzję przy portierni albo stojący na parkingu.
  const waiting = (t: YardTruck | null | undefined) => !!t && ((t.stage === 'gate' && t.registeredAt != null) || t.stage === 'parked');
  const where = (t: YardTruck) => (t.stage === 'gate' ? 'przy portierni' : 'na parkingu');
  let candidates: Candidate[] = [];
  if (!closed && inbound && free.inbound.includes(dock.id)) {
    candidates = appointments
      .filter((a) => waiting(a.truck))
      .map((a: InboundAppointment) => ({
        id: a.id,
        truck: a.truck!,
        label: `Dostawa ${a.id} · ${a.expected.reduce((n, e) => n + e.pallets, 0)} palet · okno ${hhmm(a.slotStart)}${seriesLabel(a)}`,
        send: () => (a.truck!.stage === 'gate' ? gateSend(a.id, { kind: 'dock', dockId: dock.id }) : assignDock(a.id, dock.id)),
      }));
  } else if (!closed && !inbound) {
    // Dok trasy puszczonej (jej pole) – tylko jej TIR; wolny dok – TIR-y tras jeszcze bez doku.
    // Pole trzyma jedna trasa; załadowana (pole oddane) może jeszcze stać pod dokiem z dokumentami.
    const owner = routes.find((r) => r.status !== 'departed' && r.dockId === dock.id && !r.fieldReleased);
    const list = owner ? [owner] : free.outbound.includes(dock.id) ? routes.filter((r) => r.status !== 'departed' && !r.dockId) : [];
    candidates = list
      .filter((r) => waiting(r.truck))
      .map((r: Route) => ({
        id: r.id,
        truck: r.truck!,
        label: `Trasa ${r.id} ${r.name} · cut-off ${hhmm(r.cutoff)}`,
        send: () => (r.truck!.stage === 'gate' ? gateSend(r.id, { kind: 'dock', dockId: dock.id }) : sendRouteTruck(r.id, dock.id)),
      }));
  }

  function seriesLabel(a: InboundAppointment): string {
    const hint = seriesHint(world!, snapshot!, appointments, a);
    return hint ? ` · ${hint.text}` : '';
  }

  // Bufor przyjęć przed dokiem: palety po kolei od strony alei głównej (stąd reach truck bierze najpierw).
  const bufferPallets = inbound
    ? Object.values(world.locations)
        .filter((l) => l.type === 'buffer' && l.aisle === dock.number && l.palletIds.length > 0)
        .sort((a, b) => b.x - a.x || (a.id < b.id ? -1 : 1))
        .flatMap((l) => l.palletIds.map((id) => world.pallets[id]).filter(Boolean))
    : [];

  // Nagłówek doku PZ (3.12.2026): wolne miejsca w buforze, palety TIR-a pod rampą i kto ma kolejkę –
  // gracz od razu widzi, czy już puścić paleciak i kogo podstawić.
  const bufferTotal = inbound ? Object.values(world.locations).filter((l) => l.type === 'buffer' && l.aisle === dock.number).length : 0;
  const bufferFree = inbound
    ? Object.values(world.locations).filter((l) => l.type === 'buffer' && l.aisle === dock.number && l.palletIds.length === 0 && !l.reservedByTaskId).length
    : 0;
  const atRamp = inbound ? appointments.find((a) => a.dockId === dock.id && (a.truck?.stage === 'toDock' || a.truck?.stage === 'docked')) : undefined;
  const onTrailer = atRamp ? (a: InboundAppointment) => (a.status === 'atDock' ? a.expected.reduce((n, e) => n + e.pallets, 0) : (world.locations[dock.id]?.palletIds.length ?? 0)) : null;
  const turn = inbound ? dockTurnOf(world, snapshot, appointments, dock.id) : null;

  // Okienko przy doku, ale w granicach planu.
  const host = document.querySelector('.hall-view')?.getBoundingClientRect();
  const left = Math.max(8, Math.min(popup.x + 16, (host?.width ?? 1200) - WIDTH - 8));
  const top = Math.max(8, Math.min(popup.y - 40, (host?.height ?? 800) - 200));

  return (
    <div className="dock-popup inbound-tab yard-tab" style={{ left, top, width: WIDTH }} role="dialog" aria-label={`Dok ${dock.id}`}>
      <header className={`dock-popup-head ${inbound ? 'docks-pz' : 'docks-wz'}`}>
        <div>
          <div className="dock-popup-title">Dok {dock.id}</div>
          <div className="dock-popup-sub">
            {inbound ? 'przyjęcia (PZ)' : 'wysyłki (WZ)'}
            {closed && <span className="dock-popup-closed">zamknięty</span>}
          </div>
          {inbound && (
            <div className="dock-popup-sub">
              bufor: wolne {bufferFree} z {bufferTotal}
              {atRamp && onTrailer ? ` · TIR ${atRamp.id}: ${onTrailer(atRamp)} pal. na naczepie` : ' · pod rampą nikt'}
              {turn ? ` · kolejka: ${turn.id}` : ''}
            </div>
          )}
        </div>
        <button type="button" className="dock-popup-close" onClick={close} title="Zamknij (Esc)">
          ×
        </button>
      </header>

      <div className="dock-popup-body">
        <div className="dock-popup-actions">
          <button type="button" onClick={() => setDockOpen(dock.id, closed)} title={closed ? 'Dok znowu przyjmuje TIR-y' : 'Obecny TIR zostaje obsłużony, nowy nie podjedzie'}>
            {closed ? 'Otwórz dok' : 'Zamknij dok'}
          </button>
        </div>

        <section className="dock-popup-section">
          <h6>Pod dokiem</h6>
          <DocksPanel dockId={dock.id} />
        </section>

        {inbound && (
          <section className="dock-popup-section">
            <h6>Bufor przed dokiem ({bufferPallets.length})</h6>
            {bufferPallets.length === 0 && <p className="muted">Bufor jest pusty.</p>}
            <ul className="dock-popup-buffer">
              {bufferPallets.map((p) => (
                <BufferRow key={p.id} pallet={p} manual={!!snapshot.manual.putaway} />
              ))}
            </ul>
          </section>
        )}

        {!closed && (inbound ? free.inbound : free.outbound).includes(dock.id) || candidates.length > 0 ? (
          <section className="dock-popup-section">
            <h6>Podstaw tutaj</h6>
            {candidates.length === 0 && <p className="muted">Nikt nie czeka na dok – przy portierni i na parkingu pusto.</p>}
            <ul className="dock-popup-candidates">
              {candidates.map((c) => (
                <li key={c.id}>
                  <div className="row">
                    <span className="plate">{plate(c.id)}</span>
                    <span className="muted">{where(c.truck)}</span>
                  </div>
                  <div className="muted">{c.label}</div>
                  <button type="button" onClick={c.send}>
                    Podstaw pod {dock.id}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Paleta w buforze: towar, czy sprawdzona, dokąd jedzie (propozycja WMS albo Twój wybór) z oceną,
 * kto ją wiezie – i „Wskaż inne miejsce” (jak w panelu palety). Klik w towar pokazuje miejsce w buforze.
 */
function BufferRow({ pallet: p, manual }: { pallet: Pallet; manual: boolean }) {
  const world = useSimStore((s) => s.world)!;
  const tasks = useSimStore((s) => s.tasks);
  const vehicles = useSimStore((s) => s.vehicles);
  const startMove = useSelectionStore((s) => s.startMove);
  const goToLocation = useSelectionStore((s) => s.goToLocation);
  const sku = p.skuId ? world.skus[p.skuId] : undefined;
  const task = tasks.find((t) => t.palletId === p.id && t.type === 'putaway');
  const target = task?.toLocationId ? world.locations[task.toLocationId] : undefined;
  const rating = target ? putawayRating(world, p, target) : null;
  const checked = p.status === 'checked';
  const putters = task?.putawayOf ? vehicles.filter((v) => v.putawayAppointmentId === task.putawayOf).map((v) => v.id) : [];

  let state: string;
  if (!checked) state = 'czeka na kontrolę';
  else if (!task) state = 'brak miejsca w rezerwie';
  else if (task.status === 'inProgress') state = `jedzie: ${task.assignedTo ?? ''}`;
  else if (manual && putters.length === 0) state = 'czeka na reach trucka – nikt nie jest przydzielony';
  else state = 'czeka na reach trucka';

  return (
    <li className={!checked ? 'is-unchecked' : !task ? 'is-noplace' : undefined}>
      <div className="row">
        <button type="button" className="link" onClick={() => p.locationId && goToLocation(p.locationId)} title={`${p.id} – pokaż w buforze`}>
          {sku?.name ?? p.id}
        </button>
      </div>
      <div className={`row small ${!task && checked ? 'warning-text' : 'muted'}`}>{state}</div>
      {target && rating && (
        <div className="row small">
          <span className="muted">{task?.manualTarget ? 'Twój wybór:' : 'WMS:'}</span>
          <button type="button" className="link mono" onClick={() => goToLocation(target.id)}>
            {target.id}
          </button>
          <span className={`rating rating-${rating.level}`}>{rating.text}</span>
        </div>
      )}
      {manual && task?.status === 'open' && (
        <button type="button" className="small" onClick={() => startMove(p.id)} title="Nie sugeruj się WMS-em: kliknij gniazdo na planie i lokację w rezerwie">
          Wskaż inne miejsce
        </button>
      )}
    </li>
  );
}
