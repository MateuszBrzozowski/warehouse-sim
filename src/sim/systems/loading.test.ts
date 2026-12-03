// Załadunek TIR-a trasy: owinięte palety z pola na naczepę paleciakami z rolą „załadunek”,
// ostatni sklep pierwszy; odjazd, gdy wszystko skompletowane i załadowane.

import { describe, expect, it } from 'vitest';
import type { Order, OrderLine } from '../model/types';
import { addRoute, pickableSku, setupOutbound } from '../testing/outboundFixtures';
import { runUntil } from '../testing/inboundFixtures';
import { WRAP_SECONDS } from './vehicles';
import { departNow } from './outbound';
import { paperworkSeconds } from './paperwork';

describe('załadunek', () => {
  it('kompletacja, owijanie, paleciak „załadunek” wiezie paletę na naczepę, TIR odjeżdża załadowany', () => {
    const { world, engine } = setupOutbound(true);
    const { route, order } = addRoute(world, world.time + 3600 + 600, [{ skuId: pickableSku(world, 2), cartons: 6 }], world.time);
    // Kompletator odstawia paletę na pole i owija ją, zanim odjedzie.
    const wrapping = () => Object.values(world.equipment).some((e) => e.motion?.phases[e.motionIndex]?.kind === 'wrap');
    runUntil(engine, wrapping, 3600);
    const wrapper = Object.values(world.equipment).find((e) => e.motion?.phases[e.motionIndex]?.kind === 'wrap')!;
    const phase = wrapper.motion!.phases[wrapper.motionIndex];
    expect(phase.end - phase.start).toBeCloseTo(WRAP_SECONDS);
    expect(wrapper.type).toBe('orderPicker');

    let loader: string | null = null;
    runUntil(engine, () => {
      const t = Object.values(world.tasks).find((x) => x.type === 'load' && x.assignedTo);
      if (t) loader = t.assignedTo;
      return route.status === 'departed';
    }, 3 * 3600);
    expect(['PT-03', 'PT-04']).toContain(loader);
    expect(route.loadedPallets).toBe(1);
    expect(order.lines[0].missing).toBe(0);
    expect(world.locations[route.dockId!].palletIds).toEqual([]);
  });

  it('kolejność odwrotna do rozwożenia (ostatni sklep pierwszy); ładuje jeden paleciak', () => {
    const { world, engine } = setupOutbound(true);
    const { route, order: first } = addRoute(world, world.time + 3600 + 600, [{ skuId: pickableSku(world, 2), cartons: 4 }], world.time);
    // Drugi sklep na trasie (rozwożony po pierwszym) – ładowany pierwszy.
    const last: Order = {
      id: `ZS-${String(world.nextOrderNo++).padStart(5, '0')}`,
      storeId: 'Sklep 200 Test',
      routeId: route.id,
      lines: [{ skuId: pickableSku(world, 3), cartons: 4, picked: 0, short: 0, missing: 0 } as OrderLine],
      status: 'new',
    };
    world.orders[last.id] = last;
    route.orderIds.push(last.id);
    route.stopOrder.push(last.storeId);

    const loadedOrder: string[] = [];
    const loaders = new Set<string>();
    runUntil(engine, () => {
      for (const t of Object.values(world.tasks)) if (t.type === 'load' && t.assignedTo) loaders.add(t.assignedTo);
      for (const id of world.locations[route.dockId ?? '']?.palletIds ?? []) {
        const o = world.pallets[id]?.orderId;
        if (o && !loadedOrder.includes(o)) loadedOrder.push(o);
      }
      return route.status === 'departed';
    }, 3 * 3600);
    expect(loadedOrder).toEqual([last.id, first.id]);
    expect(loaders.size).toBe(1); // jeden paleciak na TIR-a, jak przy rozładunku
    expect(route.loadedPallets).toBe(2);
  });

  it('pełna naczepa, a na polu zostały palety: TIR nie stoi w nieskończoność – jedzie z tym, co ma, reszta to brak', () => {
    const { world, engine } = setupOutbound(true);
    const { route, order: first } = addRoute(world, world.time + 3600 + 600, [{ skuId: pickableSku(world, 2), cartons: 4 }], world.time);
    const last: Order = {
      id: `ZS-${String(world.nextOrderNo++).padStart(5, '0')}`,
      storeId: 'Sklep 200 Test',
      routeId: route.id,
      lines: [{ skuId: pickableSku(world, 3), cartons: 4, picked: 0, short: 0, missing: 0 } as OrderLine],
      status: 'new',
    };
    world.orders[last.id] = last;
    route.orderIds.push(last.id);
    route.stopOrder.push(last.storeId);
    engine.step();
    // Naczepa na jedną paletę – dwa sklepy się nie zmieszczą (brama trasy to brama przed jej polem).
    for (const d of world.layout.docks) if (d.kind === 'outbound') world.locations[d.id].capacity = 1;
    runUntil(engine, () => route.status === 'departed', 4 * 3600);
    expect(route.loadedPallets).toBe(1);
    expect(last.lines[0].missing).toBe(0); // ostatni sklep jest w głębi naczepy
    expect(first.lines[0].missing).toBe(4);
  });

  it('„Odjazd teraz” przed załadunkiem: palety z pola nie jadą – kartony to brak', () => {
    const { world, engine } = setupOutbound(true);
    for (const id of ['PT-03', 'PT-04']) world.equipment[id].roles = ['unload']; // nikt nie ładuje
    const { route, order } = addRoute(world, world.time + 3600 + 600, [{ skuId: pickableSku(world, 2), cartons: 5 }], world.time);
    runUntil(engine, () => route.truck?.stage === 'docked' && order.status === 'picked', 3 * 3600);
    for (let i = 0; i < 120; i++) engine.step();
    expect(route.status).toBe('released'); // skompletowana, ale nie załadowana – czeka
    world.routes[route.id].departRequested = true;
    runUntil(engine, () => !!route.paperwork, 120);
    // „Odjazd teraz” nie pomija dokumentów.
    runUntil(engine, () => route.status === 'departed', paperworkSeconds(route) + 5);
    expect(route.loadedPallets).toBe(0);
    expect(order.lines[0].missing).toBe(5);
    expect(order.lines[0].lost?.late).toBe(5);
  });

  it('po załadunku TIR stoi pod dokiem na czas dokumentów, paleciak wraca do puli, odjazd po dokumentach', () => {
    const { world, engine } = setupOutbound(true);
    const { route } = addRoute(world, world.time + 3600 + 600, [{ skuId: pickableSku(world, 2), cartons: 6 }], world.time);
    runUntil(engine, () => !!route.paperwork, 3 * 3600);
    const loadedAt = world.time;
    expect(world.paperworkQueue).toEqual([route.id]);
    expect(route.status).toBe('released');
    expect(route.truck?.stage).toBe('docked');
    expect(world.locations[route.dockId!].palletIds.length).toBe(1);
    engine.step();
    expect(Object.values(world.equipment).some((e) => e.assignedRouteId === route.id)).toBe(false);
    expect(departNow(world, route.id).ok).toBe(false); // już załadowana
    runUntil(engine, () => route.status === 'departed', paperworkSeconds(route) + 5);
    expect(route.departedAt! - loadedAt).toBeGreaterThanOrEqual(paperworkSeconds(route) - 1);
    expect(route.loadedPallets).toBe(1);
    expect(world.paperworkQueue).toEqual([]);
  });
});
