// Wolne doki (do podstawienia TIR-a): wspólne dla zakładki „Plac” i okienka doku na planie.

import type { InboundAppointment, Route } from '../sim/model/types';
import type { SimSnapshot, SimWorldData } from '../sim/protocol';

export function freeDockIds(world: SimWorldData, snapshot: SimSnapshot, appointments: InboundAppointment[], routes: Route[]) {
  const closed = new Set(snapshot.closedDocks);
  const docks = [...world.layout.docks].sort((x, y) => x.number - y.number);
  const inbound = docks
    .filter((d) => d.kind === 'inbound' && !closed.has(d.id))
    .filter((d) => !appointments.some((a) => a.dockId === d.id && (a.truck?.stage === 'toDock' || a.truck?.stage === 'docked')))
    .filter((d) => (world.locations[d.id]?.palletIds.length ?? 0) === 0)
    .map((d) => d.id);
  const outbound = docks
    .filter((d) => d.kind === 'outbound' && !closed.has(d.id))
    .filter((d) => !routes.some((r) => r.status !== 'departed' && r.dockId === d.id && !r.fieldReleased))
    .map((d) => d.id);
  return { inbound, outbound };
}
