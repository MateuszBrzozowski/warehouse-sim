// „Lokacja” i „Towar” w tablecie (4.12, dawniej zakładki bocznego paska). Klik w gniazdo na mapie
// otwiera „Lokację”; przy przenoszeniu palety tablet się chowa, żeby wskazać gniazdo na mapie.

import { memo, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import type { Location, Pallet, RackBay, Sku } from '../sim/model/types';
import { moveTargetProblem, refillsPickFace } from '../sim/systems/tasks';
import { pickFacesOf, putawayRating } from '../sim/wms/putaway';
import { formatClock, formatDate } from '../sim/time';
import { CATEGORY_LABELS } from '../sim/worldgen/catalog';
import { cartonsPerPallet } from '../sim/worldgen/skus';
import { INBOUND_ZONE, OUTBOUND_BUFFER_ZONE, OUTBOUND_ZONE } from '../sim/worldgen/warehouse';
import { ZONE_COLORS, ZONE_NAMES } from '../render/palette';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';
import { useWorldIndex, type WorldIndex } from '../store/worldIndex';
import './LocationPanel.css';

const TYPE_LABELS: Record<Location['type'], string> = {
  pick: 'Kompletacja',
  reserve: 'Rezerwa',
  buffer: 'Bufor',
  dock: 'Dok',
  staging: 'Pole odkładcze',
  quarantine: 'Kwarantanna',
  handover: 'Przekazanie palety (P&D)',
};

const fmt = (n: number) => n.toLocaleString('pl-PL');

// --- Lokacja ---

export function LocationApp() {
  const world = useSimStore((s) => s.world);
  const index = useWorldIndex();
  const selectedBayId = useSelectionStore((s) => s.selectedBayId);
  const selectedLocationId = useSelectionStore((s) => s.selectedLocationId);

  const bay = selectedBayId ? world?.layout.bays[selectedBayId] : undefined;
  const location = selectedLocationId ? world?.locations[selectedLocationId] : undefined;

  return (
    <div className="loc-app">
      <div className="loc-main">
        <MoveBanner />
        <GoToForm />
        {world && bay ? (
          <BayGrid bay={bay} selectedId={selectedLocationId} />
        ) : (
          <p className="hint">Kliknij gniazdo regału na mapie albo wpisz adres, np. B-07-023-2-1.</p>
        )}
      </div>
      <div className="loc-side">
        {world && bay && location ? (
          <LocationDetails location={location} bay={bay} />
        ) : (
          <>
            {world && bay && <p className="hint">Kliknij lokację w siatce – tu pojawią się jej szczegóły i paleta.</p>}
            {index && <WarehouseSummary index={index} />}
          </>
        )}
      </div>
    </div>
  );
}

/** Baner trybu „Przenieś paletę”: którą paletę przenosimy i jak wyjść (Anuluj / Esc). */
function MoveBanner() {
  const world = useSimStore((s) => s.world);
  const palletId = useSelectionStore((s) => s.moveSourcePalletId);
  const cancelMove = useSelectionStore((s) => s.cancelMove);
  const goToLocation = useSelectionStore((s) => s.goToLocation);
  const closeTablet = useTabletStore((s) => s.setOpen);
  // Inne gniazdo wskazuje się na mapie – tablet się chowa (Esc na mapie rezygnuje z przenoszenia).
  const pickOnMap = (
    <button type="button" onClick={() => closeTablet(false)} title="Schowaj tablet i kliknij gniazdo na mapie">
      Inne gniazdo na mapie
    </button>
  );

  const tasks = useSimStore((s) => s.tasks);
  if (!palletId || !world) return null;
  const pallet = world.pallets[palletId];
  const sku = pallet?.skuId ? world.skus[pallet.skuId] : undefined;
  const putaway = tasks.find((t) => t.type === 'putaway' && t.status === 'open' && t.palletId === palletId);
  if (putaway) {
    return (
      <div className="move-banner">
        <p>
          Wskazujesz miejsce dla palety <strong>{sku?.name ?? palletId}</strong> z bufora <span className="mono">{pallet?.locationId ?? '–'}</span>.
        </p>
        <p>
          WMS proponuje{' '}
          <button type="button" className="small mono" onClick={() => putaway.toLocationId && goToLocation(putaway.toLocationId)}>
            {putaway.toLocationId}
          </button>
          {' '}<span className="rating rating-wms">(niebieska obwódka na planie)</span>.
        </p>
        {sku && (
          <p>
            Miejsce kompletacyjne:{' '}
            {pickFacesOf(world, sku.id).map((l) => (
              <button key={l.id} type="button" className="small mono" onClick={() => goToLocation(l.id)} title="Pokaż gniazdo kompletacyjne tego towaru">
                {l.id}
              </button>
            ))}{' '}
            <span className="rating rating-pick">(fioletowa obwódka)</span>
          </p>
        )}
        <p>Kliknij zieloną lokację w rezerwie albo wybierz inne gniazdo na mapie. Pasek pod lokacją: zielony – blisko kompletacji, żółty – sąsiednia aleja, czerwony – daleko.</p>
        <div className="move-actions">
          {pickOnMap}
          <button type="button" onClick={cancelMove}>
            Anuluj
          </button>
        </div>
      </div>
    );
  }
  // Miejsce kompletacyjne tego towaru, które najbardziej potrzebuje palety (najmniej kartonów) –
  // tam zwykle odstawia się paletę z rezerwy.
  const fromPick = pallet?.locationId ? world.locations[pallet.locationId]?.type === 'pick' : false;
  const cartonsOn = (l: Location) => l.palletIds.reduce((n, id) => n + (world.pallets[id]?.lines.reduce((t, x) => t + x.cartons, 0) ?? 0), 0);
  const home = sku && !fromPick ? Object.values(world.locations).filter((l) => l.type === 'pick' && l.pickSku?.skuId === sku.id).sort((a, b) => cartonsOn(a) - cartonsOn(b) || (a.id < b.id ? -1 : 1))[0] : undefined;
  return (
    <div className="move-banner">
      <p>
        Przenosisz paletę <strong>{sku?.name ?? palletId}</strong> z <span className="mono">{pallet?.locationId ?? '–'}</span>.
      </p>
      <p>Kliknij zieloną lokację w siatce albo wybierz inne gniazdo na mapie.</p>
      {home && (
        <p>
          Miejsce kompletacyjne:{' '}
          <button type="button" className="small mono" onClick={() => goToLocation(home.id)} title="Pokaż gniazdo – paleta tam uzupełni półkę">
            {home.id}
          </button>
        </p>
      )}
      <VehiclePicker />
      <div className="move-actions">
        {pickOnMap}
        <button type="button" onClick={cancelMove}>
          Anuluj
        </button>
      </div>
    </div>
  );
}

/** Wybór wózka do ręcznego przeniesienia: najbliższy wolny albo konkretny (zadanie czeka na niego). */
function VehiclePicker() {
  const vehicles = useSimStore((s) => s.vehicles);
  const tasks = useSimStore((s) => s.tasks);
  const moveVehicleId = useSelectionStore((s) => s.moveVehicleId);
  const setMoveVehicle = useSelectionStore((s) => s.setMoveVehicle);
  const trucks = vehicles.filter((v) => v.type === 'reachTruck');

  const describe = (id: string) => {
    const v = trucks.find((x) => x.id === id);
    if (!v) return id;
    const current = v.taskId ? tasks.find((t) => t.id === v.taskId) : undefined;
    const target = current?.toLocationId ? aisleOf(current.toLocationId) : null;
    const queued = tasks.filter((t) => t.status === 'open' && t.preferredVehicleId === id).length;
    const state = current ? `pracuje${target ? ` w ${target}` : ''}` : 'wolny';
    return `${id} – ${state}${queued ? `, w kolejce ${queued}` : ''}`;
  };

  return (
    <label className="vehicle-picker">
      Wózek:{' '}
      <select value={moveVehicleId ?? ''} onChange={(e) => setMoveVehicle(e.target.value || null)}>
        <option value="">najbliższy wolny</option>
        {trucks.map((v) => (
          <option key={v.id} value={v.id}>
            {describe(v.id)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Aleja z adresu lokacji: "B-07-023-2-1" → "B-07". */
function aisleOf(locationId: string): string | null {
  const parts = locationId.split('-');
  return parts.length >= 2 ? `${parts[0]}-${parts[1]}` : null;
}

function WarehouseSummary({ index }: { index: WorldIndex }) {
  const s = index.stats;
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '–');
  return (
    <section className="summary">
      <h3>Stan magazynu</h3>
      <dl>
        <Row k="Asortyment" v={`${fmt(s.skus)} SKU`} />
        <Row k="Palety na stanie" v={fmt(s.pallets)} />
        <Row k="Zapełnienie rezerwy" v={`${pct(s.reserveUsed, s.reserveTotal)} (${fmt(s.reserveUsed)} / ${fmt(s.reserveTotal)})`} />
        <Row k="Lokacje kompletacyjne" v={`${fmt(s.pickUsed)} / ${fmt(s.pickTotal)} zajęte`} />
      </dl>
    </section>
  );
}

function GoToForm() {
  const goToAddress = useSelectionStore((s) => s.goToAddress);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const result = goToAddress(value);
    if (result === 'invalid') setError('Zły format. Przykład: B-07-023-2-1 albo B-07-023.');
    else if (result === 'notFound') setError('Nie ma takiej lokacji w hali.');
    else setError(null);
  };

  return (
    <form className="search" onSubmit={onSubmit}>
      <label htmlFor="goto-input">Idź do lokacji</label>
      <div className="search-row">
        <input
          id="goto-input"
          className="mono"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="B-07-023-2-1"
          spellCheck={false}
          autoComplete="off"
        />
        <button type="submit">Idź</button>
      </div>
      {error && <p className="search-error">{error}</p>}
    </form>
  );
}

function BayGrid({ bay, selectedId }: { bay: RackBay; selectedId: string | null }) {
  const world = useSimStore((s) => s.world)!;
  const tasks = useSimStore((s) => s.tasks);
  const movePallet = useSimStore((s) => s.movePallet);
  const retargetPutaway = useSimStore((s) => s.retargetPutaway);
  const selectLocation = useSelectionStore((s) => s.selectLocation);
  const moveSourceId = useSelectionStore((s) => s.moveSourcePalletId);
  const cancelMove = useSelectionStore((s) => s.cancelMove);
  const moveVehicleId = useSelectionStore((s) => s.moveVehicleId);
  const goToAddress = useSelectionStore((s) => s.goToAddress);
  const closeTablet = useTabletStore((s) => s.setOpen);
  const showOnMap = () => {
    closeTablet(false);
    // Pełny adres zaznaczonej lokacji – zostaje zaznaczona, a jej towar podświetlony na mapie.
    goToAddress(selectedId ?? bay.id);
  };
  const moveSource = moveSourceId ? world.pallets[moveSourceId] : undefined;
  const moveSku = moveSource?.skuId ? world.skus[moveSource.skuId] : undefined;
  // Paleta z bufora czeka na rozlokowanie: gracz zmienia miejsce wskazane przez WMS (etap 10b).
  const putawayRetarget = !!moveSource && tasks.some((t) => t.type === 'putaway' && t.status === 'open' && t.palletId === moveSource.id);
  const palletsInTasks = new Set(tasks.map((t) => t.palletId));
  const openPutaways = new Set(tasks.filter((t) => t.type === 'putaway' && t.status === 'open').map((t) => t.palletId));
  // Paleta na P&D: dalsza część palety (kompletacja w następnej podstrefie) – czeka albo ktoś ją bierze.
  const nextLegOf = new Map(tasks.filter((t) => t.type === 'pick' && t.palletId).map((t) => [t.palletId!, t]));
  const locs = bay.locationIds.map((id) => world.locations[id]).filter((l): l is Location => !!l);
  const levels = [...new Set(locs.map((l) => l.level))].sort((a, b) => b - a);
  const positions = [...new Set(locs.map((l) => l.position))].sort((a, b) => a - b);
  const byKey = new Map(locs.map((l) => [`${l.level}-${l.position}`, l]));

  return (
    <section>
      <header className="bay-header">
        <span className="swatch" style={{ background: ZONE_COLORS[bay.zone] }} />
        <div>
          <h2>{bay.id}</h2>
          <p>
            {ZONE_NAMES[bay.zone] ?? `Strefa ${bay.zone}`} · {bay.zone === INBOUND_ZONE || bay.zone === OUTBOUND_ZONE ? 'dok' : bay.zone === OUTBOUND_BUFFER_ZONE ? 'pole' : 'aleja'} {bay.aisle} · strona{' '}
            {bay.side === 'left' ? 'lewa' : 'prawa'}
          </p>
        </div>
        <button type="button" className="small bay-on-map" onClick={showOnMap} title="Zamknij tablet i pokaż gniazdo na mapie (z podświetlonym towarem zaznaczonej lokacji)">
          📍 na mapie
        </button>
      </header>

      <table className="bay-grid">
        <thead>
          <tr>
            <th>Poziom</th>
            {positions.map((p) => (
              <th key={p}>poz. {p}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {levels.map((level) => (
            <tr key={level}>
              <th>{level}</th>
              {positions.map((position) => {
                const loc = byKey.get(`${level}-${position}`);
                if (!loc) return <td key={position} />;
                const pallet = loc.palletIds[0] ? world.pallets[loc.palletIds[0]] : undefined;
                const sku = pallet?.skuId ? world.skus[pallet.skuId] : undefined;
                // W trybie przenoszenia: czy wybrana paleta może tu trafić, a jeśli nie – dlaczego.
                const problem = moveSource
                  ? putawayRetarget && loc.type !== 'reserve'
                    ? 'Paletę z przyjęcia odstawia się do rezerwy (poziomy 1–5).'
                    : moveTargetProblem(moveSource, moveSku, loc, !putawayRetarget)
                  : null;
                const rating = putawayRetarget && moveSource && !problem ? putawayRating(world, moveSource, loc) : null;
                // Miejsce kompletacyjne tego towaru – tu paleta uzupełni półkę (resztki przejdą na nią).
                // Przy rozlokowaniu miejsce kompletacyjne tylko się pokazuje (punkt odniesienia), paleta jedzie do rezerwy.
                const home = !!moveSource && (putawayRetarget ? loc.pickSku?.skuId === moveSource.skuId : refillsPickFace(moveSource, loc));
                const classes = [
                  'cell',
                  loc.type,
                  pallet ? 'is-occupied' : '',
                  loc.id === selectedId ? 'is-selected' : '',
                  loc.blocked ? 'is-blocked' : '',
                  moveSource ? (problem ? 'is-invalid' : 'is-target') : '',
                  home ? 'is-home' : '',
                  rating ? `rating-${rating.level}` : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                const leg = loc.type === 'handover' && pallet ? nextLegOf.get(pallet.id) : undefined;
                const state = leg
                  ? leg.status === 'open'
                    ? `czeka na ${leg.aisle}`
                    : `bierze ${leg.assignedTo}`
                  : loc.reservedByTaskId
                  ? 'rezerw.'
                  : pallet
                    ? palletsInTasks.has(pallet.id)
                      ? openPutaways.has(pallet.id)
                        ? 'do rozlok.'
                        : 'w zadaniu'
                      : `${pallet.lines.reduce((s, x) => s + x.cartons, 0)} kart.`
                    : 'pusta';
                const onClick = () => {
                  if (moveSource && !problem) {
                    if (putawayRetarget) retargetPutaway(moveSource.id, loc.id);
                    else movePallet(moveSource.id, loc.id, moveVehicleId ?? undefined);
                    cancelMove();
                    selectLocation(loc.id);
                    return;
                  }
                  // Ponowny klik w zaznaczoną lokację ją odznacza (wraca podpowiedź i stan magazynu).
                  selectLocation(loc.id === selectedId && !moveSource ? null : loc.id);
                };
                const title = [
                  loc.id,
                  sku?.name,
                  home && (putawayRetarget ? 'Miejsce kompletacyjne tego towaru.' : 'Miejsce kompletacyjne tego towaru: paleta uzupełni półkę, resztki przejdą na nią.'),
                  moveSource && problem,
                  rating && `Ocena: ${rating.text}`,
                ]
                  .filter(Boolean)
                  .join('\n');
                return (
                  <td key={position}>
                    <button type="button" className={classes} onClick={onClick} title={title}>
                      <span className="cell-state">{state}</span>
                      <span className="cell-sub">{sku ? shortName(sku) : `≤ ${loc.maxHeightCm} cm`}</span>
                      {home && <span className="cell-home">kompletacja</span>}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Pierwsze słowo nazwy, żeby zmieściło się w komórce. */
function shortName(sku: Sku): string {
  return sku.name.split(' ')[0];
}

function LocationDetails({ location: l, bay }: { location: Location; bay: RackBay }) {
  const world = useSimStore((s) => s.world)!;
  const selectSku = useSelectionStore((s) => s.selectSku);
  const pallets = l.palletIds.map((id) => world.pallets[id]).filter((p): p is Pallet => !!p);
  const onShelf = pallets.reduce((s, p) => s + p.lines.reduce((t, x) => t + x.cartons, 0), 0);
  const pickSku = l.pickSku ? world.skus[l.pickSku.skuId] : undefined;
  const routes = useSimStore((s) => s.routes);
  // Pole odkładcze (przed bramą "WZ-03" albo w buforze "WB-07") należy do trasy, która je teraz ma.
  const fieldId = `${l.zone}-${String(l.aisle).padStart(2, '0')}`;
  const fieldRoute = l.type === 'staging' ? routes.find((r) => r.status === 'released' && !r.fieldReleased && r.fieldId === fieldId) : undefined;

  return (
    <section className="details">
      <h3 className="mono">{l.id}</h3>
      <dl>
        <Row k="Typ" v={TYPE_LABELS[l.type]} />
        <Row k="Strefa" v={ZONE_NAMES[l.zone] ?? l.zone} />
        <Row k="Aleja / kolumna" v={`${l.aisle} / ${l.column} (${bay.side === 'left' ? 'lewa' : 'prawa'})`} />
        <Row k="Poziom / pozycja" v={`${l.level === 0 ? '0 – podłoga' : l.level} / ${l.position}`} />
        <Row k="Maks. wysokość palety" v={`${l.maxHeightCm} cm`} />
        <Row k="Nośność" v={`${l.maxWeightKg} kg`} />
        {l.blocked && <Row k="Zablokowana" v="tak" />}
        {fieldRoute && <Row k="Pole trasy" v={`${fieldRoute.id} ${fieldRoute.name}, cut-off ${formatClock(fieldRoute.cutoff).slice(0, 5)}`} />}
      </dl>

      {l.pickSku && pickSku && (
        <div className="subsection">
          <h4>Przypisany towar (kompletacja)</h4>
          <button type="button" className="link" onClick={() => selectSku(pickSku.id)}>
            {pickSku.name}
          </button>
          <dl>
            <Row k="Na półce" v={`${onShelf} kart. (pełna paleta: ${cartonsPerPallet(pickSku)})`} />
            {l.reservedByTaskId && <Row k="Uzupełnienie" v={`w drodze (${l.reservedByTaskId})`} />}
          </dl>
          <PickFaces location={l} />
          <PickThresholds key={`${l.id}-${l.pickSku.min}-${l.pickSku.max}`} location={l} />
        </div>
      )}

      {pallets.length > 0 ? pallets.map((p) => <PalletDetails key={p.id} pallet={p} />) : <p className="hint">Lokacja jest pusta.</p>}
    </section>
  );
}

/**
 * Miejsca kompletacyjne towaru: ile sąsiednich pozycji w tym gnieździe (poziom 0) ma ten towar.
 * Każde miejsce to jedna paleta. Najszybsze towary WMS dostają 2–3 miejsca od startu.
 */
function PickFaces({ location: l }: { location: Location }) {
  const world = useSimStore((s) => s.world)!;
  const setPickFaces = useSimStore((s) => s.setPickFaces);
  const faces = Object.values(world.locations)
    .filter((x) => x.type === 'pick' && x.zone === l.zone && x.aisle === l.aisle && x.column === l.column && x.pickSku?.skuId === l.pickSku!.skuId)
    .sort((a, b) => a.position - b.position);
  const current = faces.length;
  return (
    <div className="thresholds">
      <span title="Ile sąsiednich miejsc na dole w tym gnieździe ma ten towar (każde na jedną paletę). Szybki towar na kilku miejscach: kompletator bierze ze wszystkich, stojąc w jednym miejscu, a reach truck dokłada paletę na wolne miejsce, zanim poprzednia się skończy. Dodać można tylko wolne miejsce obok.">
        Miejsca w gnieździe:
      </span>
      <div className="segmented">
        {[1, 2, 3].map((n) => (
          <button key={n} type="button" className={n === current ? 'is-active' : undefined} onClick={() => n !== current && setPickFaces(l.id, n)}>
            {n}
          </button>
        ))}
      </div>
      {current > 1 && <span className="muted">poz. {faces.map((f) => f.position).join(', ')}</span>}
    </div>
  );
}

/** Progi uzupełniania półki: min – kiedy WMS zleca uzupełnienie, max – ile kartonów zmieści półka po uzupełnieniu. */
function PickThresholds({ location: l }: { location: Location }) {
  const setPickThresholds = useSimStore((s) => s.setPickThresholds);
  const [min, setMin] = useState(String(l.pickSku!.min));
  const [max, setMax] = useState(String(l.pickSku!.max));
  const changed = Number(min) !== l.pickSku!.min || Number(max) !== l.pickSku!.max;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setPickThresholds(l.id, Number(min), Number(max));
  };
  return (
    <form className="thresholds" onSubmit={submit}>
      <label title="Gdy na półce zostanie tyle kartonów (licząc te, które zaplanowana kompletacja zaraz zabierze), WMS zleca uzupełnienie z rezerwy.">
        min <input type="number" min={1} value={min} onChange={(e) => setMin(e.target.value)} />
      </label>
      <label title="Ile kartonów zmieści półka. Uzupełnienie jedzie tylko wtedy, gdy stan + nowa paleta nie przekroczą max.">
        max <input type="number" min={2} value={max} onChange={(e) => setMax(e.target.value)} />
      </label>
      <button type="submit" disabled={!changed}>
        Zapisz
      </button>
    </form>
  );
}

function PalletDetails({ pallet }: { pallet: Pallet }) {
  const world = useSimStore((s) => s.world)!;
  const tasks = useSimStore((s) => s.tasks);
  const selectSku = useSelectionStore((s) => s.selectSku);
  const startMove = useSelectionStore((s) => s.startMove);
  const moveSourceId = useSelectionStore((s) => s.moveSourcePalletId);
  const line = pallet.lines[0];
  const sku = line ? world.skus[line.skuId] : undefined;
  const full = sku ? cartonsPerPallet(sku) : 0;
  const task = tasks.find((t) => t.palletId === pallet.id);
  const goToLocation = useSelectionStore((s) => s.goToLocation);
  const manualPutaway = useSimStore((s) => !!s.snapshot?.manual.putaway);
  const putawayTarget = task?.type === 'putaway' && task.toLocationId ? world.locations[task.toLocationId] : undefined;
  const rating = putawayTarget ? putawayRating(world, pallet, putawayTarget) : null;
  const vehicles = useSimStore((s) => s.vehicles);
  const putters = task?.type === 'putaway' && task.putawayOf ? vehicles.filter((v) => v.putawayAppointmentId === task.putawayOf).map((v) => v.id) : [];
  const noPlace = !task && pallet.status === 'checked' && pallet.locationId && world.locations[pallet.locationId]?.type === 'buffer';

  return (
    <div className="subsection">
      <div className="subsection-head">
        <h4>Paleta</h4>
        {task?.type === 'putaway' && task.status === 'open' && manualPutaway ? (
          <button type="button" className="small" disabled={moveSourceId === pallet.id} onClick={() => startMove(pallet.id)} title="Nie sugeruj się WMS-em: wskaż gniazdo i lokację w rezerwie">
            Wskaż inne miejsce
          </button>
        ) : task ? (
          <span className="badge">{task.status === 'open' ? 'czeka na wózek' : 'w trakcie przenoszenia'}</span>
        ) : (
          <button type="button" className="small" disabled={moveSourceId === pallet.id} onClick={() => startMove(pallet.id)}>
            Przenieś paletę
          </button>
        )}
      </div>
      <dl>
        <Row k="SSCC" v={<span className="mono">{pallet.id}</span>} />
        {sku && (
          <Row
            k="Towar"
            v={
              <button type="button" className="link" onClick={() => selectSku(sku.id)}>
                {sku.name}
              </button>
            }
          />
        )}
        {line && <Row k="Kartony" v={`${line.cartons} z ${full}${line.cartons < full ? ' (napoczęta)' : ''}`} />}
        {line && <Row k="Partia" v={<span className="mono">{line.batch}</span>} />}
        {line && <Row k="Najlepiej spożyć przed" v={formatDate(line.bestBefore)} />}
        <Row k="Wysokość / waga" v={`${pallet.heightCm} cm / ${pallet.weightKg} kg`} />
        {putawayTarget && rating && (
          <Row
            k={task?.manualTarget ? 'Rozlokowanie (Twój wybór)' : task?.status === 'open' ? 'WMS proponuje' : 'Rozlokowanie (WMS)'}
            v={
              <>
                <button type="button" className="link mono" onClick={() => goToLocation(putawayTarget.id)}>
                  {putawayTarget.id}
                </button>{' '}
                <span className={`rating rating-${rating.level}`}>{rating.text}</span>
                {!task?.manualTarget && task?.status === 'open' && (
                  <span className="muted" title="WMS wskazuje miejsce ostatecznie, gdy reach truck bierze paletę – patrzy wtedy, w których alejach pracują wózki."> · ostatecznie przy pobraniu</span>
                )}
              </>
            }
          />
        )}
        {task?.type === 'putaway' && task.status === 'open' && manualPutaway && (
          <Row
            k="Reach truck"
            v={
              putters.length > 0 ? (
                `przydzielony: ${putters.join(', ')}`
              ) : (
                <span className="warning-text">nikt – przydziel go w Plac → Doki, dostawa {task.putawayOf}</span>
              )
            }
          />
        )}
        {noPlace && <Row k="Rozlokowanie" v={<span className="warning-text">brak wolnego miejsca w rezerwie</span>} />}
      </dl>
    </div>
  );
}

// --- Towar ---

export function SkuApp() {
  const world = useSimStore((s) => s.world);
  const index = useWorldIndex();
  const selectedSkuId = useSelectionStore((s) => s.selectedSkuId);
  const selectSku = useSelectionStore((s) => s.selectSku);
  const [query, setQuery] = useState('');
  const [zone, setZone] = useState<string>('all');
  const skus = world?.skus;

  // Lista liczy się od nowa tylko przy zmianie szukania albo filtra – nie z każdą migawką (towary się nie zmieniają).
  // Strefę bierzemy z miejsca kompletacyjnego w chwili otwarcia zakładki (slotting zmienia się rzadko).
  const rows = useMemo(() => skuRows(skus), [skus]);
  const zones = useMemo(() => [...new Set(rows.map((r) => r.zone).filter((z): z is string => !!z))].sort(), [rows]);
  const shown = useMemo(() => {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter((r) => (zone === 'all' || r.zone === zone || (zone === 'none' && !r.zone)) && tokens.every((t) => r.text.includes(t)));
  }, [rows, query, zone]);

  if (!world || !index) return <p className="hint">Generowanie magazynu…</p>;
  const sku = selectedSkuId ? world.skus[selectedSkuId] : undefined;
  const count = (z: string) => rows.filter((r) => (z === 'none' ? !r.zone : r.zone === z)).length;

  return (
    <div className="sku-app">
      <div className="sku-side">
        <div className="search">
          <label htmlFor="sku-input">Szukaj towaru</label>
          <input
            id="sku-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="np. sok jabłkowy albo 100234"
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <div className="segmented sku-zones" role="group" aria-label="Strefa kompletacji">
          <button type="button" className={zone === 'all' ? 'is-active' : undefined} onClick={() => setZone('all')}>
            Wszystkie {rows.length}
          </button>
          {zones.map((z) => (
            <button key={z} type="button" className={zone === z ? 'is-active' : undefined} onClick={() => setZone(z)} title={ZONE_NAMES[z] ?? z}>
              Strefa {z} {count(z)}
            </button>
          ))}
          {count('none') > 0 && (
            <button type="button" className={zone === 'none' ? 'is-active' : undefined} onClick={() => setZone('none')} title="Towary bez miejsca kompletacyjnego">
              Bez miejsca {count('none')}
            </button>
          )}
        </div>
        <h4 className="list-title">
          {shown.length} {shown.length === 1 ? 'towar' : 'towarów'} · od najszybciej rotujących
        </h4>
        <SkuList rows={shown} selectedId={selectedSkuId} onSelect={selectSku} />
      </div>
      <div className="sku-main">
        {sku ? <SkuCard sku={sku} index={index} /> : <p className="hint">Wybierz towar z listy albo wyszukaj go po nazwie lub numerze.</p>}
      </div>
    </div>
  );
}

interface SkuRow {
  sku: Sku;
  text: string;
  /** Strefa miejsca kompletacyjnego (A, B, C) albo null – towar bez miejsca. */
  zone: string | null;
  pickId: string | null;
}

function skuRows(skus: Record<string, Sku> | undefined): SkuRow[] {
  const world = useSimStore.getState().world;
  if (!skus || !world) return [];
  const pickOf = new Map<string, Location>();
  for (const l of Object.values(world.locations)) if (l.pickSku && !pickOf.has(l.pickSku.skuId)) pickOf.set(l.pickSku.skuId, l);
  return Object.values(skus)
    .sort((a, b) => b.avgDailyCartons - a.avgDailyCartons)
    .map((sku) => {
      const pick = pickOf.get(sku.id);
      return { sku, text: `${sku.id} ${sku.name}`.toLowerCase(), zone: pick?.zone ?? null, pickId: pick?.id ?? null };
    });
}

/** Cała lista towarów – w memo, bo ma kilka tysięcy wierszy i nie zależy od migawki. */
const SkuList = memo(function SkuList({ rows, selectedId, onSelect }: { rows: SkuRow[]; selectedId: string | null; onSelect: (id: string) => void }) {
  return (
    <ul className="sku-list sku-list-all">
      {rows.map(({ sku: s, pickId }) => (
        <li key={s.id}>
          <button type="button" className={s.id === selectedId ? 'is-selected' : undefined} onClick={() => onSelect(s.id)}>
            <span className={`abc abc-${s.abcClass}`} title={`Klasa rotacji ${s.abcClass}`}>
              {s.abcClass}
            </span>
            <span className="sku-name">{s.name}</span>
            <span className="sku-pick mono">{pickId ? pickId.slice(0, 4) : '–'}</span>
            <span className="sku-speed" title="Średnie zejście, kartony na dzień">
              {fmt(s.avgDailyCartons)}/d
            </span>
          </button>
        </li>
      ))}
      {rows.length === 0 && <li className="hint">Nic nie znaleziono.</li>}
    </ul>
  );
});

function SkuCard({ sku, index }: { sku: Sku; index: WorldIndex }) {
  const goTo = useSelectionStore((s) => s.goToAddress);
  const openApp = useTabletStore((s) => s.openApp);
  const closeTablet = useTabletStore((s) => s.setOpen);
  const focusPoint = useSelectionStore((s) => s.focusPoint);
  // Kamera na miejsce kompletacyjne (bez zaznaczania gniazda – podświetlenie towaru zostaje czytelne).
  const showOnMap = () => {
    closeTablet(false);
    const firstReserve = pallets[0]?.locationId;
    const at = pick ?? (firstReserve ? useSimStore.getState().world?.locations[firstReserve] : undefined);
    if (at) focusPoint(at.x, at.y);
  };
  // Adres z karty towaru – „Lokacja” na tym gnieździe (mapa też się na nie ustawia).
  const goToAddress = (id: string) => {
    goTo(id);
    openApp('location');
  };
  const pallets = index.palletsBySku.get(sku.id) ?? [];
  const pick = index.pickBySku.get(sku.id);
  const cartons = pallets.reduce((s, p) => s + (p.lines[0]?.cartons ?? 0), 0);
  const perPallet = cartonsPerPallet(sku);
  const reserve = pallets.filter((p) => p.locationId !== pick?.id);
  const shown = reserve.slice(0, 12);

  return (
    <section className="details sku-card">
      <div className="sku-card-head">
        <h3>{sku.name}</h3>
        <button type="button" className="small" onClick={showOnMap} title="Zamknij tablet i pokaż towar na mapie: fioletowe – miejsce kompletacyjne, zielone – rezerwa">
          📍 na mapie
        </button>
      </div>
      <p className="sku-meta">
        <span className="mono">{sku.id}</span> · {CATEGORY_LABELS[sku.category]} ·{' '}
        <span className={`abc abc-${sku.abcClass}`}>{sku.abcClass}</span>
        {sku.hazardous && <span className="hazard">niebezpieczny</span>}
      </p>
      <dl>
        <Row k="Sztuk w kartonie" v={sku.unitsPerCarton} />
        <Row k="Paleta" v={`${perPallet} kart. (${sku.layersPerPallet} warstw × ${sku.cartonsPerLayer})`} />
        <Row k="Wysokość / waga palety" v={`${sku.palletHeightCm} cm / ${Math.round(25 + perPallet * sku.cartonWeightKg)} kg`} />
        <Row k="Przydatność" v={`${sku.shelfLifeDays} dni`} />
        <Row k="Średnie zejście" v={`${fmt(sku.avgDailyCartons)} kart./dzień (≈ ${(sku.avgDailyCartons / perPallet).toFixed(1)} pal.)`} />
        <Row k="Zapas" v={`${fmt(cartons)} kart. na ${pallets.length} pal. (≈ ${(cartons / sku.avgDailyCartons).toFixed(1)} dnia)`} />
      </dl>

      <div className="subsection">
        <h4>Lokacja kompletacyjna</h4>
        {pick ? (
          <button type="button" className="link mono" onClick={() => goToAddress(pick.id)}>
            {pick.id}
          </button>
        ) : (
          <p className="hint">Brak – towar nie ma miejsca do kompletacji.</p>
        )}
      </div>

      <div className="subsection">
        <h4>Rezerwa ({reserve.length} pal.)</h4>
        <div className="loc-chips">
          {shown.map((p) => (
            <button key={p.id} type="button" className="chip mono" onClick={() => goToAddress(p.locationId!)}>
              {p.locationId}
            </button>
          ))}
          {reserve.length > shown.length && <span className="hint">i {reserve.length - shown.length} więcej</span>}
        </div>
      </div>
    </section>
  );
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}
