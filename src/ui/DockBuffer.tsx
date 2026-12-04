// Bufor przyjęć przed dokiem PZ (dawniej w okienku doku na planie, od 4.12 rozwijany w „Dokach”
// w tablecie): palety po kolei od strony alei głównej, czy sprawdzone, dokąd jadą (WMS albo wybór
// gracza) z oceną, kto je wiezie – i „Wskaż inne miejsce”.

import type { Id, Layout, Location, Pallet } from '../sim/model/types';
import { putawayRating } from '../sim/wms/putaway';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';

const cache = new WeakMap<Layout, Map<number, Id[]>>();

/** Lokacje bufora przed każdym dokiem PZ (numer doku → id), od strony alei głównej – liczone raz na halę. */
export function bufferIdsByDock(layout: Layout, locations: Record<Id, Location>): Map<number, Id[]> {
  let map = cache.get(layout);
  if (!map) {
    map = new Map();
    const list = Object.values(locations).filter((l) => l.type === 'buffer');
    list.sort((a, b) => b.x - a.x || (a.id < b.id ? -1 : 1));
    for (const l of list) {
      if (!map.has(l.aisle)) map.set(l.aisle, []);
      map.get(l.aisle)!.push(l.id);
    }
    cache.set(layout, map);
  }
  return map;
}

/** Wolne miejsca i palety w buforze doku. */
export function bufferState(locations: Location[]): { free: number; total: number; pallets: number } {
  return {
    total: locations.length,
    free: locations.filter((l) => l.palletIds.length === 0 && !l.reservedByTaskId).length,
    pallets: locations.reduce((n, l) => n + l.palletIds.length, 0),
  };
}

export function DockBuffer({ locations }: { locations: Location[] }) {
  const world = useSimStore((s) => s.world);
  const manual = useSimStore((s) => !!s.snapshot?.manual.putaway);
  if (!world) return null;
  const pallets = locations.flatMap((l) => l.palletIds.map((id) => world.pallets[id]).filter(Boolean));
  return (
    <div className="dock-buffer">
      {pallets.length === 0 && <p className="muted">Bufor jest pusty.</p>}
      <ul className="dock-popup-buffer">
        {pallets.map((p) => (
          <BufferRow key={p.id} pallet={p} manual={manual} />
        ))}
      </ul>
    </div>
  );
}

function BufferRow({ pallet: p, manual }: { pallet: Pallet; manual: boolean }) {
  const world = useSimStore((s) => s.world)!;
  const tasks = useSimStore((s) => s.tasks);
  const vehicles = useSimStore((s) => s.vehicles);
  const startMove = useSelectionStore((s) => s.startMove);
  const goTo = useSelectionStore((s) => s.goToLocation);
  const closeTablet = useTabletStore((s) => s.setOpen);
  // Mapa jest pod tabletem – pokazanie miejsca i wskazywanie gniazda zamykają tablet.
  const goToLocation = (id: Id) => {
    closeTablet(false);
    goTo(id);
  };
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
        <button type="button" className="small" onClick={() => {
            closeTablet(false);
            startMove(p.id);
          }} title="Nie sugeruj się WMS-em: kliknij gniazdo na planie i lokację w rezerwie">
          Wskaż inne miejsce
        </button>
      )}
    </li>
  );
}
