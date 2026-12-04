// Powrót pod prąd we własnej alei (4.12.2026, zasady użytkownika).
//
// KP kończy robotę na końcu alei X i odstawia paletę na P&D przy tym końcu. Gdy jego następne
// zadanie zaczyna się w tej samej alei X (pierwszy zbiór albo paleta na P&D przy wjeździe do X),
// nie objeżdża strefy aleją główną, tylko cofa się aleją X pod prąd – o ile:
//  1. nikt inny nie jest w alei X (żaden jej odcinek nie jest cudzy) i nikt nie czeka na wjazd,
//  2. od razu dostaje wszystkie odcinki od miejsca, w którym stoi, do miejsca pierwszego zbioru.
// Odcinki zajmuje jednym zgłoszeniem, w całości albo wcale; potem ktoś może wjechać do alei,
// ale staje przed jego odcinkami – kto pierwszy ruszył, ten pierwszy dojeżdża. Gdy ktoś był
// pierwszy, KP wyjeżdża zgodnie z kierunkiem, jak zawsze.

import type { Equipment, MotionPhase, WorldState } from '../model/types';
import { findPath } from '../pathing/astar';
import { nodeAtPoint, type Graph } from '../pathing/graph';
import { buildDrive, interruptDrive, sampleMotion } from '../movement/motion';
import type { EquipmentSpec } from '../movement/equipment';
import { cellsOnPhase, type CellNet } from '../traffic/cells';
import { emptyTraffic, seize } from '../traffic/claims';
import { busyAisles } from './shortcut';

/** Skąd wózek rusza w chwili t: węzeł (i punkt w pół odcinka, gdy przerywa jazdę – wtedy z węzła za sobą). */
function startOf(graph: Graph, eq: Equipment, t: number): { node: number; start?: { x: number; y: number }; heading: number } | null {
  const pos = eq.motion ? sampleMotion(eq.motion, t) : eq;
  const heading = eq.motion ? sampleMotion(eq.motion, t).heading : eq.heading;
  const exact = nodeAtPoint(graph, pos.x, pos.y);
  if (exact !== undefined) return { node: exact, heading };
  const phases = eq.motion?.phases ?? [];
  const phase = phases.find((p, i) => i >= eq.motionIndex && p.start <= t && t < p.end);
  if (phase?.kind !== 'drive' || !phase.points) return null;
  const cut = interruptDrive(phase, t);
  if (!cut) return null;
  // Zawraca do węzła, który właśnie minął (końcówka alei przy P&D to jeden tor w obie strony).
  const behind = [...phase.points].reverse().find((p) => p.t <= t && Math.hypot(p.x - cut.x, p.y - cut.y) > 1e-6);
  const node = behind ? nodeAtPoint(graph, behind.x, behind.y) : undefined;
  return node === undefined ? null : { node, start: { x: cut.x, y: cut.y }, heading };
}

/**
 * Jazda pod prąd alei do węzła `to` (miejsce pierwszego zbioru albo P&D na początku alei), gdy
 * wózek stoi w tej samej alei, aleja jest pusta, a odcinki drogi wolne – od razu zajęte. Null: zwykła trasa.
 */
export function againstAisleDrive(
  world: WorldState,
  graph: Graph,
  net: CellNet,
  eq: Equipment,
  t: number,
  to: number,
  loaded: boolean,
  forkCm: number,
  spec: EquipmentSpec,
): MotionPhase | null {
  if (eq.type !== 'orderPicker') return null;
  const from = startOf(graph, eq, t);
  if (!from) return null;
  const targetKeys = new Set(graph.adjacency[to].map((e) => e.aisleKey).filter(Boolean));
  const key = graph.adjacency[from.node].map((e) => e.aisleKey).find((k) => k && targetKeys.has(k));
  if (!key) return null;
  // Tylko po odcinkach tej alei; musi to być jazda pod prąd (w kierunku ruchu – zwykła trasa).
  const path = findPath(graph, from.node, to, (a, b) => graph.adjacency[a].find((e) => e.to === b)?.aisleKey !== key, { throughAisles: true, againstAisle: key });
  if (!path || path.length < 2) return null;
  if (!path.some((n, i) => i > 0 && graph.adjacency[path[i - 1]].find((e) => e.to === n)?.against)) return null;
  if (busyAisles(world, net, eq.id).has(key)) return null;
  const drive = buildDrive(graph, path, t, loaded, forkCm, from.start, spec, from.heading);
  if (!drive) return null;
  drive.against = true;
  const cells = [...new Set(cellsOnPhase(net, drive).map((v) => v.cell))];
  if (!seize((world.traffic ??= emptyTraffic()), eq.id, cells)) return null;
  return drive;
}
