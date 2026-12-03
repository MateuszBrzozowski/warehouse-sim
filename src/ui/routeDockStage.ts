// Etap trasy na doku WZ (3.12.2026): kolor kwadratu doku i litera przy numerze, jak etapy dostawy na PZ.
// Liczony tylko, gdy TIR trasy stoi pod rampą – wcześniej dok jest zwykły (pole może się już zapełniać).

import type { Equipment, Id, Route, Task } from '../sim/model/types';
import type { OrderSummary } from '../sim/protocol';
import type { RouteDockStage } from '../render/HallRenderer';

const PICKED = new Set(['picked', 'loaded', 'shipped']);

export function routeDockStages(routes: Route[], orders: OrderSummary[], tasks: Task[], vehicles: Equipment[]): Record<Id, RouteDockStage> {
  const out: Record<Id, RouteDockStage> = {};
  for (const r of routes) {
    if (!r.dockId || r.status !== 'released' || r.truck?.stage !== 'docked') continue;
    if (r.loadDone || r.paperwork) {
      out[r.dockId] = 'D';
      continue;
    }
    const own = orders.filter((o) => o.routeId === r.id);
    const picked = own.length > 0 && own.every((o) => PICKED.has(o.status));
    const loading = vehicles.some((v) => v.assignedRouteId === r.id) || tasks.some((t) => t.type === 'load' && t.routeId === r.id && t.status === 'inProgress');
    out[r.dockId] = picked ? (loading ? 'Ł' : 'G') : loading ? 'Z' : 'W';
  }
  return out;
}
