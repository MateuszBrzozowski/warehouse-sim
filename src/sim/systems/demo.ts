// Tryb demo: gdy reach truck nie ma nic do roboty, losuje paletę z rezerwy
// i przekłada ją w pobliską wolną lokację. Narzędzie testowe przed WMS –
// pokazuje ruch bez klikania. Losowość z generatora świata, więc powtarzalna.

import type { System } from '../engine';
import type { Location, WorldState } from '../model/types';
import { createMoveTask, moveTargetProblem, openTasks, palletInTask } from './tasks';
import { doesTask } from '../wms/roles';

const ATTEMPTS = 20;
const AISLE_RANGE = 2;

export function createDemoSystem(isEnabled: () => boolean): System {
  return (world, ctx) => {
    if (!isEnabled()) return;
    // Jedno nowe przeniesienie na krok, tylko gdy jakiś reach truck od przeniesień nie ma co robić.
    const idle = Object.values(world.equipment).filter((e) => e.type === 'reachTruck' && !e.taskId && doesTask(e, 'move')).length;
    const waiting = openTasks(world).filter((t) => t.requires.equipment === 'reachTruck').length;
    if (waiting >= idle) return;

    const palletIds = Object.keys(world.pallets);
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const pallet = world.pallets[palletIds[ctx.rng.int(0, palletIds.length - 1)]];
      const source = pallet.locationId ? world.locations[pallet.locationId] : undefined;
      if (!source || source.type !== 'reserve' || palletInTask(world, pallet.id)) continue;

      const candidates = freeNearby(world, source).filter(
        (l) => moveTargetProblem(pallet, pallet.skuId ? world.skus[pallet.skuId] : undefined, l) === null,
      );
      if (candidates.length === 0) continue;
      const target = candidates[ctx.rng.int(0, candidates.length - 1)];
      if (createMoveTask(world, pallet.id, target.id, ctx.changes).ok) return;
    }
  };
}

function freeNearby(world: WorldState, source: Location): Location[] {
  const out: Location[] = [];
  for (const l of Object.values(world.locations)) {
    if (
      l.type === 'reserve' &&
      l.zone === source.zone &&
      Math.abs(l.aisle - source.aisle) <= AISLE_RANGE &&
      l.palletIds.length === 0 &&
      !l.reservedByTaskId
    ) {
      out.push(l);
    }
  }
  return out;
}
