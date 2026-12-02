import { describe, expect, it } from 'vitest';
import { aisleAt } from '../pathing/aisles';
import { Engine } from '../engine';
import type { InboundAppointment, WorldState } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { addAppointment, foodSku, runUntil, setupInbound as setup } from '../testing/inboundFixtures';
import { createInitialWorld } from '../worldgen/world';
import { CHECK_SECONDS, createInboundSystem, holdUnload, resumeUnload, setInboundWindows, startUnload, stopUnload } from './inbound';
import { createVehicleSystem } from './vehicles';
import { createYardSystem } from './yard';

describe('TIR na placu i na doku', () => {
  it('na starcie gry powstaje plan dostaw na dziś', () => {
    const world = createInitialWorld(3);
    const engine = new Engine(world, [createInboundSystem()]);
    engine.step();
    expect(world.inboundPlannedDay).toBe(1);
    expect(Object.keys(world.appointments).length).toBeGreaterThan(10);
  });

  it('okna przyjęć od gracza wchodzą od następnego dnia', () => {
    const world = createInitialWorld(3);
    const engine = new Engine(world, [createInboundSystem()]);
    engine.step();
    const windows = Array.from({ length: 24 }, (_, h) => (h === 7 ? 4 : 0));
    expect(setInboundWindows(world, windows.map((n) => n + 9)).ok).toBe(false);
    expect(setInboundWindows(world, windows)).toEqual({ ok: true });
    expect(world.inboundWindows![7]).toBe(3); // dziś bez zmian (domyślnie o 7 – 3 TIR-y)
    const before = Object.keys(world.appointments).length;
    world.time = 24 * 3600;
    engine.step();
    expect(world.inboundWindows).toEqual(windows);
    const tomorrow = Object.values(world.appointments).slice(before);
    expect(tomorrow).toHaveLength(4);
    for (const a of tomorrow) expect(Math.floor((a.slotStart - 24 * 3600) / 3600)).toBe(7);
  });

  it('o czasie przyjazdu TIR staje na wolnym doku, a na naczepie są palety z awiza', () => {
    const { world, engine } = setup();
    const sku = foodSku(world);
    const a = addAppointment(world, world.time, [{ skuId: sku, pallets: 5 }]);
    runUntil(engine, () => a.status === 'unloading');
    expect(a.dockId).toMatch(/^PZ-\d\d$/);
    expect(a.palletIds).toHaveLength(5);
    const trailer = world.locations[a.dockId!];
    for (const id of a.palletIds) {
      const p = world.pallets[id];
      expect(p.skuId).toBe(sku);
      expect(p.status).toBe('inbound');
      expect(p.id).toMatch(/^\d{18}$/);
    }
    // część palet już ma zadanie rozładunku, reszta stoi na naczepie
    expect(trailer.palletIds.length + Object.values(world.tasks).filter((t) => t.type === 'unload').length).toBeGreaterThanOrEqual(5);
  });

  it('gdy wszystkie doki są zajęte, TIR czeka na placu i gracz dostaje komunikat', () => {
    const { world, engine } = setup();
    const sku = foodSku(world);
    const list = Array.from({ length: 17 }, () => addAppointment(world, world.time, [{ skuId: sku, pallets: 2 }]));
    runUntil(engine, () => list.filter((a) => a.status === 'atDock' || a.status === 'unloading').length === 16);
    for (let i = 0; i < 120; i++) engine.step();
    // siedemnasty nie dostał doku: czeka poza dokami (na parkingu zewnętrznym albo już wezwany)
    expect(list[16].status).toBe('yard');
    expect(list[16].dockId).toBeNull();
    expect(new Set(list.map((a) => a.dockId).filter(Boolean)).size).toBe(16);
    expect(engine.changes.takeNotices().some((n) => n.includes(list[16].id))).toBe(true);
  });
});

describe('rozładunek', () => {
  it('każda paleta z naczepy dostaje zadanie dla paleciaka na inne miejsce w buforze tego doku', () => {
    const { world, engine } = setup();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 30 }]);
    runUntil(engine, () => a.status === 'unloading');
    const unloads = Object.values(world.tasks).filter((t) => t.type === 'unload');
    expect(unloads).toHaveLength(30);
    const targets = unloads.map((t) => world.locations[t.toLocationId!]);
    expect(new Set(targets.map((l) => l.id)).size).toBe(30);
    const dockNo = Number(a.dockId!.slice(3));
    for (const l of targets) {
      expect(l.type).toBe('buffer');
      expect(l.aisle).toBe(dockNo);
    }
    expect(unloads.every((t) => t.requires.equipment === 'palletTruck' && t.priority === 2)).toBe(true);
    // najpierw miejsca od strony alei głównej (dalej od rampy)
    const maxX = Math.max(...Object.values(world.locations).filter((l) => l.type === 'buffer' && l.aisle === dockNo).map((l) => l.x));
    expect(targets.some((l) => l.x === maxX)).toBe(true);
  });
});

describe('paleciaki przy TIR-ach', () => {
  const docked = (a: InboundAppointment) => a.status === 'atDock' || a.status === 'unloading';
  const trucksOf = (world: WorldState, a: InboundAppointment) =>
    Object.values(world.equipment).filter((e) => e.assignedAppointmentId === a.id);

  it('TIR przy rampie czeka na paleciak: przy 2 paleciakach rozładowują się 2 TIR-y, trzeci stoi', () => {
    const { world, engine } = setup();
    const sku = foodSku(world);
    const list = [0, 1, 2].map((i) => addAppointment(world, world.time + i * 30, [{ skuId: sku, pallets: 4 }]));
    runUntil(engine, () => list.every(docked));
    engine.step();
    expect(list.map((a) => a.status)).toEqual(['unloading', 'unloading', 'atDock']);
    expect(list[2].dockedAt).not.toBeNull();
    expect(trucksOf(world, list[0])).toHaveLength(1);
    expect(trucksOf(world, list[1])).toHaveLength(1);
    // TIR bez paleciaka nie ma zadań rozładunku – jego palety stoją na naczepie
    expect(Object.values(world.tasks).some((t) => t.appointmentId === list[2].id)).toBe(false);
    expect(Object.values(world.tasks).filter((t) => t.type === 'unload').every((t) => t.appointmentId)).toBe(true);
  });

  it('po opróżnieniu naczepy paleciak przechodzi do następnego TIR-a, a robi tylko zadania swojego', () => {
    const { world, engine } = setup(true);
    const sku = foodSku(world);
    const list = [0, 1, 2].map((i) => addAppointment(world, world.time + i * 30, [{ skuId: sku, pallets: 2 }]));
    let foreign = 0;
    const seen = new Set<string>();
    runUntil(
      engine,
      () => {
        // sprawdzamy w chwili przydziału (ostatnią paletę paleciak dowozi już po zwolnieniu)
        for (const t of Object.values(world.tasks)) {
          if (t.type !== 'unload' || !t.assignedTo || seen.has(t.id)) continue;
          seen.add(t.id);
          if (world.equipment[t.assignedTo].assignedAppointmentId !== t.appointmentId) foreign++;
        }
        return list[2].status === 'unloading';
      },
      3 * 3600,
    );
    expect(foreign).toBe(0);
    // pierwszy rozładowany TIR nie trzyma już paleciaka
    const emptied = list.filter((a) => world.locations[a.dockId!].palletIds.length === 0 && a.status !== 'atDock');
    expect(emptied.length).toBeGreaterThan(0);
    expect(trucksOf(world, list[2])).toHaveLength(1);
  });
});

describe('komendy rozładunku', () => {
  const trucksOf = (world: WorldState, a: InboundAppointment) =>
    Object.values(world.equipment)
      .filter((e) => e.assignedAppointmentId === a.id)
      .map((e) => e.id);

  function threeAtDocks() {
    const { world, engine } = setup();
    const sku = foodSku(world);
    const list = [0, 1, 2].map((i) => addAppointment(world, world.time + i * 30, [{ skuId: sku, pallets: 4 }]));
    runUntil(engine, () => list.every((a) => a.status === 'atDock' || a.status === 'unloading'));
    engine.step();
    return { world, engine, list };
  }

  it('„Rozładuj teraz” przerzuca paleciak z innego TIR-a; tamten wraca do kolejki automatu', () => {
    const { world, engine, list } = threeAtDocks();
    const [a, , c] = list;
    const pt = trucksOf(world, a)[0];
    expect(startUnload(world, c.id, pt)).toEqual({ ok: true });
    engine.step();
    expect(trucksOf(world, c)).toEqual([pt]);
    expect(c.status).toBe('unloading');
    expect(trucksOf(world, a)).toEqual([]);
    // otwarte zadania TIR-a bez paleciaka znikają, a nowe powstają dla przerzuconego
    expect(Object.values(world.tasks).some((t) => t.appointmentId === a.id && t.status === 'open')).toBe(false);
    expect(Object.values(world.tasks).some((t) => t.appointmentId === c.id)).toBe(true);
  });

  it('paleciak przy załadunku trasy nie idzie sam do rozładunku; gracz może go przestawić', () => {
    const { world, engine } = setup();
    for (const id of ['PT-01', 'PT-02', 'PT-03', 'PT-04']) world.equipment[id].roles = ['unload', 'load'];
    for (const id of ['PT-01', 'PT-02', 'PT-03']) world.equipment[id].assignedRouteId = 'TR-9999';
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 4 }]);
    runUntil(engine, () => a.status === 'atDock' || a.status === 'unloading');
    engine.step();
    expect(trucksOf(world, a)).toEqual(['PT-04']);
    // Jeden paleciak na TIR-a (2.12): gracz najpierw odwołuje PT-04, potem przestawia PT-01 z załadunku.
    expect(startUnload(world, a.id, 'PT-01').ok).toBe(false);
    expect(stopUnload(world, a.id, 'PT-04')).toEqual({ ok: true });
    expect(startUnload(world, a.id, 'PT-01')).toEqual({ ok: true });
    expect(world.equipment['PT-01'].assignedRouteId).toBeNull();
    expect(trucksOf(world, a)).toEqual(['PT-01']);
  });

  it('do jednego TIR-a nie da się dać drugiego paleciaka (2.12) – drugi stałby przed dokiem', () => {
    const { world, engine, list } = threeAtDocks();
    const [a, b] = list;
    expect(startUnload(world, a.id, trucksOf(world, b)[0]).ok).toBe(false);
    engine.step();
    expect(trucksOf(world, a)).toHaveLength(1);
  });

  it('wstrzymany TIR nie dostaje paleciaka od automatu, po „Wznów” dostaje', () => {
    const { world, engine, list } = threeAtDocks();
    const [a, , c] = list;
    expect(holdUnload(world, c.id)).toEqual({ ok: true });
    expect(holdUnload(world, a.id)).toEqual({ ok: true });
    engine.step();
    // paleciak zabrany z A nie trafia do wstrzymanego C
    expect(trucksOf(world, a)).toEqual([]);
    expect(trucksOf(world, c)).toEqual([]);
    expect(a.unloadHeld).toBe(true);
    expect(resumeUnload(world, c.id)).toEqual({ ok: true });
    engine.step();
    expect(trucksOf(world, c)).toHaveLength(1);
  });

  it('„Rozładuj teraz” na wstrzymanym TIR-ze zdejmuje wstrzymanie', () => {
    const { world, engine, list } = threeAtDocks();
    const [a, b] = list;
    holdUnload(world, a.id);
    engine.step();
    expect(startUnload(world, a.id, trucksOf(world, b)[0])).toEqual({ ok: true });
    expect(a.unloadHeld).toBe(false);
  });

  it('błędy: TIR nie przy rampie, wózek nie jest paleciakiem', () => {
    const { world, list } = threeAtDocks();
    const planned = addAppointment(world, world.time + 3600, [{ skuId: foodSku(world), pallets: 1 }]);
    const pt = Object.values(world.equipment).find((e) => e.type === 'palletTruck')!.id;
    const rt = Object.values(world.equipment).find((e) => e.type === 'reachTruck')!.id;
    expect(startUnload(world, planned.id, pt)).toEqual({ ok: false, reason: `TIR ${planned.id} nie stoi przy rampie.` });
    expect(startUnload(world, list[0].id, rt)).toEqual({ ok: false, reason: `${rt} to nie paleciak.` });
    expect(holdUnload(world, planned.id)).toEqual({ ok: false, reason: `TIR ${planned.id} nie stoi przy rampie.` });
    expect(startUnload(world, 'AW-9999', pt)).toEqual({ ok: false, reason: 'Nie ma takiej awizacji.' });
  });
});

describe('kontrola', () => {
  it('palety w buforze są sprawdzane po kolei, po 45 s każda', () => {
    const { world, engine } = setup();
    const a = addAppointment(world, world.time, [{ skuId: foodSku(world), pallets: 2 }]);
    runUntil(engine, () => a.status === 'unloading');
    // rozładunek „ręcznie”: palety z naczepy prosto na bufor
    for (const t of Object.values(world.tasks)) delete world.tasks[t.id];
    const trailer = world.locations[a.dockId!];
    const spots = Object.values(world.locations).filter((l) => l.type === 'buffer' && l.aisle === trailer.aisle);
    for (const l of spots) l.reservedByTaskId = null;
    a.palletIds.forEach((id, i) => {
      const p = world.pallets[id];
      trailer.palletIds = trailer.palletIds.filter((x) => x !== id);
      spots[i].palletIds = [id];
      p.locationId = spots[i].id;
    });
    const [p1, p2] = a.palletIds.map((id) => world.pallets[id]);
    for (let i = 0; i < CHECK_SECONDS + 1; i++) engine.step();
    expect(p1.status).toBe('checked');
    expect(p2.status).toBe('inbound');
    for (let i = 0; i < CHECK_SECONDS; i++) engine.step();
    expect(p2.status).toBe('checked');
  });
});

describe('pełny przepływ z wózkami', () => {
  it('TIR przyjeżdża, a jego palety lądują w rezerwie; dok się zwalnia', () => {
    const { world, engine } = setup(true);
    const a = addAppointment(world, world.time, [
      { skuId: foodSku(world, 0), pallets: 2 },
      { skuId: foodSku(world, 40), pallets: 1 },
    ]);
    for (let i = 0; i < 4 * 3600 && a.status !== 'closed'; i++) engine.step();
    expect(a.status).toBe('closed');
    for (const id of a.palletIds) {
      const p = world.pallets[id];
      expect(p.status).toBe('stored');
      expect(world.locations[p.locationId!].type).toBe('reserve');
    }
    expect(world.locations[a.dockId!].palletIds).toEqual([]);
    runUntil(engine, () => a.truck?.stage === 'gone', 600);
  });
});

describe('dzień przyjęć z całą flotą', () => {
  it('4 godziny od 6:00: TIR-y obsłużone, palety w rezerwie, bez kolizji i zakleszczeń', () => {
    const world = createInitialWorld(5);
    world.time = 6 * 3600; // gra startuje o 2:00; przyjęcia ruszają o 6:00
    const engine = new Engine(world, [createYardSystem(), createInboundSystem(), createVehicleSystem(buildLayoutGraph(world.layout))]);
    let aisleConflicts = 0;
    let longestWait = 0;
    const waiting = new Map<string, number>();
    for (let i = 0; i < 4 * 3600; i++) {
      engine.step();
      // W alei może być kilka wózków naraz, ale nie mogą na siebie najechać.
      const inAisles = Object.values(world.equipment).map((v) => ({ v, lane: aisleAt(world.layout, v.x, v.y) })).filter((x) => x.lane);
      for (let p = 0; p < inAisles.length; p++)
        for (let q = p + 1; q < inAisles.length; q++)
          if (inAisles[p].lane!.key === inAisles[q].lane!.key && Math.abs(inAisles[p].v.x - inAisles[q].v.x) < 1.8) aisleConflicts++;
      for (const v of Object.values(world.equipment)) {
        const ph = v.motion?.phases[v.motionIndex];
        const w = ph?.kind === 'wait' && ph.start <= world.time ? (waiting.get(v.id) ?? 0) + 1 : 0;
        waiting.set(v.id, w);
        longestWait = Math.max(longestWait, w);
      }
    }
    const closed = Object.values(world.appointments).filter((a) => a.status === 'closed');
    expect(closed.length).toBeGreaterThanOrEqual(3);
    // Wózki dzielą się po równo między dostawy (2.12), więc dostawa po odjeździe TIR-a może mieć jeszcze
    // palety w buforze – ale żadna nie utknęła: każda czeka w buforze z zadaniem rozlokowania.
    const tasked = new Set(Object.values(world.tasks).flatMap((t) => (t.type === 'putaway' && t.status !== 'done' && t.status !== 'cancelled' && t.palletId ? [t.palletId] : [])));
    let stored = 0;
    let total = 0;
    for (const a of closed)
      for (const id of a.palletIds) {
        total++;
        if (world.pallets[id].status === 'stored') stored++;
        else expect(tasked.has(id)).toBe(true);
      }
    expect(stored / total).toBeGreaterThan(0.8);
    expect(aisleConflicts).toBe(0);
    expect(longestWait).toBeLessThan(600);
  }, 120000);
});
