import { describe, expect, it } from 'vitest';
import type { Task } from '../model/types';
import { releaseRoute, setRoutePaused, setWaveMode } from '../systems/outbound';
import { addRoute, pickableSku, setupOutbound } from '../testing/outboundFixtures';
import { paceOf, pickDeadline, pickForecast, recordPickPace } from './pickForecast';
import { paperworkSeconds } from '../systems/paperwork';

/** Kilka towarów z półek, po kilka kartonów. */
function lines(world: Parameters<typeof pickableSku>[0], n: number) {
  const skus = Object.values(world.locations)
    .filter((l) => l.type === 'pick' && l.pickSku)
    .map((l) => l.pickSku!.skuId);
  return [...new Set(skus)].slice(0, n).map((skuId) => ({ skuId, cartons: 3 }));
}

describe('prognoza kompletacji', () => {
  it('termin kompletacji to cut-off minus dokumenty; trasa, której dokumenty już nie zdążą, jest stracona', () => {
    const { world, engine } = setupOutbound();
    setWaveMode(world, 'manual');
    const { route } = addRoute(world, world.time + 60, lines(world, 2));
    route.cutoff = world.time + paperworkSeconds(route) - 60; // na kompletację nie zostało nic
    expect(pickDeadline(route)).toBe(route.cutoff - paperworkSeconds(route));
    releaseRoute(world, route.id, engine.changes);
    expect(pickForecast(world).lost).toBe(1);
  });

  it('puszczona trasa: koniec po teraz, potrzeba co najmniej jednego KP; więcej pracy przy krótkim cut-off = więcej KP', () => {
    const { world, engine } = setupOutbound();
    setWaveMode(world, 'manual');
    const far = addRoute(world, world.time + 6 * 3600, lines(world, 20));
    releaseRoute(world, far.route.id, engine.changes);
    const f = pickForecast(world);
    expect(f.pickers).toBe(18);
    expect(f.routes[far.route.id].finishAt).toBeGreaterThan(world.time);
    expect(f.needed).toBeGreaterThanOrEqual(1);

    const near = addRoute(world, world.time + 20 * 60, lines(world, 120));
    releaseRoute(world, near.route.id, engine.changes);
    const g = pickForecast(world);
    expect(g.needed > f.needed || g.lost > 0).toBe(true);
  });

  it('mniej KP niż podstref z pracą: kompletujący przechodzą między podstrefami – trasa ma koniec, a „potrzeba” nie rośnie do liczby podstref', () => {
    const { world, engine } = setupOutbound();
    setWaveMode(world, 'manual');
    // Towary z całej hali (co 20. półka), żeby praca była w wielu podstrefach.
    const all = [...new Set(Object.values(world.locations).filter((l) => l.type === 'pick' && l.pickSku).map((l) => l.pickSku!.skuId))];
    const spread = all.filter((_, i) => i % 20 === 0).map((skuId) => ({ skuId, cartons: 3 }));
    const { route } = addRoute(world, world.time + 10 * 3600, spread);
    releaseRoute(world, route.id, engine.changes);
    const busy = Object.values(pickForecast(world).subzones).filter((z) => z.work > 0).length;
    expect(busy).toBeGreaterThan(2);
    // Zostaje jeden sprawny KP.
    const kps = Object.values(world.equipment).filter((e) => e.type === 'orderPicker');
    for (const e of kps.slice(1)) e.status = 'broken';
    const f = pickForecast(world);
    expect(f.pickers).toBe(1);
    expect(f.routes[route.id].finishAt).not.toBeNull();
    expect(f.needed).toBeLessThan(busy);
  });

  it('fala, która czeka: co, jeśli ją puścić; wstrzymana trasa wypada z prognozy', () => {
    const { world, engine } = setupOutbound();
    setWaveMode(world, 'manual');
    const { wave, route } = addRoute(world, world.time + 4 * 3600, lines(world, 30));
    let f = pickForecast(world);
    expect(f.waves[wave.id].needed).toBeGreaterThanOrEqual(1);
    expect(f.waves[wave.id].finishAt).toBeGreaterThan(world.time);
    expect(f.needed).toBe(0);

    releaseRoute(world, route.id, engine.changes);
    f = pickForecast(world);
    expect(f.waves[wave.id]).toBeUndefined();
    expect(f.routes[route.id]).toBeDefined();
    setRoutePaused(world, route.id, true);
    f = pickForecast(world);
    expect(f.routes[route.id]).toBeUndefined();
    expect(f.finishAt).toBeNull();
  });

  it('tempo grupy alej: pomiar wygładzony, pojedynczy skrajny wynik przycięty', () => {
    const { world } = setupOutbound();
    expect(paceOf(world, 'A1')).toBe(1.3); // zanim cokolwiek zmierzymy
    const task = { type: 'pick', aisle: 'A-02', startedAt: world.time - 200, estimateS: 100 } as Task;
    recordPickPace(world, task);
    expect(paceOf(world, 'A1')).toBeCloseTo(2);
    recordPickPace(world, { ...task, startedAt: world.time - 10_000 });
    expect(paceOf(world, 'A1')).toBeCloseTo(2 * 0.8 + 4 * 0.2);
  });
});
