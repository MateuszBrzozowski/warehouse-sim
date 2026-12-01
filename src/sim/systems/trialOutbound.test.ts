// TYMCZASOWA próba ruchu (usunąć po sprawdzeniu).
import { it } from 'vitest';
import { Engine } from '../engine';
import { buildLayoutGraph } from '../pathing/graph';
import { aisleAt } from '../pathing/aisles';
import { createInitialWorld } from '../worldgen/world';
import { createInboundSystem } from './inbound';
import { createOutboundSystem } from './outbound';
import { createReplenishmentSystem } from './replenishment';
import { createVehicleSystem } from './vehicles';
import { createYardSystem } from './yard';

const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;
const SEEDS = (env.SEEDS ?? '3').split(',').map(Number);
const HOURS = Number(env.HOURS ?? 18);

for (const seed of SEEDS) {
  it(`próba wysyłek seed ${seed}`, { timeout: 3_600_000 }, () => {
    const world = createInitialWorld(seed);
    const graph = buildLayoutGraph(world.layout);
    const engine = new Engine(world, [createYardSystem(), createInboundSystem(), createOutboundSystem(), createReplenishmentSystem(), createVehicleSystem(graph)]);
    const busy: Record<string, number> = {};
    let collisions = 0;
    const departed: string[] = [];
    const seenDeparted = new Set<string>();
    const shipped = { routes: 0, cartons: 0, picked: 0, pallets: 0, worst: 1 };
    for (let s = 0; s < HOURS * 3600; s++) {
      engine.step();
      for (const e of Object.values(world.equipment)) if (e.taskId) busy[e.type] = (busy[e.type] ?? 0) + 1;
      if (s % 10 === 0) {
        // Najeżdżanie w alejach: dwa wózki w tej samej alei bliżej niż 1,8 m.
        const inAisles = Object.values(world.equipment).map((e) => ({ e, lane: aisleAt(world.layout, e.x, e.y) })).filter((x) => x.lane);
        for (let i = 0; i < inAisles.length; i++)
          for (let j = i + 1; j < inAisles.length; j++)
            if (inAisles[i].lane!.key === inAisles[j].lane!.key && Math.abs(inAisles[i].e.x - inAisles[j].e.x) < 1.8) collisions++;
      }
      for (const r of Object.values(world.routes)) {
        if (r.status !== 'departed' || seenDeparted.has(r.id)) continue;
        seenDeparted.add(r.id);
        const ls = r.orderIds.flatMap((id) => world.orders[id]?.lines ?? []);
        const c = ls.reduce((a, l) => a + l.cartons, 0);
        const p = ls.reduce((a, l) => a + l.picked, 0);
        shipped.routes++;
        shipped.cartons += c;
        shipped.picked += p;
        if (c) shipped.worst = Math.min(shipped.worst, p / c);
      }
      for (const n of engine.changes.takeNotices()) if (n.includes('odjechała')) departed.push(`${Math.floor(world.time / 3600)}h ${n}`);
      engine.changes.take(world);
    }
    const routes = Object.values(world.routes);
    const orders = Object.values(world.orders);
    const lines = orders.flatMap((o) => o.lines);
    const sum = (f: (l: (typeof lines)[number]) => number) => lines.reduce((s, l) => s + f(l), 0);
    const count = (type: string) => Object.values(world.equipment).filter((e) => e.type === type).length;
    console.log(
      JSON.stringify(
        {
          seed,
          hours: HOURS,
          shippedRoutes: shipped.routes,
          fillRate: Math.round((1000 * shipped.picked) / Math.max(1, shipped.cartons)) / 10,
          worstRoute: Math.round(shipped.worst * 1000) / 10,
          bufferEnd: Object.values(world.pallets).filter((p) => p.locationId && world.locations[p.locationId]?.type === 'buffer').length,
          routes: routes.length,
          departed: routes.filter((r) => r.status === 'departed').length,
          cartons: sum((l) => l.cartons),
          picked: sum((l) => l.picked),
          short: sum((l) => l.short),
          missing: sum((l) => l.missing),
          openPickTasks: Object.values(world.tasks).filter((t) => t.type === 'pick').length,
          utilization: Object.fromEntries(Object.entries(busy).map(([k, v]) => [k, Math.round((100 * v) / (HOURS * 3600 * count(k)))])),
          collisions,
        },
        null,
        1,
      ),
    );
    console.log(departed.slice(0, 40).join('\n'));
  });
}
