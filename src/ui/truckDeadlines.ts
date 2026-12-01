// Terminy TIR-a dla kart w zakładce „Plac” (etap 10a): od kiedy przestój, do kiedy wypuścić.

import { routeDeadline } from '../sim/economy/ledger';
import { RATES } from '../sim/economy/rates';
import type { InboundAppointment, Route } from '../sim/model/types';
import { plannedTruckArrival } from '../sim/systems/yard';

export type TruckRef = { kind: 'inbound'; a: InboundAppointment } | { kind: 'route'; r: Route };

/** Od kiedy TIR nalicza karę za przestój: późniejsza z godzin (awizacja, przyjazd) + czas wolny. */
export function demurrageFrom(t: TruckRef): number | null {
  const planned = t.kind === 'inbound' ? t.a.slotStart : plannedTruckArrival(t.r);
  const arrived = t.kind === 'inbound' ? t.a.arrivedAt : t.r.truckArrivedAt;
  if (arrived == null) return null;
  return Math.max(planned, arrived) + RATES.penalty.demurrageFreeS;
}

/** Do kiedy trzeba wypuścić TIR-a: trasa – termin bez kary za spóźnienie; dostawa – początek przestoju. */
export function releaseDeadline(t: TruckRef): number | null {
  return t.kind === 'route' ? routeDeadline(t.r) : demurrageFrom(t);
}
