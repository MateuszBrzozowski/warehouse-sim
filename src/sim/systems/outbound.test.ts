import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import type { Task, WorldState } from '../model/types';
import { addRoute, pickableSku, setupOutbound } from '../testing/outboundFixtures';
import { runUntil } from '../testing/inboundFixtures';
import { createInitialWorld } from '../worldgen/world';
import { fieldSpots } from '../wms/picking';
import { createOutboundSystem, departNow, inPicking, releaseRoute, releaseWave, setPickAhead, setRoutePaused, setWaveMode } from './outbound';
import { OUTBOUND_TRUCK_BEFORE_CUTOFF_S } from './yard';
import { paperworkSeconds } from './paperwork';
import { cartonsPerPallet } from '../worldgen/skus';

describe('fale i trasy', () => {
  it('automat puszcza falę o planowanej godzinie: trasa dostaje dok WZ, zamówienia idą do kompletacji', () => {
    const { world, engine } = setupOutbound();
    const { wave, route, order } = addRoute(world, world.time + 3 * 3600 + 30, [{ skuId: pickableSku(world), cartons: 5 }]);
    engine.step();
    expect(wave.status).toBe('planned');
    runUntil(engine, () => wave.status === 'released', 60);
    expect(world.time).toBeGreaterThanOrEqual(wave.releaseAt);
    expect(route.status).toBe('released');
    expect(route.fieldId).toMatch(/^WZ-\d\d$/);
    expect(order.status).toBe('picking'); // trasa ma dok, więc od razu ma zadania kompletacji
  });

  it('w trybie ręcznym fala czeka na gracza; gracz może ją puścić także wcześniej', () => {
    const { world, engine } = setupOutbound();
    setWaveMode(world, 'manual');
    const { wave, route } = addRoute(world, world.time + 3 * 3600, []);
    const early = addRoute(world, world.time + 8 * 3600, []);
    for (let i = 0; i < 30; i++) engine.step();
    expect(wave.status).toBe('planned');
    expect(releaseWave(world, wave.id, engine.changes).ok).toBe(true);
    expect(wave.status).toBe('released');
    setWaveMode(world, 'auto');
    expect(releaseWave(world, early.wave.id, engine.changes).ok).toBe(true);
    expect(early.route.fieldId).not.toBeNull();
    expect(early.route.fieldId).not.toBe(route.fieldId);
    expect(releaseWave(world, wave.id, engine.changes)).toMatchObject({ ok: false });
  });

  it('gracz puszcza jedną trasę bez reszty fali; fala puszcza potem tylko trasy, które czekają', () => {
    const { world, engine } = setupOutbound();
    setWaveMode(world, 'manual');
    const first = addRoute(world, world.time + 3 * 3600, [{ skuId: pickableSku(world), cartons: 5 }]);
    const second = addRoute(world, world.time + 3 * 3600 + 600, []);
    // Obie trasy w jednej fali.
    delete world.waves[second.wave.id];
    second.route.waveId = first.wave.id;
    first.wave.routeIds.push(second.route.id);
    const wave = first.wave;

    expect(releaseRoute(world, second.route.id, engine.changes).ok).toBe(true);
    expect(second.route.status).toBe('released');
    expect(second.route.fieldId).not.toBeNull();
    expect(first.route.status).toBe('planned');
    expect(wave.status).toBe('planned'); // reszta fali czeka
    expect(releaseRoute(world, second.route.id, engine.changes)).toMatchObject({ ok: false });

    expect(releaseWave(world, wave.id, engine.changes).ok).toBe(true);
    expect(first.route.status).toBe('released');
    expect(first.order.lines[0].allocated).toBe(5);
    expect(wave.status).toBe('released');
  });

  it('wstrzymana trasa: kompletatorzy nie biorą jej nowych palet; po wznowieniu biorą', () => {
    const { world, engine } = setupOutbound(true);
    setWaveMode(world, 'manual');
    const { route } = addRoute(world, world.time + 3 * 3600, [{ skuId: pickableSku(world), cartons: 5 }]);
    expect(setRoutePaused(world, route.id, true)).toMatchObject({ ok: false }); // jeszcze nie puszczona
    expect(releaseRoute(world, route.id, engine.changes).ok).toBe(true);
    expect(setRoutePaused(world, route.id, true).ok).toBe(true);
    const picks = () => Object.values(world.tasks).filter((t) => t.type === 'pick');
    for (let i = 0; i < 60; i++) engine.step();
    expect(picks().length).toBeGreaterThan(0); // plan jest, tylko nikt go nie bierze
    expect(picks().every((t) => t.status === 'open')).toBe(true);
    expect(setRoutePaused(world, route.id, false).ok).toBe(true);
    runUntil(engine, () => picks().some((t) => t.status !== 'open'), 120);
  });

  it('„na czas”: po spływie WMS wpuszcza trasy według cut-off, najwyżej limit naraz; skompletowana zwalnia miejsce', () => {
    const { world, engine } = setupOutbound();
    setWaveMode(world, 'onTime');
    setPickAhead(world, 2);
    const sku = pickableSku(world);
    const late = addRoute(world, world.time + 3 * 3600 + 900, [{ skuId: sku, cartons: 2 }]);
    const first = addRoute(world, world.time + 3 * 3600, [{ skuId: sku, cartons: 2 }]);
    const second = addRoute(world, world.time + 3 * 3600 + 300, [{ skuId: sku, cartons: 2 }]);
    // Spływ wszystkich fal teraz – kolejka według cut-off, nie według kolejności fal.
    for (const r of [late, first, second]) r.wave.releaseAt = world.time;
    engine.step();
    expect(first.route.status).toBe('released');
    expect(second.route.status).toBe('released');
    expect(late.route.status).toBe('planned');
    expect(inPicking(world, first.route)).toBe(true);
    // „Puść teraz” – ponad limit.
    expect(releaseRoute(world, late.route.id, engine.changes).ok).toBe(true);
    expect(late.wave.status).toBe('released');
    // Skompletowana trasa nie liczy się do limitu.
    for (const id of first.route.orderIds) world.orders[id].status = 'picked';
    expect(inPicking(world, first.route)).toBe(false);
  });

  it('puszczenie ostatniej czekającej trasy puszcza też falę', () => {
    const { world, engine } = setupOutbound();
    setWaveMode(world, 'manual');
    const { wave, route } = addRoute(world, world.time + 3 * 3600, []);
    expect(releaseRoute(world, route.id, engine.changes).ok).toBe(true);
    expect(wave.status).toBe('released');
  });

  it('każda puszczona trasa ma własne pole: najpierw przed bramami, potem bufor; gdy wszystkie zajęte, czeka na zwolnione', () => {
    const { world, engine } = setupOutbound();
    const routes = Array.from({ length: 49 }, (_, i) => addRoute(world, world.time + 3 * 3600 + 600 + i * 60, [], world.time).route);
    engine.step();
    const fields = routes.map((r) => r.fieldId).filter((d): d is string => !!d);
    expect(fields).toHaveLength(48);
    expect(new Set(fields).size).toBe(48);
    // Najbliższy cut-off dostaje pola przed bramami (krótki załadunek), dalsze – bufor.
    expect(fields.slice(0, 24).every((f) => f.startsWith('WZ-'))).toBe(true);
    expect(fields.slice(24).every((f) => f.startsWith('WB-'))).toBe(true);
    expect(routes.every((r) => r.dockId === null)).toBe(true); // bramę dostaje dopiero TIR
    expect(routes[48].fieldId ?? null).toBeNull();
    expect(engine.changes.takeNotices().some((n) => n.includes(routes[48].id))).toBe(true);
    // Pierwsza trasa (bez kartonów – od razu skompletowana) odjeżdża, gdy jej TIR stanie pod bramą, i oddaje pole.
    runUntil(engine, () => routes[0].status === 'departed', 4 * 3600);
    engine.step();
    expect(routes[48].fieldId).toBe(routes[0].fieldId);
  });

  it('TIR trasy z pola w buforze dostaje wolną bramę na wysokości pola, a paleciak ładuje z bufora', () => {
    const { world, engine } = setupOutbound(true);
    const sku = pickableSku(world);
    // 24 trasy zajmują pola przed bramami (wyjazd dużo później), 25. trafia do bufora.
    for (let i = 0; i < 24; i++) addRoute(world, world.time + 12 * 3600 + i * 60, [], world.time);
    engine.step();
    const { route, order } = addRoute(world, world.time + 2 * 3600, [{ skuId: sku, cartons: 5 }], world.time);
    engine.step();
    expect(route.fieldId).toMatch(/^WB-\d\d$/);
    runUntil(engine, () => order.status === 'picked', 3600);
    runUntil(engine, () => route.truck?.stage === 'docked', 3 * 3600);
    const n = Number(route.fieldId!.slice(3));
    expect(route.dockId).toBe(`WZ-${String(n).padStart(2, '0')}`); // brama przed polem WZ-n jest wolna (pole zajęte, brama nie)
    runUntil(engine, () => route.status === 'departed', 2 * 3600);
    expect(route.loadedPallets).toBeGreaterThan(0);
  });

  it('TIR trasy: godzinę przed cut-off przez portiernię, drogą pod halą pod dok; skompletowana trasa odjeżdża sama, przed cut-off', () => {
    const { world, engine } = setupOutbound();
    const { route } = addRoute(world, world.time + 2 * 3600, [], world.time);
    engine.step();
    expect(route.fieldId).not.toBeNull();
    expect(route.truck ?? null).toBeNull(); // jeszcze za wcześnie
    runUntil(engine, () => !!route.truck, 2 * 3600);
    expect(world.time).toBeGreaterThanOrEqual(route.cutoff - OUTBOUND_TRUCK_BEFORE_CUTOFF_S);
    const truck = route.truck!;
    let underHall = false;
    runUntil(engine, () => {
      if (truck.y > world.layout.depth) underHall ||= truck.x > world.layout.width / 2; // jechał drogą pod halą
      return truck.stage === 'docked' || route.status === 'departed';
    }, 3600);
    expect(underHall).toBe(true);
    const berth = world.layout.yard.dockBerth[route.dockId!];
    expect(truck.x).toBeCloseTo(berth.x);
    expect(truck.y).toBeCloseTo(berth.y);
    runUntil(engine, () => route.status === 'departed', 60 + paperworkSeconds(route));
    expect(world.time).toBeLessThan(route.cutoff);
    runUntil(engine, () => truck.stage === 'gone', 3600);
  });

  it('nieskompletowana trasa: TIR czeka pod dokiem także po cut-off – automat go nie wypuszcza', () => {
    const { world, engine } = setupOutbound();
    const { route } = addRoute(world, world.time + 3600 + 60, [{ skuId: pickableSku(world), cartons: 5 }], world.time);
    runUntil(engine, () => route.truck?.stage === 'docked', 3600);
    runUntil(engine, () => world.time > route.cutoff + 1800, 3 * 3600);
    expect(route.status).toBe('released');
    expect(route.truck!.stage).toBe('docked');
    expect(departNow(world, route.id).ok).toBe(true);
    runUntil(engine, () => route.status === 'departed', 60 + paperworkSeconds(route));
    expect(engine.changes.takeNotices().some((n) => n.includes('ze spóźnieniem'))).toBe(true);
  });

  it('„Odjazd teraz”: palety z pola znikają, braki zapisane, fala kończy się po ostatniej trasie', () => {
    const { world, engine } = setupOutbound();
    const sku = pickableSku(world);
    const { wave, route, order } = addRoute(world, world.time + 3 * 3600 + 60, [{ skuId: sku, cartons: 10 }], world.time);
    engine.step();
    // Na polu trasy stoi jedna skompletowana paleta wysyłkowa.
    const spot = fieldSpots(world, route.fieldId!)[0];
    world.pallets['TEST-1'] = {
      id: 'TEST-1',
      skuId: null,
      lines: [{ skuId: sku, cartons: 4, batch: 'X', bestBefore: '2027-06-01' }],
      heightCm: 40,
      weightKg: 60,
      status: 'outbound',
      locationId: spot.id,
      carriedBy: null,
    };
    spot.palletIds.push('TEST-1');
    order.lines[0].picked = 4;
    expect(departNow(world, route.id)).toMatchObject({ ok: false }); // TIR-a jeszcze nie ma
    runUntil(engine, () => route.truck?.stage === 'docked', 4 * 3600);
    expect(departNow(world, route.id).ok).toBe(true);
    runUntil(engine, () => route.status === 'departed', 60 + paperworkSeconds(route));
    expect(world.pallets['TEST-1']).toBeUndefined();
    expect(spot.palletIds).toEqual([]);
    expect(order.status).toBe('shipped');
    expect(order.lines[0].missing).toBe(6);
    expect(wave.status).toBe('done');
    expect(engine.changes.takeNotices().some((n) => n.includes('niepełna'))).toBe(true);
  });

  it('rytm dnia z kontraktu: fala rusza w chwili spływu zamówień; start w poniedziałek o 6:00', () => {
    const world = createInitialWorld(3);
    const engine = new Engine(world, [createOutboundSystem()]);
    const waves = () => Object.values(world.waves);
    const of = (kind: string, day: number) => waves().find((w) => w.kind === kind && w.departDay === day);
    engine.step();
    // Poranna poniedziałkowa już odjechała (pominięta), dzienna spłynęła w niedzielę o 22 – kompletacja trwa.
    expect(of('morning', 1)).toBeUndefined();
    expect(of('day', 1)?.status).toBe('released');
    expect(of('evening', 1)).toBeUndefined();
    world.time = 12 * 3600;
    engine.step();
    expect(of('evening', 1)?.status).toBe('released');
    world.time = 14 * 3600;
    engine.step();
    expect(of('morning', 2)?.status).toBe('released');
    for (const r of Object.values(world.routes).filter((x) => x.waveId === of('morning', 2)!.id)) {
      expect(r.cutoff).toBeGreaterThanOrEqual(24 * 3600 + 3 * 3600);
      expect(r.cutoff).toBeLessThanOrEqual(24 * 3600 + 6 * 3600);
    }
    world.time = 22 * 3600;
    engine.step();
    expect(of('day', 2)?.status).toBe('released');
  });

  it('niedziela: bez wyjazdów; zamówienia na poniedziałek rano spływają w niedzielę o 14:00', () => {
    const world = createInitialWorld(3);
    const engine = new Engine(world, [createOutboundSystem()]);
    const of = (kind: string, day: number) => Object.values(world.waves).find((w) => w.kind === kind && w.departDay === day);
    for (const t of [5 * 24 * 3600 + 12 * 3600, 5 * 24 * 3600 + 14 * 3600, 5 * 24 * 3600 + 22 * 3600, 6 * 24 * 3600 + 12 * 3600]) {
      world.time = t; // sobota 12, 14, 22; niedziela 12
      engine.step();
    }
    expect(of('evening', 6)).toBeDefined(); // sobota wieczór
    for (const k of ['morning', 'day', 'noon', 'evening']) expect(of(k, 7)).toBeUndefined(); // niedziela
    world.time = 6 * 24 * 3600 + 14 * 3600;
    engine.step();
    expect(of('morning', 8)?.status).toBe('released'); // poniedziałek rano
  });
});

describe('kompletacja w fali', () => {
  const cartonsOn = (world: WorldState, locId: string) =>
    world.locations[locId].palletIds.reduce((s, id) => s + world.pallets[id].lines.reduce((t, l) => t + l.cartons, 0), 0);

  it('puszczona trasa z dokiem dostaje zadania kompletacji na wszystkie kartony, z miejscami na polu', () => {
    const { world, engine } = setupOutbound();
    // Ilości mniejsze niż stan półki (napoczęta paleta) – bez dobrań.
    const lines = [0, 1, 2].map((n) => ({ skuId: pickableSku(world, n), cartons: 10 + n }));
    const { route, order } = addRoute(world, world.time + 4 * 3600, lines, world.time);
    engine.step();
    const tasks = Object.values(world.tasks).filter((t) => t.orderId === order.id);
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((t) => t.type === 'pick' && t.requires.equipment === 'orderPicker')).toBe(true);
    // Paleta przechodzi przez podstrefy: dalsze części czekają w `legs`.
    const planned = tasks.flatMap((t) => [...t.picks!, ...(t.legs ?? []).flatMap((l) => l.picks)]).reduce((s, p) => s + p.cartons, 0);
    expect(planned).toBe(10 + 11 + 12);
    const field = new Set(fieldSpots(world, route.fieldId!).map((l) => l.id));
    const spotOf = (t: (typeof tasks)[number]) => t.fieldSpotId ?? t.toLocationId!;
    expect(tasks.every((t) => field.has(spotOf(t)) && world.locations[spotOf(t)].reservedByTaskId === t.id)).toBe(true);
    expect(order.status).toBe('picking');
    engine.step();
    expect(Object.values(world.tasks).filter((t) => t.orderId === order.id)).toHaveLength(tasks.length);
  });

  it('wózki kompletują zamówienie: palety stoją na polu, zamówienie skompletowane', () => {
    const { world, engine } = setupOutbound(true);
    const lines = [0, 5].map((n) => ({ skuId: pickableSku(world, n), cartons: 6 }));
    const { route, order } = addRoute(world, world.time + 4 * 3600, lines, world.time);
    runUntil(engine, () => order.status === 'picked', 3600);
    expect(order.lines.map((l) => l.picked)).toEqual([6, 6]);
    const onField = fieldSpots(world, route.fieldId!).flatMap((l) => l.palletIds);
    expect(onField.length).toBeGreaterThan(0);
    expect(onField.every((id) => world.pallets[id].status === 'outbound')).toBe(true);
  });

  it('brak na lokacji wraca jako dobranie, gdy towar się pojawi', () => {
    const { world, engine } = setupOutbound(true);
    // Towar z jednym miejscem kompletacyjnym (najszybsze mają kilka).
    const sku = pickableSku(world, 120);
    const loc = Object.values(world.locations).find((l) => l.pickSku?.skuId === sku)!;
    const stock = world.pallets[loc.palletIds[0]];
    stock.lines = [{ ...stock.lines[0], cartons: 1 }];
    const { order } = addRoute(world, world.time + 4 * 3600, [{ skuId: sku, cartons: 5 }], world.time);
    runUntil(engine, () => order.lines[0].short === 4, 3600);
    expect(order.status).toBe('picking');
    // Ktoś uzupełnił lokację – WMS zleca dobranie brakujących kartonów.
    stock.lines = [{ ...stock.lines[0] ?? { skuId: sku, batch: 'X', bestBefore: '2027-12-31' }, cartons: 40 }];
    runUntil(engine, () => order.status === 'picked', 3600);
    expect(order.lines[0]).toMatchObject({ picked: 5, short: 0 });
    expect(cartonsOn(world, loc.id)).toBe(36);
  });

  it('dobranie jedzie na paletę sklepu, która stoi już na polu – bez nowej, małej palety', () => {
    const { world, engine } = setupOutbound(true);
    const sku = pickableSku(world, 120);
    const loc = Object.values(world.locations).find((l) => l.pickSku?.skuId === sku)!;
    const stock = world.pallets[loc.palletIds[0]];
    stock.lines = [{ ...stock.lines[0], cartons: 1 }];
    const { route, order } = addRoute(world, world.time + 4 * 3600, [{ skuId: sku, cartons: 5 }], world.time);
    const onField = () => fieldSpots(world, route.fieldId!).flatMap((l) => l.palletIds);
    runUntil(engine, () => order.lines[0].short === 4 && onField().length === 1 && !Object.values(world.tasks).some((t) => t.orderId === order.id), 3600);
    const [palletId] = onField();
    stock.lines = [{ ...stock.lines[0] ?? { skuId: sku, batch: 'X', bestBefore: '2027-12-31' }, cartons: 40 }];
    runUntil(engine, () => Object.values(world.tasks).some((t) => t.orderId === order.id), 600);
    expect(Object.values(world.tasks).find((t) => t.orderId === order.id)?.mergeIntoPalletId).toBe(palletId);
    runUntil(engine, () => order.status === 'picked', 3600);
    expect(onField()).toEqual([palletId]);
    expect(world.pallets[palletId].lines.reduce((s, l) => s + l.cartons, 0)).toBe(5);
    expect(order.lines[0]).toMatchObject({ picked: 5, short: 0 });
  });

  it('dobranie trasy z wcześniejszym cut-off nie czeka na kompletacje tras wyjeżdżających później', () => {
    const { world, engine } = setupOutbound(true);
    const sku = pickableSku(world, 120);
    const loc = Object.values(world.locations).find((l) => l.pickSku?.skuId === sku)!;
    const stock = world.pallets[loc.palletIds[0]];
    stock.lines = [{ ...stock.lines[0], cartons: 1 }];
    const { order } = addRoute(world, world.time + 4 * 3600, [{ skuId: sku, cartons: 5 }], world.time);
    runUntil(engine, () => order.lines[0].short === 4, 3600);
    // Trasa wyjeżdżająca jutro (np. fala poranna) ma już zaplanowaną, niezaczętą kompletację z tej półki.
    const later = addRoute(world, world.time + 20 * 3600, [{ skuId: sku, cartons: 40 }], world.time + 20 * 3600);
    world.tasks['T-później'] = {
      id: 'T-później',
      type: 'pick',
      priority: 0,
      requires: {},
      orderId: later.order.id,
      picks: [{ locationId: loc.id, skuId: sku, cartons: 40, done: false }],
      assignedTo: null,
      createdAt: world.time,
      status: 'open',
    } as Task;
    stock.lines = [{ ...stock.lines[0] ?? { skuId: sku, batch: 'X', bestBefore: '2027-12-31' }, cartons: 40 }];
    runUntil(engine, () => order.status === 'picked', 3600);
    expect(order.lines[0]).toMatchObject({ picked: 5, short: 0 });
    delete world.tasks['T-później'];
  });

  it('odjazd anuluje niezaczęte zadania i zwalnia miejsca na polu', () => {
    const { world, engine } = setupOutbound();
    const { route, order } = addRoute(world, world.time + 3 * 3600 + 120, [{ skuId: pickableSku(world), cartons: 8 }], world.time);
    engine.step();
    const reserved = Object.values(world.tasks).map((t) => t.toLocationId!);
    expect(reserved.length).toBeGreaterThan(0);
    runUntil(engine, () => route.truck?.stage === 'docked', 4 * 3600);
    departNow(world, route.id);
    runUntil(engine, () => route.status === 'departed', 60 + paperworkSeconds(route));
    expect(Object.keys(world.tasks)).toHaveLength(0);
    expect(reserved.every((id) => world.locations[id].reservedByTaskId === null)).toBe(true);
    expect(order.lines[0].missing).toBe(8);
    // Towar był, kompletacji nikt nie zaczął – „nie zdążyli”.
    expect(order.lines[0].lost).toEqual({ noStock: 0, shelf: 0, late: 8 });
  });
});

/** Zostawia w całym magazynie tylko `cartons` kartonów SKU (na półce kompletacyjnej); rezerwa znika. */
function limitStock(world: WorldState, sku: string, cartons: number): void {
  for (const p of Object.values(world.pallets)) {
    if (p.skuId !== sku || !p.locationId) continue;
    const loc = world.locations[p.locationId];
    if (loc.type === 'reserve') {
      loc.palletIds = loc.palletIds.filter((id) => id !== p.id);
      delete world.pallets[p.id];
    }
  }
  // Towar może mieć kilka miejsc w gnieździe: zostaje tylko pierwsze, z podaną liczbą kartonów.
  const faces = Object.values(world.locations).filter((l) => l.pickSku?.skuId === sku);
  for (const f of faces.slice(1)) {
    for (const id of f.palletIds) delete world.pallets[id];
    f.palletIds = [];
  }
  const stock = world.pallets[faces[0].palletIds[0]];
  stock.lines = [{ ...stock.lines[0], cartons }];
}

describe('alokacja przy puszczeniu fali', () => {
  it('rezerwuje tylko to, co jest na stanie; reszta to od razu brak w magazynie, a kompletacja planuje zarezerwowane', () => {
    const { world, engine } = setupOutbound();
    const sku = pickableSku(world, 4);
    limitStock(world, sku, 3);
    const { wave, route, order } = addRoute(world, world.time + 3 * 3600 + 300, [{ skuId: sku, cartons: 10 }]);
    expect(releaseWave(world, wave.id, engine.changes).ok).toBe(true);
    expect(order.lines[0].allocated).toBe(3);
    engine.step();
    const planned = Object.values(world.tasks)
      .filter((t) => t.orderId === order.id)
      .flatMap((t) => t.picks ?? [])
      .reduce((s, p) => s + p.cartons, 0);
    expect(planned).toBe(3);
    runUntil(engine, () => route.truck?.stage === 'docked', 4 * 3600);
    departNow(world, route.id);
    runUntil(engine, () => route.status === 'departed', 60 + paperworkSeconds(route));
    // Bez wózków nikt nie zebrał: 7 to brak w magazynie, 3 – nie zdążyli.
    expect(order.lines[0].lost).toEqual({ noStock: 7, shelf: 0, late: 3 });
  });

  it('zarezerwowanego towaru nie dostanie inne zamówienie; wcześniejszy cut-off ma pierwszeństwo', () => {
    const { world, engine } = setupOutbound();
    const sku = pickableSku(world, 4);
    limitStock(world, sku, 5);
    const late = addRoute(world, world.time + 5 * 3600, [{ skuId: sku, cartons: 4 }]);
    const early = addRoute(world, world.time + 4 * 3600, [{ skuId: sku, cartons: 4 }]);
    // Jedna fala z dwiema trasami: najpierw rezerwuje trasa o wcześniejszym cut-off.
    late.wave.routeIds.push(early.route.id);
    early.route.waveId = late.wave.id;
    delete world.waves[early.wave.id];
    releaseWave(world, late.wave.id, engine.changes);
    expect(early.order.lines[0].allocated).toBe(4);
    expect(late.order.lines[0].allocated).toBe(1);
  });

  it('towar, który doszedł później, WMS dokłada do zamówienia jako dobranie', () => {
    const { world, engine } = setupOutbound();
    const sku = pickableSku(world, 4);
    limitStock(world, sku, 2);
    const { wave, order } = addRoute(world, world.time + 4 * 3600, [{ skuId: sku, cartons: 6 }]);
    releaseWave(world, wave.id, engine.changes);
    engine.step();
    expect(order.status).toBe('picking');
    // Przyszła dostawa: na półce jest więcej.
    const pick = Object.values(world.locations).find((l) => l.pickSku?.skuId === sku)!;
    world.pallets[pick.palletIds[0]].lines[0].cartons = 20;
    runUntil(engine, () => order.lines[0].allocated === 6, 600);
    // Na półce już jest, więc dobranie od razu trafia do niezaczętego zadania tego sklepu.
    const planned = Object.values(world.tasks)
      .filter((t) => t.orderId === order.id)
      .flatMap((t) => t.picks ?? [])
      .reduce((s, p) => s + p.cartons, 0);
    expect(planned + order.lines[0].short).toBe(6);
  });
});

describe('pełna paleta z rezerwy', () => {
  it('linia na pełną paletę producenta: reach truck wiezie ją z rezerwy prosto na pole trasy', () => {
    const { world, engine } = setupOutbound(true);
    // Towar, którego pełna paleta stoi w rezerwie.
    const full = Object.values(world.pallets).find((p) => {
      if (!p.skuId || !p.locationId || world.locations[p.locationId].type !== 'reserve' || world.skus[p.skuId].hazardous) return false;
      return p.lines.reduce((s, l) => s + l.cartons, 0) === cartonsPerPallet(world.skus[p.skuId]);
    })!;
    const sku = full.skuId!;
    const n = cartonsPerPallet(world.skus[sku]);
    const { route, order } = addRoute(world, world.time + 4 * 3600, [{ skuId: sku, cartons: n }], world.time);
    engine.step();
    const tasks = Object.values(world.tasks).filter((t) => t.orderId === order.id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ type: 'fullPallet', requires: { equipment: 'reachTruck' } });
    runUntil(engine, () => order.status === 'picked', 3600);
    expect(order.lines[0].picked).toBe(n);
    const onField = fieldSpots(world, route.fieldId!).flatMap((l) => l.palletIds);
    expect(onField).toHaveLength(1);
    expect(world.pallets[onField[0]]).toMatchObject({ skuId: sku, status: 'outbound' });
  });
});
