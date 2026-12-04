// Zakładka „Przyjęcia” w tablecie (4.12, z zakładki w pasku): plan dostaw na dziś. Po lewej
// lista awizacji w kolejności okien (filtr według etapu), po prawej szczegóły wybranej dostawy:
// gdzie jest TIR, postęp (rozładowane → sprawdzone → w rezerwie), towar i palety.
// Decyzje o TIR-ach (podstaw, rozładuj, wezwij, zamknij dok) są w „Placu” i „Dokach” – stąd
// prowadzi do nich odnośnik ↗. Okna przyjęć dostawców (od jutra) ustawia się na górze.

import { useEffect, useState } from 'react';
import type { AppointmentStatus, Equipment, Id, InboundAppointment, Pallet } from '../sim/model/types';
import { truckPlate } from '../sim/plates';
import type { SimWorldData } from '../sim/protocol';
import { formatClock, readClock } from '../sim/time';
import { noPutaway } from '../sim/wms/roles';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';
import { Bar } from './Bar';
import { InboundWindowsEditor } from './PlanPanels';
import { showTruckInTablet } from './truckLinks';

const STATUS_LABELS: Record<AppointmentStatus, string> = {
  planned: 'Zaplanowany',
  yard: 'Na placu',
  atDock: 'Przy rampie – czeka na rozładunek',
  unloading: 'Rozładunek i kontrola',
  checked: 'Dokumenty PZ',
  closed: 'Odjechał',
};

const PALLET_STATUS: Partial<Record<Pallet['status'], string>> = {
  inbound: 'przed kontrolą',
  checked: 'sprawdzona',
  stored: 'w rezerwie',
};

const hhmm = (t: number) => formatClock(t).slice(0, 5);

type Filter = 'all' | 'planned' | 'yard' | 'docks' | 'closed';
const FILTERS: { id: Filter; label: string; has: (a: InboundAppointment) => boolean }[] = [
  { id: 'all', label: 'wszystkie', has: () => true },
  { id: 'planned', label: 'w drodze', has: (a) => a.status === 'planned' },
  { id: 'yard', label: 'na placu', has: (a) => a.status === 'yard' },
  { id: 'docks', label: 'na dokach', has: (a) => a.status === 'atDock' || a.status === 'unloading' || a.status === 'checked' },
  { id: 'closed', label: 'odjechały', has: (a) => a.status === 'closed' },
];

/** Co się dzieje z TIR-em przy rampie: paleciaki przy nim i palety na naczepie. */
interface RampInfo {
  trucks: Id[];
  onTrailer: number;
}

function rampInfo(a: InboundAppointment, world: SimWorldData, vehicles: Equipment[]): RampInfo {
  return {
    trucks: vehicles.filter((v) => v.assignedAppointmentId === a.id).map((v) => v.id),
    onTrailer: a.dockId ? (world.locations[a.dockId]?.palletIds.length ?? 0) : 0,
  };
}

function rampLabel(a: InboundAppointment, r: RampInfo): string {
  if (a.status !== 'atDock' && a.status !== 'unloading') return STATUS_LABELS[a.status];
  if (r.onTrailer === 0) return 'Kontrola i rozlokowanie';
  if (a.unloadHeld) return 'Rozładunek wstrzymany';
  if (r.trucks.length > 0) return `Rozładunek: ${r.trucks.join(', ')}`;
  return a.status === 'atDock' ? STATUS_LABELS.atDock : 'Rozładunek – czeka na paleciak';
}

/** Gdzie jest TIR i co się z nim dzieje – po polsku. */
function stageLabel(a: InboundAppointment, r: RampInfo): string {
  const t = a.truck;
  if (!t) return STATUS_LABELS[a.status];
  switch (t.stage) {
    case 'gateQueue':
      return 'W kolejce do portierni';
    case 'arriving':
      return 'Wjeżdża na plac';
    case 'gate':
      return 'Na portierni (rejestracja)';
    case 'waiting':
      return 'Czeka przy portierni';
    case 'toParking':
      return 'Jedzie na parking';
    case 'parked':
      return `Na parkingu P${(t.parkingSpot ?? 0) + 1}`;
    case 'toDock':
      return `Jedzie pod dok ${a.dockId}`;
    case 'docked':
      return rampLabel(a, r);
    case 'leaving':
      return 'Odjeżdża';
    case 'gone':
      return 'Odjechał';
    case 'toExternal':
      return 'Odjeżdża na parking zewnętrzny';
    case 'external':
      return `Parking zewnętrzny – czeka na wezwanie${t.externalSince != null ? ` (od ${hhmm(t.externalSince)})` : ''}`;
    case 'returning':
      return 'Wezwany – w drodze na plac';
  }
}

/** Ile palet z dostawy jest już rozładowanych, sprawdzonych i rozlokowanych. */
function progress(a: InboundAppointment, world: SimWorldData) {
  const pallets = a.palletIds.map((id) => world.pallets[id]).filter((p): p is Pallet => !!p);
  const total = a.expected.reduce((s, l) => s + l.pallets, 0);
  return {
    total,
    unloaded: pallets.filter((p) => p.locationId !== a.dockId && p.carriedBy === null).length,
    checked: pallets.filter((p) => p.status === 'checked' || p.status === 'stored').length,
    stored: pallets.filter((p) => p.status === 'stored').length,
  };
}

export function InboundApp() {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const appointments = useSimStore((s) => s.appointments);
  const vehicles = useSimStore((s) => s.vehicles);
  const focusPoint = useSelectionStore((s) => s.focusPoint);
  const openId = useSelectionStore((s) => s.selectedAppointmentId);
  const setOpen = useTabletStore((s) => s.setOpen);
  const focusInbound = useTabletStore((s) => s.focusInbound);
  const [filter, setFilter] = useState<Filter>('all');

  // Odnośnik „→ Przyjęcia” (karta TIR-a): pokaż wszystkie, przewiń do wiersza i mrugnij nim raz.
  useEffect(() => {
    if (!focusInbound) return;
    setFilter('all');
    useSelectionStore.setState({ selectedAppointmentId: focusInbound.id });
    requestAnimationFrame(() => {
      const el = document.getElementById(`in-${focusInbound.id}`);
      if (!el) return;
      el.scrollIntoView({ block: 'center' });
      el.classList.remove('is-flash');
      void el.offsetWidth;
      el.classList.add('is-flash');
    });
    useTabletStore.setState({ focusInbound: null });
  }, [focusInbound]);

  if (!world || !snapshot) return null;
  const ramp = (a: InboundAppointment) => rampInfo(a, world, vehicles);
  const today = readClock(snapshot.time).day;
  const list = appointments
    .filter((a) => readClock(a.slotStart).day === today || a.status !== 'closed')
    .sort((a, b) => a.slotStart - b.slotStart || (a.id < b.id ? -1 : 1));
  const received = list.reduce((s, a) => s + progress(a, world).stored, 0);
  const expected = list.reduce((s, a) => s + progress(a, world).total, 0);
  const current = FILTERS.find((f) => f.id === filter) ?? FILTERS[0];
  const shown = list.filter(current.has);
  const sel = openId ? list.find((a) => a.id === openId) : undefined;
  const select = (a: InboundAppointment) => useSelectionStore.setState({ selectedAppointmentId: a.id });

  return (
    <section className="inbound-tab inbound-app">
      <div className="inbound-top">
        <span className="summary-line">
          Dzień {today}: {list.length} awizacji · palet w rezerwie {received} z {expected}
        </span>
        {noPutaway(vehicles) && <span className="warning-text">Żaden reach truck nie robi rozlokowania – sprawdzone palety zostaną w buforze.</span>}
      </div>
      <InboundWindowsEditor />

      <div className="inbound-columns">
        <div className="inbound-col">
          <div className="inbound-filters">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" aria-pressed={filter === f.id} className={filter === f.id ? 'is-active' : undefined} onClick={() => setFilter(f.id)}>
                {f.label} <span className="muted">{list.filter(f.has).length}</span>
              </button>
            ))}
          </div>
          <div className="inbound-head in-row">
            <span>dostawa</span>
            <span>przewoźnik</span>
            <span>okno</span>
            <span>przyjazd</span>
            <span>gdzie jest</span>
            <span>w rezerwie</span>
          </div>
          <div className="inbound-scroll">
            {shown.length === 0 && <p className="muted">Nic w tym widoku.</p>}
            {shown.map((a) => {
              const p = progress(a, world);
              const late = a.arrivedAt !== null && a.arrivedAt - a.slotStart > 30 * 60;
              const w = (n: number) => `${p.total ? (100 * n) / p.total : 0}%`;
              return (
                <div key={a.id} id={`in-${a.id}`} className={`in-row is-${a.status}${openId === a.id ? ' is-selected' : ''}`} onClick={() => select(a)}>
                  <strong>{a.id}</strong>
                  <span className="one-line muted">{a.carrier}</span>
                  <span>{hhmm(a.slotStart)}</span>
                  <span className={late ? 'warning-text' : undefined}>{a.arrivedAt !== null ? `${hhmm(a.arrivedAt)}${late ? ' !' : ''}` : '–'}</span>
                  <span className="one-line">{stageLabel(a, ramp(a))}</span>
                  <span className="in-progress" title={`rozładowane ${p.unloaded}, sprawdzone ${p.checked}, w rezerwie ${p.stored} z ${p.total}`}>
                    <span className="in-track">
                      <i className="is-unloaded" style={{ width: w(p.unloaded) }} />
                      <i className="is-checked" style={{ width: w(p.checked) }} />
                      <i className="is-stored" style={{ width: w(p.stored) }} />
                    </span>
                    <b>
                      {p.stored}/{p.total}
                    </b>
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="inbound-col inbound-detail">
          {!sel ? (
            <p className="muted">Kliknij dostawę na liście, żeby zobaczyć szczegóły.</p>
          ) : (
            <InboundDetail a={sel} world={world} stage={stageLabel(sel, ramp(sel))} plate={truckPlate(snapshot.seed, sel.id)}>
              <div className="assign">
                {sel.status !== 'planned' && sel.status !== 'closed' && (
                  <button type="button" onClick={() => showTruckInTablet(sel.id)} title="Decyzje o tym TIR-ze: „Plac” albo „Doki”">
                    {sel.truck?.stage === 'docked' || sel.truck?.stage === 'toDock' ? `Doki: ${sel.dockId}` : 'Plac'} ↗
                  </button>
                )}
                {sel.truck && sel.truck.stage !== 'gone' && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      focusPoint(sel.truck!.x, sel.truck!.y);
                    }}
                    title="Zamknij tablet i pokaż TIR-a na mapie"
                  >
                    📍 na mapie
                  </button>
                )}
              </div>
            </InboundDetail>
          )}
        </div>
      </div>
    </section>
  );
}

function InboundDetail({ a, world, stage, plate, children }: { a: InboundAppointment; world: SimWorldData; stage: string; plate: string; children: React.ReactNode }) {
  const p = progress(a, world);
  const late = a.arrivedAt !== null && a.arrivedAt - a.slotStart > 30 * 60;
  return (
    <div className="inbound-detail-body">
      <div className="row">
        <span className="doc-badge doc-pz">PZ</span>
        <strong>{a.id}</strong>
        {a.arrivedAt !== null && a.truck?.stage !== 'gone' && <span className="plate">{plate}</span>}
        <span className="muted">{a.carrier}</span>
      </div>
      <p className="inbound-stage">{stage}</p>
      <p className="muted">
        okno {hhmm(a.slotStart)}
        {a.arrivedAt !== null && (
          <span className={late ? 'warning-text' : undefined}>
            {' '}
            · przyjazd {hhmm(a.arrivedAt)}
            {late ? ' (spóźniony)' : ''}
          </span>
        )}
        {a.dockId && <> · dok {a.dockId}</>}
        {a.plannedDockId && !a.dockId && (
          <>
            {' '}
            · podpowiedź: dok {a.plannedDockId}
            {a.series ? ` (seria ${a.series})` : ''}
          </>
        )}
      </p>
      {children}
      <div className="bars">
        <Bar label="rozładowane" value={p.unloaded} total={p.total} />
        <Bar label="sprawdzone" value={p.checked} total={p.total} />
        <Bar label="w rezerwie" value={p.stored} total={p.total} />
      </div>
      <h5>Towar ({p.total} palet)</h5>
      <table className="inbound-goods">
        <tbody>
          {a.expected.map((l) => (
            <tr key={l.skuId}>
              <td>{world.skus[l.skuId]?.name ?? l.skuId}</td>
              <td className="num">{l.pallets} pal.</td>
            </tr>
          ))}
        </tbody>
      </table>
      {a.palletIds.length > 0 && (
        <>
          <h5>Palety</h5>
          <ul className="inbound-pallets">
            {a.palletIds.map((id) => {
              const pal = world.pallets[id];
              if (!pal) return null;
              const where = pal.carriedBy ? `wiezie ${pal.carriedBy}` : (pal.locationId ?? '–');
              return (
                <li key={id}>
                  <span className="mono">…{id.slice(-6)}</span> <span className="muted">{where}</span> · {PALLET_STATUS[pal.status] ?? pal.status}
                  {a.checkingPalletId === id && ' · w kontroli'}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
