import { describe, expect, it } from 'vitest';
import type { Location, WorldState } from '../model/types';
import { buildLayoutGraph, nodeAtPoint } from '../pathing/graph';
import { aisleAt, aisleLanes } from '../pathing/aisles';
import { ORDER_PICKER_SPEC } from '../movement/equipment';
import { buildCells } from '../traffic/cells';
import { emptyTraffic } from '../traffic/claims';
import { createInitialWorld } from '../worldgen/world';
import { againstAisleDrive } from './againstAisle';

/** KP-01 stoi na końcu B-07 przy P&D alei B-08 (właśnie odstawił paletę). */
function setup(blockAt: number | null = null) {
  const world = createInitialWorld(7);
  const graph = buildLayoutGraph(world.layout);
  const net = buildCells(graph);
  const pd = Object.values(world.locations).find((l) => l.type === 'handover' && l.accessAlt && aisleAt(world.layout, l.accessAlt.x, l.accessAlt.y)?.key === 'B-07')!;
  const kp = world.equipment['KP-01'];
  Object.assign(kp, { x: pd.accessAlt!.x, y: pd.accessAlt!.y, heading: pd.accessAlt!.heading, motion: null, taskId: null });
  const keep = { 'KP-01': kp } as WorldState['equipment'];
  if (blockAt !== null) {
    const other = Object.values(world.equipment).find((e) => e.id !== 'KP-01')!;
    const lane = aisleLanes(world.layout).find((a) => a.key === 'B-07')!;
    Object.assign(other, { x: lane.x1 + blockAt, y: lane.y, motion: null, taskId: null });
    keep[other.id] = other;
  }
  world.equipment = keep;
  world.traffic = emptyTraffic();
  return { world, graph, net, kp };
}

const stopOf = (world: WorldState, graph: ReturnType<typeof buildLayoutGraph>, aisle: number): number => {
  const loc = Object.values(world.locations)
    .filter((l: Location) => l.pickSku && l.zone === 'B' && l.aisle === aisle)
    .sort((a, b) => a.column - b.column)[0];
  const bay = world.layout.bays[`${loc.zone}-${String(loc.aisle).padStart(2, '0')}-${String(loc.column).padStart(3, '0')}`];
  return nodeAtPoint(graph, bay.accessX, bay.accessY)!;
};

describe('powrót pod prąd we własnej alei (zasady użytkownika 4.12)', () => {
  it('pusta aleja: cofa się aleją do pierwszego zbioru i zajmuje całą drogę od razu', () => {
    const { world, graph, net, kp } = setup();
    const to = stopOf(world, graph, 7);
    const drive = againstAisleDrive(world, graph, net, kp, world.time, to, true, 10, ORDER_PICKER_SPEC);
    expect(drive).not.toBeNull();
    expect(drive!.against).toBe(true);
    // Cała jazda w alei B-07 (bez wyjazdu na aleję główną) i w stronę przeciwną do ruchu alei (na zachód).
    const lane = aisleLanes(world.layout).find((a) => a.key === 'B-07')!;
    for (const p of drive!.points!) expect(Math.abs(p.y - lane.y)).toBeLessThan(0.01);
    const pts = drive!.points!;
    expect(pts[pts.length - 1].x).toBeLessThan(pts[0].x);
    // Odcinki drogi już jego – kto wjedzie do alei, stanie przed nimi.
    const held = Object.entries(world.traffic!.holder).filter(([, h]) => h === 'KP-01');
    expect(held.length).toBeGreaterThan(3);
  });

  it('ktoś jest w alei: zwykła trasa (wyjazd zgodnie z kierunkiem)', () => {
    const { world, graph, net, kp } = setup(8);
    const to = stopOf(world, graph, 7);
    expect(againstAisleDrive(world, graph, net, kp, world.time, to, true, 10, ORDER_PICKER_SPEC)).toBeNull();
    expect(Object.values(world.traffic!.holder)).not.toContain('KP-01');
  });

  it('następne zadanie w innej alei: zwykła trasa', () => {
    const { world, graph, net, kp } = setup();
    expect(againstAisleDrive(world, graph, net, kp, world.time, stopOf(world, graph, 9), true, 10, ORDER_PICKER_SPEC)).toBeNull();
  });
});
