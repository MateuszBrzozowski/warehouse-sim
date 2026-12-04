// Wolne doki (do podstawienia TIR-a): wspólne dla zakładki „Plac” i okienka doku na planie.

import type { InboundAppointment, Route, WorldState } from '../sim/model/types';
import type { SimSnapshot, SimWorldData } from '../sim/protocol';
import { dockTurns, lostDockTurn, seriesDockOf } from '../sim/systems/yard';

/** Tyle stanu świata potrzebują zasady serii dostaw (sim/systems/yard.ts). */
function seriesView(world: SimWorldData, snapshot: SimSnapshot, appointments: InboundAppointment[]): WorldState {
  return {
    layout: world.layout,
    closedDocks: snapshot.closedDocks,
    time: snapshot.time,
    appointments: Object.fromEntries(appointments.map((a) => [a.id, a])),
  } as unknown as WorldState;
}

/**
 * Podpowiedź serii dostaw przy TIR-ze (3.12.2026): jego dok i czy już może pod niego podjechać,
 * czy czeka na TIR poprzedniej serii z tego doku. Null, gdy TIR już stoi pod dokiem albo nie ma serii.
 */
export function seriesHint(world: SimWorldData, snapshot: SimSnapshot, appointments: InboundAppointment[], a: InboundAppointment): { text: string; tone: string } | null {
  if (!a.plannedDockId || a.dockId) return null;
  const view = seriesView(world, snapshot, appointments);
  const dock = seriesDockOf(view, a);
  if (!dock) return { text: 'wszystkie doki PZ zamknięte', tone: 'is-late' };
  const head = `dok ${dock} · seria ${a.series ?? '?'}`;
  if (lostDockTurn(view, a)) return { text: `${head} · stracił kolejkę (spóźniony) – pierwszy wolny dok`, tone: 'is-late' };
  const turn = dockTurns(view).get(dock);
  if (turn && turn.id !== a.id) return { text: `${head} · po ${turn.id}`, tone: 'muted' };
  const busy = !freeDockIds(world, snapshot, appointments, []).inbound.includes(dock);
  return busy ? { text: `${head} · jego kolej, dok jeszcze zajęty`, tone: 'muted' } : { text: `${head} · może podjechać`, tone: 'is-ontime' };
}

/** Dok serii dostawy (podpowiedź przy wyborze doku) albo null. */
export function seriesDockFor(world: SimWorldData, snapshot: SimSnapshot, appointments: InboundAppointment[], a: InboundAppointment): string | null {
  return seriesDockOf(seriesView(world, snapshot, appointments), a);
}

/** Kto ma kolejkę na doku (serie dostaw). */
export function dockTurnOf(world: SimWorldData, snapshot: SimSnapshot, appointments: InboundAppointment[], dockId: string): InboundAppointment | null {
  return dockTurns(seriesView(world, snapshot, appointments)).get(dockId) ?? null;
}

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
    // Brama jest wolna, gdy żaden TIR trasy jej nie ma (pole przed nią może należeć do innej trasy).
    .filter((d) => !routes.some((r) => r.status !== 'departed' && r.dockId === d.id))
    .map((d) => d.id);
  return { inbound, outbound };
}
