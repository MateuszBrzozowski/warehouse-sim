// Portiernia w rękach gracza (etap 10a): po rejestracji TIR czeka przy szlabanie na decyzję
// gracza albo idzie według przełącznika portiera („wszyscy na parking”, „nikogo nie wpuszczaj”).

import { describe, expect, it } from 'vitest';
import { addAppointment, foodSku, runUntil, setupInbound } from '../testing/inboundFixtures';
import { addRoute } from '../testing/outboundFixtures';
import { callTruck, gateSend, setGateMode } from './yard';

const dockOf = (world: ReturnType<typeof setupInbound>['world'], kind: 'inbound' | 'outbound') =>
  world.layout.docks.filter((d) => d.kind === kind).sort((a, b) => a.number - b.number)[0].id;

describe('portiernia – ręcznie', () => {
  it('po rejestracji TIR stoi przy szlabanie, a kolejny czeka za nim', () => {
    const { world, engine } = setupInbound();
    setGateMode(world, 'manual');
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    const b = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    expect(a.truck?.stage).toBe('gate');
    expect(a.status).toBe('yard');
    // Długo nic się nie dzieje: pierwszy stoi, drugi nie podjechał do okienka.
    for (let i = 0; i < 1800; i++) engine.step();
    expect(a.truck?.stage).toBe('gate');
    expect(b.truck?.stage).toBe('gateQueue');
  });

  it('gracz wysyła na parking – kolejny podjeżdża do rejestracji', () => {
    const { world, engine } = setupInbound();
    setGateMode(world, 'manual');
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    const b = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    world.dispatchMode = 'manual'; // doki przydziela gracz – TIR zostaje na parkingu
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    expect(gateSend(world, a.id, { kind: 'parking' })).toEqual({ ok: true });
    runUntil(engine, () => a.truck?.stage === 'parked', 600);
    runUntil(engine, () => b.truck?.registeredAt != null, 600);
    expect(b.truck?.stage).toBe('gate');
  });

  it('dostawa tylko pod dok przyjęć, trasa tylko pod dok wysyłek', () => {
    const { world, engine } = setupInbound();
    setGateMode(world, 'manual');
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    const wrong = gateSend(world, a.id, { kind: 'dock', dockId: dockOf(world, 'outbound') });
    expect(wrong.ok).toBe(false);
    expect(gateSend(world, a.id, { kind: 'dock', dockId: dockOf(world, 'inbound') })).toEqual({ ok: true });
    runUntil(engine, () => a.truck?.stage === 'docked', 900);
    expect(a.dockId).toBe(dockOf(world, 'inbound'));

    const { route } = addRoute(world, world.time + 3 * 3600, []);
    route.truckEta = world.time;
    runUntil(engine, () => route.truck?.registeredAt != null, 600);
    expect(gateSend(world, route.id, { kind: 'dock', dockId: dockOf(world, 'inbound') }).ok).toBe(false);
    expect(gateSend(world, route.id, { kind: 'dock', dockId: dockOf(world, 'outbound') })).toEqual({ ok: true });
    runUntil(engine, () => route.truck?.stage === 'docked', 1200);
    expect(route.dockId).toBe(dockOf(world, 'outbound'));
  });

  it('parking zewnętrzny: automat nie wzywa, gracz wzywa i decyduje znów przy szlabanie', () => {
    const { world, engine } = setupInbound();
    setGateMode(world, 'manual');
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    expect(gateSend(world, a.id, { kind: 'external' })).toEqual({ ok: true });
    runUntil(engine, () => a.truck?.stage === 'external', 600);
    for (let i = 0; i < 3600; i++) engine.step();
    expect(a.truck?.stage).toBe('external');
    expect(callTruck(world, a.id)).toEqual({ ok: true });
    runUntil(engine, () => a.truck?.registeredAt != null, 1800);
    expect(a.truck?.stage).toBe('gate');
  });

  it('przełączenie z „ręcznie” obsługuje TIR-a czekającego przy szlabanie', () => {
    const { world, engine } = setupInbound();
    setGateMode(world, 'manual');
    world.dispatchMode = 'manual';
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    runUntil(engine, () => a.truck?.registeredAt != null, 600);
    setGateMode(world, 'parkAll');
    runUntil(engine, () => a.truck?.stage === 'parked', 600);
    expect(a.truck?.registeredAt ?? null).toBeNull();
  });
});

describe('portiernia – przełączniki', () => {
  it('„wszyscy na parking”: dostawa i trasa jadą na parking, przy pełnym – na zewnętrzny', () => {
    const { world, engine } = setupInbound();
    setGateMode(world, 'parkAll');
    world.dispatchMode = 'manual';
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    runUntil(engine, () => a.truck?.stage === 'parked', 900);
    // Reszta parkingu zajęta – kolejny na zewnątrz.
    const spots = world.layout.yard.parking;
    for (let i = 1; i < spots.length; i++) {
      const { route } = addRoute(world, world.time + 20 * 3600, []);
      route.truck = { stage: 'parked', motion: null, x: spots[i].x, y: spots[i].y, heading: spots[i].heading, parkingSpot: i, stageUntil: null };
    }
    const b = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    runUntil(engine, () => b.truck?.stage === 'external', 900);
  });

  it('„nikogo nie wpuszczaj”: rejestruje i odsyła na parking zewnętrzny', () => {
    const { world, engine } = setupInbound();
    setGateMode(world, 'turnAway');
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    runUntil(engine, () => a.truck?.stage === 'external', 900);
    expect(a.arrivedAt).not.toBeNull();
  });
});
