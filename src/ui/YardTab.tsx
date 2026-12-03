// Zakładka „Plac” (etap 10a): portiernia i parkingi w rękach gracza. Wspólna lista TIR-ów
// dostaw i tras – przed rejestracją widać tylko tablicę, po rejestracji: kto, po co
// i czy na czas. Gracz podstawia pod dok, odstawia na parking albo na parking zewnętrzny.

import type { GateMode, YardTruck } from '../sim/model/types';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { DocksPanel } from './DocksPanel';
import { TruckCard, yardItems, type YardItem } from './TruckCard';

const MODES: { mode: GateMode; label: string; hint: string }[] = [
  { mode: 'manual', label: 'ręcznie', hint: 'Po rejestracji TIR czeka przy szlabanie, aż zdecydujesz: dok, parking albo parking zewnętrzny. Kolejka stoi za nim.' },
  { mode: 'parkAll', label: 'wszyscy na parking', hint: 'Portier wpuszcza każdego na parking; gdy pełny – odsyła na parking zewnętrzny.' },
  { mode: 'turnAway', label: 'nikogo nie wpuszczaj', hint: 'Portier rejestruje i odsyła każdego na parking zewnętrzny. Wezwanych wpuszcza na parking.' },
];
/** Schowany automat portiera – tylko z ?debug w adresie (próby i debugowanie). */
const AUTO_MODE = { mode: 'auto' as GateMode, label: 'automat', hint: 'Automat portiera (debug): wpuszcza, gdy jest miejsce, i sam wzywa z parkingu zewnętrznego.' };
const debug = typeof location !== 'undefined' && new URLSearchParams(location.search).has('debug');

export function YardTab() {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const appointments = useSimStore((s) => s.appointments);
  const routes = useSimStore((s) => s.routes);
  const setGateMode = useSimStore((s) => s.setGateMode);
  const setDispatchMode = useSimStore((s) => s.setDispatchMode);
  const setManual = useSimStore((s) => s.setManual);
  const focusPoint = useSelectionStore((s) => s.focusPoint);
  const selected = useSelectionStore((s) => s.selectedTruckId);

  if (!world || !snapshot) return null;

  const items = yardItems(appointments, routes);
  const at = (...stages: YardTruck['stage'][]) => items.filter((i) => stages.includes(i.truck.stage));
  const queue = at('gateQueue', 'arriving', 'gate')
    .filter((i) => i.truck.registeredAt == null)
    .sort((x, y) => (x.truck.queuedAt ?? 0) - (y.truck.queuedAt ?? 0));
  const deciding = items.filter((i) => i.truck.stage === 'gate' && i.truck.registeredAt != null);
  const parked = at('toParking', 'parked').sort((x, y) => (x.truck.parkingSpot ?? 0) - (y.truck.parkingSpot ?? 0));
  const outside = at('toExternal', 'external', 'returning');
  const modes = debug ? [...MODES, AUTO_MODE] : MODES;
  const current = modes.find((m) => m.mode === snapshot.gateMode) ?? AUTO_MODE;

  const card = (item: YardItem, extra?: string) => (
    <li key={item.id} id={`yard-${item.id}`} className={[extra, selected === item.id ? 'is-selected' : ''].filter(Boolean).join(' ') || undefined}>
      <TruckCard item={item} onLook={() => focusPoint(item.truck.x, item.truck.y)} />
    </li>
  );

  return (
    <section className="inbound-tab yard-tab">
      <h3>Plac – portiernia i parkingi</h3>
      <p className="summary-line">
        przy portierni {queue.length + deciding.length} · parking {parked.length}/{world.layout.yard.parking.length} · na zewnątrz {outside.length}
      </p>

      <div className="dispatch">
        <span>Portier:</span>
        <div className="segmented">
          {modes.map((m) => (
            <button key={m.mode} type="button" className={snapshot.gateMode === m.mode ? 'is-active' : undefined} onClick={() => setGateMode(m.mode)}>
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <p className="hint">{current.hint}</p>
      {debug && (
        <div className="assign debug-switches">
          <span>Automat (debug):</span>
          <label>
            <input type="checkbox" checked={snapshot.dispatchMode === 'auto'} onChange={(e) => setDispatchMode(e.target.checked ? 'auto' : 'manual')} /> doki
          </label>
          {(['palletTrucks', 'check', 'paperwork', 'putaway', 'replenish', 'picking', 'crew'] as const).map((k) => (
            <label key={k}>
              <input type="checkbox" checked={!snapshot.manual[k]} onChange={(e) => setManual({ ...snapshot.manual, [k]: !e.target.checked })} />{' '}
              {k === 'palletTrucks' ? 'paleciaki' : k === 'check' ? 'kontrola' : k === 'paperwork' ? 'biuro' : k === 'putaway' ? 'rozlokowanie' : k === 'replenish' ? 'uzupełnianie' : k === 'picking' ? 'podstrefy KP' : 'przesiadki ludzi'}
            </label>
          ))}
        </div>
      )}

      <h4>Czeka na Twoją decyzję</h4>
      {deciding.length === 0 && <p className="muted">Nikt.</p>}
      <ul className="appointments">{deciding.map((item) => card(item, 'is-deciding'))}</ul>

      <DocksPanel />

      <h4>Kolejka do portierni</h4>
      {queue.length === 0 && <p className="muted">Pusto.</p>}
      <ul className="appointments">{queue.map((item) => card(item))}</ul>

      <h4>Parking</h4>
      {parked.length === 0 && <p className="muted">Pusto.</p>}
      <ul className="appointments">{parked.map((item) => card(item))}</ul>

      <h4>Parking zewnętrzny</h4>
      {outside.length === 0 && <p className="muted">Nikt.</p>}
      <ul className="appointments">{outside.map((item) => card(item))}</ul>
    </section>
  );
}
