// Gdzie pokazać TIR-a w tablecie (4.12): pod dokiem albo w drodze pod dok – „Doki” na tym doku,
// inaczej „Plac” na jego karcie. Wspólne dla kliknięcia w ciężarówkę na mapie i odnośników z biura.

import type { Id } from '../sim/model/types';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';

export function showTruckInTablet(truckId: Id): void {
  const { appointments, routes } = useSimStore.getState();
  const a = appointments.find((x) => x.id === truckId);
  const r = a ? undefined : routes.find((x) => x.id === truckId);
  const truck = a?.truck ?? r?.truck;
  const dock = a?.dockId ?? r?.dockId;
  useSelectionStore.setState({ selectedTruckId: truckId });
  if (dock && (truck?.stage === 'toDock' || truck?.stage === 'docked')) useTabletStore.getState().showDock(dock);
  else useTabletStore.getState().showTruck(truckId);
}
