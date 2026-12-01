import { describe, expect, it } from 'vitest';
import { sampleMotion } from '../movement/motion';
import { Rng } from '../rng';
import { addAppointment, foodSku, runUntil, setupInbound } from '../testing/inboundFixtures';
import { assignDock, bufferRoom, callTruck, chooseDock, freeDocks, REGISTRATION_SECONDS, setDispatchMode, setDockOpen } from './yard';

const inboundDocks = (world: ReturnType<typeof setupInbound>['world']) =>
  world.layout.docks.filter((d) => d.kind === 'inbound').map((d) => d.id);

describe('TIR na placu', () => {
  it('wjeżdża, rejestruje się na portierni ok. 2 min, cofa pod dok; palety dopiero przy rampie', () => {
    const { world, engine } = setupInbound();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 3 }]);
    engine.step();
    expect(a.truck?.stage).toBe('arriving');
    expect(a.truck!.x).toBeCloseTo(world.layout.yard.laneInX); // wjazd pasem wjazdowym

    const toGate = runUntil(engine, () => a.truck?.stage === 'gate');
    const registration = runUntil(engine, () => a.status === 'yard');
    expect(registration).toBeGreaterThanOrEqual(REGISTRATION_SECONDS - 1);
    expect(registration).toBeLessThanOrEqual(REGISTRATION_SECONDS + 1);
    expect(a.arrivedAt).not.toBeNull();
    expect(toGate).toBeLessThan(60);

    runUntil(engine, () => a.truck?.stage === 'toDock');
    expect(a.palletIds).toHaveLength(0);
    const toDock = runUntil(engine, () => a.truck?.stage === 'docked', 600);
    expect(toDock).toBeLessThan(300);
    expect(a.truck?.stage).toBe('docked');
    expect(a.palletIds).toHaveLength(3);

    // TIR stoi przy rampie swojego doku
    const berth = world.layout.yard.dockBerth[a.dockId!];
    expect(a.truck!.x).toBeCloseTo(berth.x);
    expect(a.truck!.y).toBeCloseTo(berth.y);
    expect(Math.cos(a.truck!.heading)).toBeCloseTo(-1);
  });

  it('do rampy podjeżdża tyłem', () => {
    const { world, engine } = setupInbound();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }]);
    runUntil(engine, () => a.truck?.stage === 'toDock');
    const phases = a.truck!.motion!.phases;
    expect(phases[phases.length - 1].reverse).toBe(true);
    const end = sampleMotion(a.truck!.motion!, Infinity);
    expect(end.x).toBeCloseTo(world.layout.yard.dockBerth[a.dockId!].x);
  });

  it('po dokumentach odjeżdża i znika, a dok się zwalnia', () => {
    const { world, engine } = setupInbound(true);
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }]);
    runUntil(engine, () => a.status === 'closed', 3 * 3600);
    expect(a.truck?.stage).toBe('leaving');
    // wyjazd z placu pasem wyjazdowym
    const xs = a.truck!.motion!.phases.flatMap((p) => p.points ?? []).map((p) => p.x);
    expect(xs).toContain(world.layout.yard.laneOutX);
    expect(xs).not.toContain(world.layout.yard.laneInX);
    expect(freeDocks(world)).not.toContain(a.dockId);
    runUntil(engine, () => freeDocks(world).includes(a.dockId!), 120);
    runUntil(engine, () => a.truck?.stage === 'gone', 600);
  });
});

describe('dyspozytor placu', () => {
  it('zamknięty dok nigdy nie dostaje TIR-a, a przy wszystkich zamkniętych TIR czeka na parkingu', () => {
    const { world, engine } = setupInbound();
    for (const id of inboundDocks(world)) if (id !== 'PZ-05') setDockOpen(world, id, false);
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }]);
    runUntil(engine, () => a.truck?.stage === 'toDock');
    expect(a.dockId).toBe('PZ-05');

    setDockOpen(world, 'PZ-05', false);
    const b = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }]);
    runUntil(engine, () => b.truck?.stage === 'parked');
    expect(b.dockId).toBeNull();
    expect(b.truck?.parkingSpot).not.toBeNull();
  });

  it('TIR dostaje dok dopiero, gdy w buforze przy nim zmieszczą się wszystkie jego palety', () => {
    const { world, engine } = setupInbound();
    for (const id of inboundDocks(world)) if (id !== 'PZ-05') setDockOpen(world, id, false);
    // Bufor PZ-05 zajęty paletami poprzedniej dostawy: wolnych zostaje 6 z 36 miejsc.
    const spots = Object.values(world.locations).filter((l) => l.type === 'buffer' && l.aisle === 5);
    expect(spots).toHaveLength(36);
    for (const l of spots.slice(0, 30)) l.blocked = true;
    expect(bufferRoom(world, 'PZ-05')).toBe(6);

    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 10 }]);
    runUntil(engine, () => a.truck?.stage === 'parked');
    for (let i = 0; i < 120; i++) engine.step();
    expect(a.dockId).toBeNull();

    // Reach trucki rozwiozły resztę – miejsca starcza, automat podstawia TIR-a.
    for (const l of spots.slice(0, 10)) l.blocked = false;
    runUntil(engine, () => a.truck?.stage === 'toDock', 30);
    expect(a.dockId).toBe('PZ-05');
  });

  it('w trybie ręcznym TIR czeka na parkingu, aż gracz wskaże dok', () => {
    const { world, engine } = setupInbound();
    setDispatchMode(world, 'manual');
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }]);
    runUntil(engine, () => a.truck?.stage === 'parked');
    for (let i = 0; i < 300; i++) engine.step();
    expect(a.truck?.stage).toBe('parked');

    expect(assignDock(world, a.id, 'PZ-09')).toEqual({ ok: true });
    expect(a.truck?.stage).toBe('toDock');
    runUntil(engine, () => a.truck?.stage === 'docked', 900);
    expect(a.dockId).toBe('PZ-09');
  });

  it('bardzo spóźniony TIR dostaje dok po punktualnym, nawet gdy przyjechał wcześniej', () => {
    const { world, engine } = setupInbound();
    for (const id of inboundDocks(world)) setDockOpen(world, id, false);
    const late = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }], world.time - 2 * 3600);
    const onTime = addAppointment(world, world.time + 20, [{ skuId: foodSku(world), pallets: 1 }]);
    runUntil(engine, () => late.truck?.stage === 'parked' && onTime.truck?.stage === 'parked', 1200);
    setDockOpen(world, 'PZ-01', true);
    runUntil(engine, () => onTime.dockId !== null || late.dockId !== null);
    expect(onTime.dockId).toBe('PZ-01');
    expect(late.dockId).toBeNull();
  });

  it('automat zwykle daje pierwszy wolny dok, ale czasem inny', () => {
    const rng = new Rng(11);
    const free = ['PZ-01', 'PZ-02', 'PZ-03', 'PZ-04', 'PZ-05'];
    const picks = Array.from({ length: 400 }, () => chooseDock(rng, free));
    const first = picks.filter((d) => d === 'PZ-01').length / picks.length;
    expect(first).toBeGreaterThan(0.7);
    expect(first).toBeLessThan(0.95);
    expect(new Set(picks).size).toBeGreaterThan(2);
  });

  it('ręczny przydział odrzuca zajęty i zamknięty dok oraz TIR przed rejestracją', () => {
    const { world, engine } = setupInbound();
    setDispatchMode(world, 'manual');
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }]);
    const b = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }]);
    engine.step();
    expect(assignDock(world, a.id, 'PZ-01').ok).toBe(false); // jeszcze wjeżdża
    runUntil(engine, () => a.truck?.stage === 'parked' && b.truck?.stage === 'parked', 1200);
    expect(assignDock(world, a.id, 'PZ-01')).toEqual({ ok: true });
    expect(assignDock(world, b.id, 'PZ-01')).toEqual({ ok: false, reason: 'Dok PZ-01 jest zajęty.' });
    setDockOpen(world, 'PZ-02', false);
    expect(assignDock(world, b.id, 'PZ-02')).toEqual({ ok: false, reason: 'Dok PZ-02 jest zamknięty.' });
  });
});

describe('kolejka do portierni', () => {
  it('rejestruje się jeden TIR naraz; reszta stoi w kolejce jeden za drugim i podjeżdża po kolei', () => {
    const { world, engine } = setupInbound();
    const sku = foodSku(world);
    const trucks = [0, 1, 2].map(() => addAppointment(world, world.time, [{ skuId: sku, pallets: 1 }]));
    let maxAtGate = 0;
    const order: string[] = [];
    runUntil(
      engine,
      () => {
        const atGate = trucks.filter((a) => a.truck?.stage === 'arriving' || a.truck?.stage === 'gate');
        maxAtGate = Math.max(maxAtGate, atGate.length);
        for (const a of atGate) if (!order.includes(a.id)) order.push(a.id);
        return trucks.every((a) => a.status !== 'planned' && a.truck?.stage !== 'gateQueue' && a.truck?.stage !== 'arriving' && a.truck?.stage !== 'gate');
      },
      3600,
    );
    expect(maxAtGate).toBe(1);
    expect(order).toEqual(trucks.map((a) => a.id));
    // Trzeci czekał ok. dwóch rejestracji.
    expect(trucks[2].arrivedAt! - trucks[0].arrivedAt!).toBeGreaterThanOrEqual(2 * REGISTRATION_SECONDS);
  });

  it('w kolejce TIR-y stoją na pasie wjazdowym w odstępach, nie na sobie', () => {
    const { world, engine } = setupInbound();
    const sku = foodSku(world);
    const trucks = [0, 1, 2].map(() => addAppointment(world, world.time, [{ skuId: sku, pallets: 1 }]));
    for (let i = 0; i < 90; i++) engine.step();
    const queued = trucks.filter((a) => a.truck?.stage === 'gateQueue').map((a) => a.truck!);
    expect(queued).toHaveLength(2);
    expect(Math.abs(queued[0].y - queued[1].y)).toBeGreaterThanOrEqual(19);
    for (const t of queued) expect(t.y).toBeGreaterThan(world.layout.yard.gate.y);
  });
});

describe('portiernia: kogo wpuścić na plac', () => {
  /** Zostawia otwarte tylko podane doki przyjęć. */
  const openOnly = (world: ReturnType<typeof setupInbound>['world'], ids: string[]) => {
    for (const id of inboundDocks(world)) setDockOpen(world, id, ids.includes(id));
  };
  /** Awizacja, która przyjedzie za godzinę, punktualnie (okno za godzinę). */
  const dueInHour = (world: ReturnType<typeof setupInbound>['world']) =>
    addAppointment(world, world.time + 3600, [{ skuId: foodSku(world), pallets: 1 }], world.time + 3600);

  it('wczesny TIR wjeżdża i od razu dostaje dok, gdy wolnych doków starczy też dla wcześniejszych awizacji', () => {
    const { world, engine } = setupInbound();
    dueInHour(world);
    dueInHour(world);
    const early = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }], world.time + 3 * 3600);
    runUntil(engine, () => early.truck?.stage === 'docked', 900);
  });

  it('wczesny TIR czeka na parkingu, gdy wolne doki są potrzebne dla wcześniejszych awizacji', () => {
    const { world, engine } = setupInbound();
    openOnly(world, ['PZ-01', 'PZ-02']);
    dueInHour(world);
    dueInHour(world);
    const early = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }], world.time + 3 * 3600);
    runUntil(engine, () => early.truck?.stage === 'parked', 900);
    expect(early.dockId).toBeNull();
    // Przyjeżdżają punktualni – dostają doki, wczesny dalej czeka.
    runUntil(engine, () => Object.values(world.appointments).filter((a) => a.truck?.stage === 'docked').length === 2, 2 * 3600);
    expect(early.truck?.stage).toBe('parked');
  });

  it('wczesny TIR jedzie na parking zewnętrzny dopiero, gdy wcześniejsze awizacje zajęłyby wszystkie doki i parking', () => {
    const { world, engine } = setupInbound();
    openOnly(world, ['PZ-01']);
    const spaces = 1 + world.layout.yard.parking.length;
    for (let i = 0; i < spaces; i++) dueInHour(world);
    const early = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }], world.time + 3 * 3600);
    runUntil(engine, () => early.truck?.stage === 'external', 900);
    expect(engine.changes.takeNotices().some((n) => n.includes(early.id) && n.includes('wcześniejszych awizacji'))).toBe(true);
  });

  it('wcześniejsze awizacje daleko w przyszłości nie blokują wczesnego TIR-a', () => {
    const { world, engine } = setupInbound();
    openOnly(world, ['PZ-01']);
    for (let i = 0; i < 20; i++) addAppointment(world, world.time + 4 * 3600, [{ skuId: foodSku(world), pallets: 1 }], world.time + 4 * 3600);
    const early = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }], world.time + 5 * 3600);
    runUntil(engine, () => early.truck?.stage === 'docked', 900);
  });

  it('przy pełnym parkingu i zamkniętych dokach odsyła, a gdy zwolni się miejsce, automat wzywa i TIR dojeżdża pod dok', () => {
    const { world, engine } = setupInbound();
    openOnly(world, []);
    const sku = foodSku(world);
    const parked = Array.from({ length: world.layout.yard.parking.length }, () => addAppointment(world, world.time, [{ skuId: sku, pallets: 1 }]));
    runUntil(engine, () => parked.every((a) => a.truck?.stage === 'parked'), 1800);
    const late = addAppointment(world, world.time, [{ skuId: sku, pallets: 1 }]);
    runUntil(engine, () => late.truck?.stage === 'external', 900);

    openOnly(world, inboundDocks(world));
    runUntil(engine, () => late.truck?.stage === 'returning', 1800);
    const back = runUntil(engine, () => late.truck?.stage === 'docked', 3600);
    expect(back).toBeGreaterThan(600); // dojazd z parkingu zewnętrznego
  });

  it('w trybie ręcznym wczesny TIR czeka na parkingu; przy pełnym parkingu jedzie na zewnętrzny i gracz może go wezwać', () => {
    const { world, engine } = setupInbound();
    setDispatchMode(world, 'manual');
    const early = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }], world.time + 3 * 3600);
    runUntil(engine, () => early.truck?.stage === 'parked', 900);

    const sku = foodSku(world);
    const more = Array.from({ length: world.layout.yard.parking.length - 1 }, () => addAppointment(world, world.time, [{ skuId: sku, pallets: 1 }]));
    runUntil(engine, () => more.every((a) => a.truck?.stage === 'parked'), 1800);
    const extra = addAppointment(world, world.time, [{ skuId: sku, pallets: 1 }]);
    runUntil(engine, () => extra.truck?.stage === 'external', 900);
    for (let i = 0; i < 600; i++) engine.step();
    expect(extra.truck?.stage).toBe('external'); // w trybie ręcznym nikt go nie wzywa

    expect(assignDock(world, early.id, 'PZ-01')).toEqual({ ok: true }); // zwalnia stanowisko
    expect(callTruck(world, extra.id)).toEqual({ ok: true });
    expect(extra.truck?.stage).toBe('returning');
    runUntil(engine, () => extra.truck?.stage === 'parked', 1800);
  });

  it('nie da się wezwać TIR-a, który nie czeka na parkingu zewnętrznym', () => {
    const { world, engine } = setupInbound();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 1 }]);
    engine.step();
    expect(callTruck(world, a.id).ok).toBe(false);
  });
});
