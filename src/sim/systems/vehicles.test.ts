import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import type { Equipment, Location, Pallet, WorldState } from '../model/types';
import { buildLayoutGraph, LANE_OFFSET_M, nodeAtPoint } from '../pathing/graph';
import { createInitialWorld } from '../worldgen/world';
import { createDemoSystem } from './demo';
import { createMoveTask, createPickTask, moveTargetProblem } from './tasks';
import { createPalletTruck, createReachTruck, createVehicleSystem, setVehicleRoles } from './vehicles';
import { PALLET_TRUCK_SPEC, REACH_TRUCK_SPEC } from '../movement/equipment';
import { aisleAt } from '../pathing/aisles';
import { sampleMotion } from '../movement/motion';
import { addRoute } from '../testing/outboundFixtures';
import { buildCells, cellsAt } from '../traffic/cells';
import { atHome } from '../traffic/traffic';

/** Domyślnie zostawia jeden wózek (RT-01), żeby testy pojedynczego zadania były proste; `fleet` = cała flota. */
function setup(seed = 7, demo = false, fleet = false) {
  const world = createInitialWorld(seed);
  if (!fleet) world.equipment = { 'RT-01': world.equipment['RT-01'] };
  const graph = buildLayoutGraph(world.layout);
  const engine = new Engine(world, [createDemoSystem(() => demo), createVehicleSystem(graph)]);
  return { world, engine };
}

/** Paleta z rezerwy w danej alei i wolna, pasująca lokacja w innej alei. */
function pickMove(world: WorldState, fromAisle: string, toAisle: string): { pallet: Pallet; target: Location } {
  const inAisle = (l: Location, key: string) => `${l.zone}-${String(l.aisle).padStart(2, '0')}` === key;
  const pallet = Object.values(world.pallets).find((p) => {
    const loc = p.locationId ? world.locations[p.locationId] : undefined;
    return loc && loc.type === 'reserve' && loc.level >= 3 && inAisle(loc, fromAisle);
  })!;
  const target = Object.values(world.locations).find(
    (l) => inAisle(l, toAisle) && moveTargetProblem(pallet, world.skus[pallet.skuId!], l) === null,
  )!;
  return { pallet, target };
}

function runUntil(engine: Engine, done: () => boolean, maxSteps = 2000): number {
  for (let i = 0; i < maxSteps; i++) {
    if (done()) return i;
    engine.step();
  }
  throw new Error('zadanie się nie skończyło');
}

describe('wózek wykonuje zadanie przeniesienia', () => {
  it('paleta trafia do celu, źródło pustoszeje, rezerwacja znika, wózek wraca na parking', () => {
    const { world, engine } = setup();
    const { pallet, target } = pickMove(world, 'B-07', 'B-12');
    const sourceId = pallet.locationId!;

    const result = createMoveTask(world, pallet.id, target.id, engine.changes);
    expect(result.ok).toBe(true);
    expect(target.reservedByTaskId).not.toBeNull();

    const truck = world.equipment['RT-01'];
    const steps = runUntil(engine, () => truck.tasksDone === 1);

    expect(pallet.locationId).toBe(target.id);
    expect(target.palletIds).toEqual([pallet.id]);
    expect(world.locations[sourceId].palletIds).toEqual([]);
    expect(target.reservedByTaskId).toBeNull();
    expect(pallet.carriedBy).toBeNull();
    expect(Object.keys(world.tasks)).toHaveLength(0);
    // realny czas: od kilkudziesięciu sekund do kilku minut
    expect(steps).toBeGreaterThan(60);
    expect(steps).toBeLessThan(400);

    runUntil(engine, () => truck.motion === null && Math.hypot(truck.x - world.layout.parking.x, truck.y - world.layout.parking.y) < 0.01);
  });

  it('w trakcie jazdy paleta jest na wózku, a nie w lokacji', () => {
    const { world, engine } = setup();
    const { pallet, target } = pickMove(world, 'B-03', 'B-05');
    createMoveTask(world, pallet.id, target.id, engine.changes);
    const truck = world.equipment['RT-01'];
    runUntil(engine, () => truck.carryingPalletId !== null);
    expect(pallet.locationId).toBeNull();
    expect(pallet.carriedBy).toBe('RT-01');
  });

  it('migawka zmian zawiera ruszone palety i lokacje', () => {
    const { world, engine } = setup();
    const { pallet, target } = pickMove(world, 'B-07', 'B-08');
    createMoveTask(world, pallet.id, target.id, engine.changes);
    const truck = world.equipment['RT-01'];
    runUntil(engine, () => truck.tasksDone === 1);
    const changes = engine.changes.take(world)!;
    expect(changes.pallets.map((p) => p.id)).toContain(pallet.id);
    expect(changes.locations.map((l) => l.id)).toContain(target.id);
    expect(engine.changes.take(world)).toBeNull();
  });
});

/** Paleta testowa na naczepie doku PZ-03. */
function palletOnTrailer(world: WorldState, id = 'TEST-1'): Pallet {
  const sku = Object.values(world.skus).find((s) => !s.hazardous)!;
  const pallet: Pallet = {
    id,
    skuId: sku.id,
    lines: [{ skuId: sku.id, cartons: 10, batch: 'L1', bestBefore: '2028-01-01' }],
    heightCm: 140,
    weightKg: 500,
    status: 'inbound',
    locationId: 'PZ-03',
    carriedBy: null,
  };
  world.pallets[id] = pallet;
  world.locations['PZ-03'].palletIds.push(id);
  return pallet;
}

describe('różne lokacje i sprzęt', () => {
  it('paleciak zdejmuje paletę z naczepy na bufor bez podnoszenia wideł', () => {
    const { world, engine } = setup();
    const pt = createPalletTruck('PT-01', world.layout.dockParking.x, world.layout.dockParking.y);
    world.equipment = { [pt.id]: pt };
    const pallet = palletOnTrailer(world);
    const r = createMoveTask(world, pallet.id, 'PZ-03-011-0-1', engine.changes, { equipment: 'palletTruck' });
    expect(r.ok).toBe(true);

    let maxFork = 0;
    runUntil(engine, () => {
      maxFork = Math.max(maxFork, pt.forkCm);
      return pt.tasksDone === 1;
    });
    expect(pallet.locationId).toBe('PZ-03-011-0-1');
    expect(world.locations['PZ-03'].palletIds).toEqual([]);
    expect(maxFork).toBeLessThanOrEqual(PALLET_TRUCK_SPEC.maxLiftCm);
  });

  it('zadanie kończy się po odłożeniu palety, a wózek wyjeżdża z alei bez postoju na skrzyżowaniu', () => {
    const { world, engine } = setup();
    const { pallet, target } = pickMove(world, 'B-05', 'B-07');
    createMoveTask(world, pallet.id, target.id, engine.changes);
    const truck = world.equipment['RT-01'];
    runUntil(engine, () => truck.tasksDone === 1);
    // Koniec zadania zaraz po odłożeniu; dalsza jazda to zwykły powrót (można go przerwać nowym zadaniem).
    expect(truck.taskId).toBeNull();
    expect(truck.motion).not.toBeNull();
    const net = buildCells(buildLayoutGraph(world.layout));
    runUntil(engine, () => {
      if (!truck.motion) expect(cellsAt(net, truck.x, truck.y, truck.heading).some((c) => c.startsWith('x'))).toBe(false);
      return truck.motion === null;
    });
  });

  it('wózek bez pracy wraca na swój postój', () => {
    const { world, engine } = setup();
    const pt = createPalletTruck('PT-01', 60, 4.8);
    pt.home = { ...world.layout.dockParking };
    world.equipment = { [pt.id]: pt };
    runUntil(engine, () => pt.motion === null && Math.hypot(pt.x - pt.home.x, pt.y - pt.home.y) < 0.01, 300);
  });
});

describe('walidacja zadania', () => {
  const { world, engine } = setup();
  const occupied = (zone: string) =>
    Object.values(world.locations).find((l) => l.zone === zone && l.type === 'reserve' && l.palletIds.length > 0)!;

  it('odrzuca zajętą lokację', () => {
    const a = occupied('B');
    // Zajęte miejsce w rezerwie (na półkę swojego towaru paleta może jechać – to uzupełnienie).
    const b = Object.values(world.locations).find((l) => l.id !== a.id && l.zone === 'B' && l.type === 'reserve' && l.palletIds.length > 0)!;
    const r = createMoveTask(world, a.palletIds[0], b.id, engine.changes);
    expect(r).toEqual({ ok: false, reason: 'Lokacja jest zajęta.' });
  });

  it('odrzuca chemię poza strefą C i zwykły towar w strefie C', () => {
    const chem = world.pallets[occupied('C').palletIds[0]];
    const freeB = Object.values(world.locations).find((l) => l.zone === 'B' && l.level === 1 && l.palletIds.length === 0)!;
    expect(moveTargetProblem(chem, world.skus[chem.skuId!], freeB)).toMatch(/strefie C/);

    const food = world.pallets[occupied('B').palletIds[0]];
    const freeC = Object.values(world.locations).find((l) => l.zone === 'C' && l.level === 1 && l.palletIds.length === 0)!;
    expect(moveTargetProblem(food, world.skus[food.skuId!], freeC)).toMatch(/strefie C/);
  });

  it('chemia może stanąć w buforze przyjęć, a naczepa mieści cały ładunek', () => {
    const chem = world.pallets[occupied('C').palletIds[0]];
    expect(moveTargetProblem(chem, world.skus[chem.skuId!], world.locations['PZ-03-001-0-1'])).toBeNull();
    const trailer = { ...world.locations['PZ-03'], palletIds: ['x', 'y'] };
    expect(moveTargetProblem(chem, world.skus[chem.skuId!], trailer)).toBeNull();
    trailer.palletIds = Array.from({ length: 33 }, (_, i) => `p${i}`);
    expect(moveTargetProblem(chem, world.skus[chem.skuId!], trailer)).toBe('Lokacja jest zajęta.');
  });

  it('odrzuca paletę za wysoką na poziom', () => {
    const tall = Object.values(world.pallets).find((p) => p.heightCm > 150 && p.locationId && world.locations[p.locationId].zone === 'B')!;
    const top = Object.values(world.locations).find((l) => l.zone === 'B' && l.level === 5 && l.palletIds.length === 0)!;
    expect(moveTargetProblem(tall, world.skus[tall.skuId!], top)).toMatch(/za wysoka/);
  });

  it('nie pozwala zlecić tej samej palety dwa razy', () => {
    const { pallet, target } = pickMove(world, 'B-10', 'B-11');
    expect(createMoveTask(world, pallet.id, target.id, engine.changes).ok).toBe(true);
    const other = Object.values(world.locations).find(
      (l) => l.id !== target.id && moveTargetProblem(pallet, world.skus[pallet.skuId!], l) === null,
    )!;
    expect(createMoveTask(world, pallet.id, other.id, engine.changes)).toEqual({
      ok: false,
      reason: 'Ta paleta ma już zlecone przeniesienie.',
    });
  });
});

describe('tryb demo', () => {
  it('sam zleca kolejne przeniesienia', () => {
    const { world, engine } = setup(11, true);
    const truck = world.equipment['RT-01'];
    runUntil(engine, () => truck.tasksDone >= 3, 3000);
  });

  it('przy tym samym seedzie robi te same ruchy', () => {
    const run = () => {
      const { world, engine } = setup(5, true);
      for (let i = 0; i < 1200; i++) engine.step();
      return { rng: world.rngState, done: world.equipment['RT-01'].tasksDone, x: world.equipment['RT-01'].x };
    };
    expect(run()).toEqual(run());
  });
});

describe('flota i przydział zadań', () => {
  /** Paleta z rezerwy strefy B leżąca w zadanym zakresie x i pasujący cel w tej samej alei. */
  function moveNearX(world: WorldState, minX: number, maxX: number): { pallet: Pallet; target: Location } {
    const pallet = Object.values(world.pallets).find((p) => {
      const loc = p.locationId ? world.locations[p.locationId] : undefined;
      return loc && loc.type === 'reserve' && loc.zone === 'B' && loc.x >= minX && loc.x <= maxX;
    })!;
    const source = world.locations[pallet.locationId!];
    const target = Object.values(world.locations).find(
      (l) => l.zone === 'B' && l.aisle === source.aisle && moveTargetProblem(pallet, world.skus[pallet.skuId!], l) === null,
    )!;
    return { pallet, target };
  }

  it('świat startowy ma 6 reach trucków, 4 paleciaki (2 rozładunek, 2 załadunek) i 18 wózków kompletacyjnych, każdy na swoim postoju', () => {
    const { world } = setup(7, false, true);
    const types = Object.values(world.equipment).map((e) => e.type);
    expect(types.filter((t) => t === 'reachTruck')).toHaveLength(6);
    expect(types.filter((t) => t === 'palletTruck')).toHaveLength(4);
    expect(['PT-01', 'PT-02'].map((id) => world.equipment[id].roles)).toEqual([['unload'], ['unload']]);
    expect(['PT-03', 'PT-04'].map((id) => world.equipment[id].roles)).toEqual([['load'], ['load']]);
    expect(types.filter((t) => t === 'orderPicker')).toHaveLength(18);
    expect(world.equipment['KP-01'].type).toBe('orderPicker');
    const homes = new Set(Object.values(world.equipment).map((e) => `${e.home.x}:${e.home.y}`));
    expect(homes.size).toBe(28);
    for (const e of Object.values(world.equipment)) expect([e.x, e.y]).toEqual([e.home.x, e.home.y]);
  });

  it('zadanie dostaje najbliższy wolny wózek', () => {
    const { world, engine } = setup();
    const near = createReachTruck('RT-A', 40, 4.8);
    const far = createReachTruck('RT-B', 110, 4.8);
    world.equipment = { [near.id]: near, [far.id]: far };
    const east = moveNearX(world, 100, 112);
    const west = moveNearX(world, 48, 56);
    const tEast = createMoveTask(world, east.pallet.id, east.target.id, engine.changes);
    const tWest = createMoveTask(world, west.pallet.id, west.target.id, engine.changes);
    engine.step();
    expect(tEast.ok && tEast.task.assignedTo).toBe('RT-B');
    expect(tWest.ok && tWest.task.assignedTo).toBe('RT-A');
  });

  it('reach truck nie bierze zadania dla paleciaka', () => {
    const { world, engine } = setup();
    const pallet = palletOnTrailer(world);
    const r = createMoveTask(world, pallet.id, 'PZ-03-011-0-1', engine.changes, { equipment: 'palletTruck' });
    for (let i = 0; i < 20; i++) engine.step();
    expect(r.ok && r.task.status).toBe('open');
  });

  it('wyższy priorytet idzie pierwszy, nawet gdy przyszedł później', () => {
    const { world, engine } = setup();
    const a = moveNearX(world, 48, 56);
    const b = moveNearX(world, 100, 112);
    const low = createMoveTask(world, a.pallet.id, a.target.id, engine.changes);
    const high = createMoveTask(world, b.pallet.id, b.target.id, engine.changes, { priority: 2 });
    engine.step();
    expect(high.ok && high.task.status).toBe('inProgress');
    expect(low.ok && low.task.status).toBe('open');
  });

  it('demo z całą flotą: ten sam seed, te same ruchy', () => {
    const run = () => {
      const { world, engine } = setup(5, true, true);
      for (let i = 0; i < 900; i++) engine.step();
      return Object.values(world.equipment).map((e) => [e.id, e.tasksDone, Math.round(e.x * 100)]);
    };
    const first = run();
    expect(first).toEqual(run());
    const busy = first.filter(([, done]) => (done as number) > 0);
    expect(busy.length).toBeGreaterThanOrEqual(2);
  });
});

describe('ruch w alejach', () => {
  /** Dwa reach trucki na górnej alei głównej i dwa przeniesienia w alei B-07. */
  function twoInAisle(level = 3) {
    const { world, engine } = setup();
    const a = createReachTruck('RT-A', 110, 4.8);
    const b = createReachTruck('RT-B', 150, 4.8);
    world.equipment = { [a.id]: a, [b.id]: b };
    const inB07 = (l: Location) => l.zone === 'B' && l.aisle === 7;
    const pallets = Object.values(world.pallets)
      .filter((p) => {
        const loc = p.locationId ? world.locations[p.locationId] : undefined;
        return loc && loc.type === 'reserve' && inB07(loc) && loc.level >= level;
      })
      .slice(0, 2);
    for (const p of pallets) {
      const target = Object.values(world.locations).find((l) => inB07(l) && moveTargetProblem(p, world.skus[p.skuId!], l) === null && !l.reservedByTaskId)!;
      createMoveTask(world, p.id, target.id, engine.changes);
    }
    return { world, engine, a, b };
  }

  /** Para wózków w tej samej alei: odległość wzdłuż osi (przedni minus tylny w kierunku ruchu). */
  const sameAisle = (world: WorldState, p: Equipment, q: Equipment) => {
    const ap = aisleAt(world.layout, p.x, p.y);
    const aq = aisleAt(world.layout, q.x, q.y);
    return ap && aq && ap.key === aq.key ? ap : null;
  };

  it('dwa wózki mogą być w jednej alei naraz, jeden za drugim, bez najeżdżania i wyprzedzania', () => {
    const { world, engine, a, b } = twoInAisle();
    let together = false;
    let order: string | null = null;
    runUntil(engine, () => {
      const lane = sameAisle(world, a, b);
      if (lane) {
        together = true;
        expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual(1.8);
        const front = (a.x - b.x) * lane.dir > 0 ? a.id : b.id;
        order ??= front;
        expect(front).toBe(order);
      } else order = null;
      return a.tasksDone + b.tasksDone === 2;
    }, 3000);
    expect(together).toBe(true);
  });

  it('za reach truckiem z podniesionymi widłami tylny trzyma co najmniej 5 m wolnego', () => {
    const { world, engine, a, b } = twoInAisle(4);
    const half = (REACH_TRUCK_SPEC.lengthM + REACH_TRUCK_SPEC.lengthM) / 2;
    runUntil(engine, () => {
      const lane = sameAisle(world, a, b);
      if (lane) {
        for (const [front, rear] of [[a, b], [b, a]]) {
          const ahead = (front.x - rear.x) * lane.dir;
          if (ahead > 0 && front.forkCm > 50 && rear.motion && rear.motion.phases[rear.motionIndex]?.kind === 'drive') {
            expect(ahead - half).toBeGreaterThanOrEqual(4.9);
          }
        }
      }
      return a.tasksDone + b.tasksDone === 2;
    }, 3000);
  });

  it('demo z całą flotą: w alejach nikt na nikogo nie najeżdża i nikt nie jedzie pod prąd', () => {
    const { world, engine } = setup(9, true, true);
    const prev = new Map<string, number>();
    for (let i = 0; i < 1800; i++) {
      engine.step();
      const vs = Object.values(world.equipment);
      for (const v of vs) {
        // Wnętrze alei bez pasa alei głównej na jej końcach (tam wolno zawracać przez skrzyżowanie).
        const a = aisleAt(world.layout, v.x, v.y);
        const lane = a && v.x > a.x1 + LANE_OFFSET_M + 0.2 && v.x < a.x2 - LANE_OFFSET_M - 0.2 ? a : null;
        const was = prev.get(v.id);
        if (lane && was !== undefined && Math.abs(v.x - was) > 1e-6) expect(Math.sign(v.x - was), v.id).toBe(lane.dir);
        prev.set(v.id, lane ? v.x : NaN);
      }
      for (let p = 0; p < vs.length; p++) {
        for (let q = p + 1; q < vs.length; q++) {
          if (sameAisle(world, vs[p], vs[q])) expect(Math.abs(vs[p].x - vs[q].x), `${vs[p].id} ${vs[q].id}`).toBeGreaterThanOrEqual(1.8);
        }
      }
    }
  });
});

describe('postoje i odstępy', () => {
  it('każdy wózek stoi na końcu ślepego odgałęzienia, w strefie ładowania', () => {
    const { world } = setup(7, false, true);
    const graph = buildLayoutGraph(world.layout);
    const charging = world.layout.areas.filter((a) => a.kind === 'charging');
    for (const e of Object.values(world.equipment)) {
      const node = nodeAtPoint(graph, e.home.x, e.home.y)!;
      expect(graph.adjacency[node], e.id).toHaveLength(1);
      const inside = charging.some((a) => e.home.x >= a.x && e.home.x <= a.x + a.w && e.home.y >= a.y && e.home.y <= a.y + a.h);
      expect(inside, e.id).toBe(true);
    }
  });
});

describe('ruch na odcinkach', () => {
  /** Cała flota: demo przeniesień reach truckami i kilkanaście kompletacji w alejach strefy B. */
  function busyHall(seed = 9) {
    const { world, engine } = setup(seed, true, true);
    const picks = Object.values(world.locations)
      .filter((l) => l.pickSku && l.zone === 'B' && l.palletIds.length > 0)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    const spots = Object.values(world.locations).filter((l) => l.type === 'staging' && l.palletIds.length === 0 && !l.reservedByTaskId);
    const tasks: string[] = [];
    for (let i = 0; i < 14 && i < spots.length; i++) {
      const stops = [picks[(i * 7) % picks.length], picks[(i * 7 + 3) % picks.length]];
      const { order } = addRoute(world, world.time + 6 * 3600, stops.map((l) => ({ skuId: l.pickSku!.skuId, cartons: 2 })));
      const r = createPickTask(world, order.id, stops.map((l) => ({ locationId: l.id, skuId: l.pickSku!.skuId, cartons: 2 })), spots[i].id, engine.changes);
      if (r.ok) tasks.push(r.task.id);
    }
    const net = buildCells(buildLayoutGraph(world.layout));
    return { world, engine, net, tasks };
  }

  /** Odcinki pod środkiem wózka (zaparkowany na stanowisku – żadne). */
  const under = (net: ReturnType<typeof buildCells>, v: Equipment) => (!v.motion && atHome(v) ? [] : cellsAt(net, v.x, v.y, v.heading));

  it('cała flota z kompletacją, 30 min: nigdy dwa wózki w jednym odcinku, nikt nie czeka na skrzyżowaniu', { timeout: 120_000 }, () => {
    const { world, engine, net } = busyHall();
    const shared: string[] = [];
    let waitsOnJunction = 0;
    for (let i = 0; i < 1800; i++) {
      engine.step();
      const owner = new Map<string, string>();
      for (const v of Object.values(world.equipment)) {
        for (const c of under(net, v)) {
          const o = owner.get(c);
          if (o && o !== v.id) shared.push(`${world.time}s ${o}/${v.id} ${c}`);
          owner.set(c, v.id);
        }
        const ph = v.motion?.phases[v.motionIndex];
        if (ph?.kind === 'wait' && ph.start <= world.time && cellsAt(net, v.x, v.y, v.heading).some((c) => c.startsWith('x'))) waitsOnJunction++;
      }
    }
    expect(shared.slice(0, 10)).toEqual([]);
    expect(waitsOnJunction).toBe(0);
  });

  it('obraz się nie cofa: krok nie zmienia planu w czasie, który UI mogło już narysować (do 1 kroku po migawce)', { timeout: 120_000 }, () => {
    const { world, engine } = busyHall();
    const prev = new Map<string, { motion: Equipment['motion']; x: number; y: number }>();
    const jumps: string[] = [];
    for (let i = 0; i < 900; i++) {
      // Migawka po poprzednim kroku: UI rysuje do world.time + ułamek kroku.
      const shown = world.time;
      engine.step();
      for (const v of Object.values(world.equipment)) {
        const p = prev.get(v.id);
        if (p) {
          for (let t = shown; t < shown + 1; t += 0.1) {
            const a = p.motion ? sampleMotion(p.motion, t) : p;
            const b = v.motion ? sampleMotion(v.motion, t) : v;
            const d = Math.hypot(a.x - b.x, a.y - b.y);
            if (d > 0.01) jumps.push(`${t.toFixed(1)} ${v.id} ${d.toFixed(2)} m`);
          }
        }
        prev.set(v.id, { motion: v.motion ? { phases: v.motion.phases } : null, x: v.x, y: v.y });
      }
    }
    expect(jumps.slice(0, 10)).toEqual([]);
  });

  it('kompletatorzy i reach trucki w tych samych alejach kończą zadania', { timeout: 300_000 }, () => {
    const { world, engine, tasks } = busyHall(5);
    runUntil(engine, () => tasks.every((id) => !world.tasks[id]), 3 * 3600);
    const rt = Object.values(world.equipment).filter((e) => e.type === 'reachTruck');
    expect(rt.reduce((s, e) => s + e.tasksDone, 0)).toBeGreaterThan(3);
  });
});

describe('zadanie dla wskazanego wózka', () => {
  it('czeka na wybrany wózek, nawet gdy inny wolny jest bliżej', () => {
    const { world, engine } = setup();
    const near = createReachTruck('RT-A', 40, 4.8);
    const far = createReachTruck('RT-B', 110, 4.8);
    world.equipment = { [near.id]: near, [far.id]: far };
    const { pallet, target } = pickMove(world, 'B-03', 'B-04');
    const r = createMoveTask(world, pallet.id, target.id, engine.changes, { vehicleId: 'RT-B' });
    engine.step();
    expect(r.ok && r.task.assignedTo).toBe('RT-B');
  });

  it('odrzuca wózek, który się do zadania nie nadaje', () => {
    const { world, engine } = setup();
    world.equipment['PT-09'] = createPalletTruck('PT-09', 35, 100);
    const { pallet, target } = pickMove(world, 'B-03', 'B-04');
    const r = createMoveTask(world, pallet.id, target.id, engine.changes, { vehicleId: 'PT-09' });
    expect(r).toEqual({ ok: false, reason: 'Wózek PT-09 nie nadaje się do tego zadania.' });
  });
});

describe('role reach trucków', () => {
  it('wózek „tylko rozlokowanie” nie bierze przeniesienia, a bierze rozlokowanie', () => {
    const { world, engine } = setup();
    expect(setVehicleRoles(world, 'RT-01', ['putaway'])).toEqual({ ok: true });
    const a = pickMove(world, 'B-03', 'B-04');
    const move = createMoveTask(world, a.pallet.id, a.target.id, engine.changes);
    engine.step();
    expect(move.ok && move.task.assignedTo).toBeNull();
    const b = pickMove(world, 'B-05', 'B-06');
    const putaway = createMoveTask(world, b.pallet.id, b.target.id, engine.changes, { type: 'putaway', priority: -1 });
    engine.step();
    expect(putaway.ok && putaway.task.assignedTo).toBe('RT-01');
  });

  it('przeniesienie wskazanym wózkiem idzie mimo ról', () => {
    const { world, engine } = setup();
    setVehicleRoles(world, 'RT-01', ['putaway']);
    const { pallet, target } = pickMove(world, 'B-03', 'B-04');
    const r = createMoveTask(world, pallet.id, target.id, engine.changes, { vehicleId: 'RT-01' });
    engine.step();
    expect(r.ok && r.task.assignedTo).toBe('RT-01');
  });

  it('demo nie zleca przeniesień, gdy żaden wolny wózek ich nie robi', () => {
    const { world, engine } = setup(7, true);
    setVehicleRoles(world, 'RT-01', ['putaway']);
    for (let i = 0; i < 30; i++) engine.step();
    expect(Object.keys(world.tasks)).toHaveLength(0);
  });

  it('role nadaje się reach truckom i paleciakom; paleciak bez rozładunku zostawia TIR-a dostawy', () => {
    const { world } = setup(7, false, true);
    expect(setVehicleRoles(world, 'KP-01', ['putaway'])).toEqual({ ok: false, reason: 'Role nadaje się tylko reach truckom i paleciakom.' });
    world.equipment['PT-01'].assignedAppointmentId = 'AW-0001';
    expect(setVehicleRoles(world, 'PT-01', ['load', 'putaway']).ok).toBe(true);
    expect(world.equipment['PT-01'].roles).toEqual(['load']);
    expect(world.equipment['PT-01'].assignedAppointmentId).toBeNull();
    expect(setVehicleRoles(world, 'PT-01', ['unload', 'load']).ok).toBe(true);
    expect(world.equipment['PT-01'].roles).toBeUndefined(); // wszystkie role
    expect(setVehicleRoles(world, 'XX-01', [])).toEqual({ ok: false, reason: 'Nie ma takiego wózka.' });
  });
});

describe('widły przy kolejnym zadaniu', () => {
  it('zadanie dla wózka z widłami w górze: najpierw opuszcza widły, nie jeździ z widłami w górze', () => {
    const { world, engine } = setup();
    const rt = world.equipment['RT-01'];
    // Wózek stoi z widłami wysoko (np. dopiero co odłożył paletę na 4. poziomie).
    rt.forkCm = 400;
    const { pallet, target } = pickMove(world, 'B-03', 'B-05');
    expect(createMoveTask(world, pallet.id, target.id, engine.changes, { vehicleId: 'RT-01' }).ok).toBe(true);
    engine.step();
    const phases = rt.motion!.phases.slice(rt.motionIndex);
    const firstDrive = phases.findIndex((p) => p.kind === 'drive');
    expect(phases.slice(0, firstDrive).some((p) => p.kind === 'lower' && p.forkFrom === 400)).toBe(true);
    for (const p of phases) if (p.kind === 'drive') expect(Math.max(p.forkFrom, p.forkTo)).toBeLessThanOrEqual(50);
  });
});
