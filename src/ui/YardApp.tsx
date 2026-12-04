// Aplikacja „Plac” w tablecie (4.12, z zakładki „Plac” w pasku): portiernia i parkingi w rękach
// gracza. Cztery stałe kolumny w kolejności drogi TIR-a: czeka na decyzję, kolejka do portierni,
// parking, parking zewnętrzny. TIR-y pod dokami są w „Dokach”, nie tutaj.

import { useEffect } from 'react';
import type { GateMode, YardTruck } from '../sim/model/types';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';
import { TruckCard, yardItems, type YardItem } from './TruckCard';

const MODES: { mode: GateMode; label: string; hint: string }[] = [
  { mode: 'manual', label: 'ręcznie', hint: 'Po rejestracji TIR czeka przy szlabanie, aż zdecydujesz: dok, parking albo parking zewnętrzny. Kolejka stoi za nim.' },
  { mode: 'parkAll', label: 'wszyscy na parking', hint: 'Portier wpuszcza każdego na parking; gdy pełny – odsyła na parking zewnętrzny.' },
  { mode: 'turnAway', label: 'nikogo nie wpuszczaj', hint: 'Portier rejestruje i odsyła każdego na parking zewnętrzny. Wezwanych wpuszcza na parking.' },
];
/** Schowany automat portiera – tylko z ?debug w adresie (próby i debugowanie). */
const AUTO_MODE = { mode: 'auto' as GateMode, label: 'automat', hint: 'Automat portiera (debug): wpuszcza, gdy jest miejsce, i sam wzywa z parkingu zewnętrznego.' };
const debug = typeof location !== 'undefined' && new URLSearchParams(location.search).has('debug');

export function YardApp() {
  const world = useSimStore((s) => s.world);
  const snapshot = useSimStore((s) => s.snapshot);
  const appointments = useSimStore((s) => s.appointments);
  const routes = useSimStore((s) => s.routes);
  const setGateMode = useSimStore((s) => s.setGateMode);
  const setDispatchMode = useSimStore((s) => s.setDispatchMode);
  const setManual = useSimStore((s) => s.setManual);
  const focusPoint = useSelectionStore((s) => s.focusPoint);
  const selected = useSelectionStore((s) => s.selectedTruckId);
  const setOpen = useTabletStore((s) => s.setOpen);
  const focusTruck = useTabletStore((s) => s.focusTruck);

  // Klik w TIR-a na mapie: przewiń do jego karty i mrugnij nią raz (jak dok w „Dokach”).
  useEffect(() => {
    if (!focusTruck) return;
    const el = document.getElementById(`yard-${focusTruck.truckId}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.classList.remove('is-flash');
    void el.offsetWidth;
    el.classList.add('is-flash');
    useTabletStore.setState({ focusTruck: null });
  }, [focusTruck]);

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
  const parkingAll = world.layout.yard.parking.length;

  // Kolor karty według rodzaju (4.12, prośba gracza): dostawa (PZ) niebieska, po trasę (WZ) pomarańczowa
  // – jak w „Dokach”. Przed rejestracją nie wiadomo, po co przyjechał: karta szara.
  const kindClass = (item: YardItem) => {
    const t = item.truck;
    const registered = t.registeredAt != null || !['gateQueue', 'arriving', 'gate'].includes(t.stage);
    return registered ? (item.kind === 'inbound' ? 'is-pz' : 'is-wz') : '';
  };
  const card = (item: YardItem, extra?: string) => (
    <li key={item.id} id={`yard-${item.id}`} className={[extra, kindClass(item), selected === item.id ? 'is-selected' : ''].filter(Boolean).join(' ') || undefined}>
      <TruckCard
        item={item}
        onLook={() => {
          // Pokaż na mapie: tablet się chowa, kamera jedzie do TIR-a.
          setOpen(false);
          focusPoint(item.truck.x, item.truck.y);
        }}
      />
    </li>
  );

  const column = (title: string, list: YardItem[], empty: string, extra?: string, count = `${list.length}`) => (
    <div className="yard-col">
      <h4>
        {title} <span className="muted">({count})</span>
      </h4>
      <div className="yard-col-scroll">
        {list.length === 0 && <p className="muted">{empty}</p>}
        <ul className="appointments">{list.map((item) => card(item, extra))}</ul>
      </div>
    </div>
  );

  return (
    <section className="inbound-tab yard-tab yard-app">
      <div className="yard-top">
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
        <span className="summary-line">
          przy portierni {queue.length + deciding.length} · parking {parked.length}/{parkingAll} · na zewnątrz {outside.length}
        </span>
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

      <div className="yard-columns">
        {column('Czeka na decyzję', deciding, 'Nikt.')}
        {column('Kolejka do portierni', queue, 'Pusto.')}
        {column('Parking', parked, 'Pusto.', undefined, `${parked.length}/${parkingAll}`)}
        {column('Parking zewnętrzny', outside, 'Nikt.')}
      </div>
    </section>
  );
}
