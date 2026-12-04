import { describe, expect, it } from 'vitest';
import { Engine } from '../engine';
import type { Route, Task, WorldState } from '../model/types';
import { buildLayoutGraph } from '../pathing/graph';
import { runUntil } from '../testing/inboundFixtures';
import { atHome } from '../traffic/traffic';
import { CANDIDATES_PER_DAY, DEFAULT_CREW, hireInitialStaff, NEW_HIRE_PRODUCTIVITY, tempoOn } from '../worldgen/staff';
import { createInitialWorld } from '../worldgen/world';
import { createReplenishmentSystem, setPickThresholds } from './replenishment';
import {
  assignOperator,
  BREAK_AFTER_S,
  BREAK_SECONDS,
  createStaffSystem,
  crewReady,
  FATIGUE_MAX,
  manualSeconds,
  moveWorkerShift,
  NIGHT_PENALTY,
  orderAgency,
  PERMIT_FOR,
  dismissWorker,
  agencyArrival,
  hireArrival,
  hireCandidate,
  tickStaff,
  workerTempo,
} from './staff';
import { createVehicleSystem } from './vehicles';

/** Świat o 6:00 – testy zmian startują od porannej zmiany (jak gra). */
function morningWorld(seed: number): WorldState {
  const world = createInitialWorld(seed);
  world.time = 6 * 3600;
  return world;
}

const onDuty = (world: WorldState) => Object.values(world.workers).filter((w) => w.state !== 'off');
const manned = (world: WorldState, type: string) =>
  Object.values(world.equipment).filter((e) => e.type === type && e.operatorId).length;

function setupRt() {
  const world = morningWorld(7);
  for (const l of Object.values(world.locations)) if (l.pickSku) l.pickSku.min = 1;
  world.equipment = { 'RT-01': world.equipment['RT-01'] };
  hireInitialStaff(world);
  const graph = buildLayoutGraph(world.layout);
  const engine = new Engine(world, [createStaffSystem(), createReplenishmentSystem(), createVehicleSystem(graph)]);
  return { world, engine };
}
/** Półka kompletacyjna z rezerwą: opróżniamy ją, żeby powstało zadanie uzupełnienia. */
function emptySlot(world: WorldState) {
  const loc = Object.values(world.locations)
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .find(
      (l) =>
        l.pickSku &&
        l.zone === 'B' &&
        Object.values(world.pallets).some((p) => p.skuId === l.pickSku!.skuId && p.locationId && world.locations[p.locationId].type === 'reserve'),
    )!;
  const p = world.pallets[loc.palletIds[0]];
  p.lines = [{ ...p.lines[0], cartons: 1 }];
  setPickThresholds(world, loc.id, 1, loc.pickSku!.max);
  return loc;
}

describe('obsada zmiany', () => {
  it('przyjście w trakcie zmiany (2:00): nocna zmiana pracuje – nikt nie idzie naraz na „zaległą” przerwę', () => {
    const world = createInitialWorld(3);
    world.time = 2 * 3600;
    hireInitialStaff(world);
    const engine = new Engine(world, [createStaffSystem()]);
    for (let i = 0; i < 3600; i++) engine.step();
    expect(onDuty(world).every((w) => w.shift === 'night')).toBe(true);
    expect(onDuty(world).filter((w) => w.state === 'break')).toHaveLength(0);
    // Przerwa przypada najwcześniej 2 h po przyjściu (4:00), a nie idą wszyscy naraz.
    runUntil(engine, () => world.time >= 4.5 * 3600, 3 * 3600); // 4:30
    const crew = onDuty(world);
    const away = crew.filter((w) => w.state === 'break').length;
    expect(away).toBeGreaterThan(0);
    expect(away).toBeLessThan(crew.length / 2);
  });

  it('o 6:00 przychodzi zmiana poranna i siada na wózki według uprawnień', () => {
    const world = morningWorld(3);
    hireInitialStaff(world);
    tickStaff(world);
    expect(onDuty(world).every((w) => w.shift === 'morning')).toBe(true);
    const c = DEFAULT_CREW.morning;
    expect(onDuty(world)).toHaveLength(c.RT + c.PT + c.KP + c.office);
    expect(manned(world, 'reachTruck')).toBe(c.RT);
    expect(manned(world, 'palletTruck')).toBe(c.PT);
    expect(manned(world, 'orderPicker')).toBe(c.KP);
    expect(Object.values(world.workers).filter((w) => w.atDesk)).toHaveLength(c.office);
    for (const eq of Object.values(world.equipment)) {
      if (!eq.operatorId) continue;
      const op = world.workers[eq.operatorId];
      expect(op.equipmentId).toBe(eq.id);
      expect(op.permits).toContain(PERMIT_FOR[eq.type]);
    }
  });

  it('bez wymogu obsady wózek jest zawsze gotowy (stare światy i testy)', () => {
    const world = morningWorld(3);
    expect(crewReady(world, world.equipment['RT-01'])).toBe(true);
  });

  it('o 14:00 poranna schodzi, popołudniowa przejmuje wózki', () => {
    const world = morningWorld(3);
    hireInitialStaff(world);
    tickStaff(world);
    world.time = 14 * 3600;
    tickStaff(world);
    const duty = onDuty(world);
    expect(duty.every((w) => w.shift === 'afternoon')).toBe(true);
    expect(manned(world, 'reachTruck')).toBe(DEFAULT_CREW.afternoon.RT);
    expect(Object.values(world.workers).filter((w) => w.atDesk)).toHaveLength(DEFAULT_CREW.afternoon.office);
    // Poranni po zmianie mają o dzień stażu więcej.
    const morning = Object.values(world.workers).filter((w) => w.shift === 'morning');
    expect(morning.every((w) => w.state === 'off' && w.equipmentId === null)).toBe(true);
  });

  it('uprawnienia: magazynier PT+KP, operator RT także PT i KP, biuro tylko biuro', () => {
    const world = morningWorld(3);
    hireInitialStaff(world);
    for (const w of Object.values(world.workers)) {
      const main = w.permits[0];
      if (main === 'RT') expect([...w.permits].sort()).toEqual(['KP', 'PT', 'RT']);
      else if (main === 'office') expect(w.permits).toEqual(['office']);
      else expect([...w.permits].sort()).toEqual(['KP', 'PT']);
    }
  });

  it('wprawa: na obcym wózku wolniej, po zmianie z ≥ 2 h na nim – dzień wprawy więcej', () => {
    const world = morningWorld(3);
    hireInitialStaff(world);
    const w = Object.values(world.workers).find((x) => x.permits[0] === 'KP')!;
    w.productivityCap = 1.1;
    w.skillDays = { KP: 500, PT: 0 };
    expect(tempoOn(w, 'KP')).toBeCloseTo(1.1);
    expect(tempoOn(w, 'PT')).toBeCloseTo(NEW_HIRE_PRODUCTIVITY);
    tickStaff(world);
    const pt = Object.values(world.equipment).find((e) => e.type === 'palletTruck' && !e.operatorId)!;
    expect(assignOperator(world, w.id, pt.id)).toEqual({ ok: true });
    tickStaff(world, 3 * 3600); // 3 h na paleciaku
    world.time = 14 * 3600;
    tickStaff(world);
    expect(w.state).toBe('off');
    expect(w.skillDays).toEqual({ KP: 500, PT: 1 });
  });

  it('przekazanie zmiany: nowa osoba dostaje wózek bez alej KP i bez stref uzupełniania RT', () => {
    const world = morningWorld(3);
    hireInitialStaff(world);
    tickStaff(world);
    const kp = Object.values(world.equipment).find((e) => e.type === 'orderPicker' && e.operatorId)!;
    const rt = Object.values(world.equipment).find((e) => e.type === 'reachTruck' && e.operatorId)!;
    kp.pickAisles = ['A-01'];
    kp.pickAislesManual = true;
    rt.replenishing = true;
    rt.replenishWork = ['replenish'];
    rt.replenishAisles = ['A-01'];
    world.time = 14 * 3600;
    tickStaff(world);
    expect(kp.pickAisles).toBeUndefined();
    expect(rt.replenishing).toBe(false);
    expect(rt.replenishAisles).toEqual([]);
  });

  it('w nocy obsadzona jest tylko część floty, reszta stoi bez człowieka', () => {
    const world = morningWorld(3);
    hireInitialStaff(world);
    world.time = 23 * 3600;
    tickStaff(world);
    const c = DEFAULT_CREW.night;
    expect(manned(world, 'reachTruck')).toBe(c.RT);
    expect(manned(world, 'palletTruck')).toBe(c.PT);
    expect(manned(world, 'orderPicker')).toBe(c.KP);
    const empty = Object.values(world.equipment).find((e) => !e.operatorId)!;
    expect(crewReady(world, empty)).toBe(false);
  });
});

describe('wybór stanowiska', () => {
  it('w nocy jedyny człowiek na PT siada na paleciak z załadunkiem, gdy czeka załadunek', () => {
    const world = morningWorld(3);
    hireInitialStaff(world);
    world.time = 22 * 3600;
    world.tasks['T-x'] = {
      id: 'T-x',
      type: 'load',
      priority: 2,
      requires: { equipment: 'palletTruck' },
      routeId: 'TR-x',
      assignedTo: null,
      createdAt: world.time,
      status: 'open',
    } as Task;
    tickStaff(world);
    const op = Object.values(world.workers).find((w) => w.state === 'onDuty' && w.permits[0] === 'PT')!;
    expect(world.equipment[op.equipmentId!].roles).toEqual(['load']);
    expect(manned(world, 'reachTruck')).toBe(DEFAULT_CREW.night.RT); // kierowcy RT zostają na reach truckach
  });

  it('stojący bez pracy przesiada się na pusty wózek, przy którym czeka praca', () => {
    const world = morningWorld(3);
    hireInitialStaff(world);
    world.time = 22 * 3600;
    tickStaff(world); // bez pracy: siada na pierwszy paleciak (rozładunek)
    const op = Object.values(world.workers).find((w) => w.state === 'onDuty' && w.permits[0] === 'PT')!;
    expect(world.equipment[op.equipmentId!].roles).toEqual(['unload']);
    world.tasks['T-x'] = { id: 'T-x', type: 'load', priority: 2, requires: { equipment: 'palletTruck' }, routeId: 'TR-x', assignedTo: null, createdAt: world.time, status: 'open' } as Task;
    world.time = 22 * 3600 + 30;
    tickStaff(world);
    expect(world.equipment[op.equipmentId!].roles).toEqual(['load']);
  });

  it('w grze (manual.crew) automat nie przesadza siedzących – tylko sadza przychodzących', () => {
    const world = morningWorld(3);
    world.manual = { crew: true };
    hireInitialStaff(world);
    world.time = 22 * 3600;
    tickStaff(world); // przychodzący siadają: kierowca PT na pierwszy paleciak (rozładunek)
    const op = Object.values(world.workers).find((w) => w.state === 'onDuty' && w.permits[0] === 'PT')!;
    const seatedOn = op.equipmentId;
    expect(world.equipment[seatedOn!].roles).toEqual(['unload']);
    world.tasks['T-x'] = { id: 'T-x', type: 'load', priority: 2, requires: { equipment: 'palletTruck' }, routeId: 'TR-x', assignedTo: null, createdAt: world.time, status: 'open' } as Task;
    world.time = 22 * 3600 + 30;
    tickStaff(world);
    expect(op.equipmentId).toBe(seatedOn);
  });
});

describe('praca i przekazanie wózka', () => {
  it('wózek bez człowieka nie bierze zadania, z człowiekiem – tak', () => {
    const { world, engine } = setupRt();
    const rt = world.equipment['RT-01'];
    // Gracz zdejmuje wszystkich ze stanowisk – automat nikogo nie posadzi (manual).
    engine.step();
    const op = world.workers[rt.operatorId!];
    expect(op).toBeDefined();
    for (const w of onDuty(world)) w.manual = true;
    rt.operatorId = null;
    op.equipmentId = null;
    emptySlot(world);
    for (let i = 0; i < 20; i++) engine.step();
    expect(rt.taskId).toBeNull();
    op.manual = false; // automat posadzi go z powrotem
    runUntil(engine, () => rt.taskId !== null, 60);
    expect(rt.operatorId).toBe(op.id);
  });

  it('schodzący kończy zadanie i odstawia wózek, zanim przejmie go następna zmiana', () => {
    const { world, engine } = setupRt();
    world.time = 14 * 3600 - 20; // koniec porannej zmiany za chwilę
    tickStaff(world);
    for (const w of onDuty(world)) Object.assign(w, { breaksTaken: 2, state: 'onDuty', breakUntil: undefined }); // przerwy już były
    engine.step();
    const rt = world.equipment['RT-01'];
    const first = rt.operatorId!;
    emptySlot(world);
    runUntil(engine, () => rt.taskId !== null, 15);
    // Zadanie w trakcie, a tu koniec zmiany.
    runUntil(engine, () => world.time >= 14 * 3600 + 1, 60);
    expect(rt.taskId).not.toBeNull();
    expect(world.workers[first].leaving).toBe(true);
    expect(rt.operatorId).toBe(first);
    runUntil(engine, () => rt.operatorId !== first, 3 * 3600);
    expect(rt.taskId).toBeNull();
    expect(atHome(rt)).toBe(true);
    expect(world.workers[first].state).toBe('off');
    expect(world.workers[rt.operatorId!].shift).toBe('afternoon');
  });
});

describe('tempo człowieka', () => {
  it('zmęczenie narasta od przerwy, w nocy tempo jest niższe', () => {
    const world = morningWorld(3);
    hireInitialStaff(world);
    tickStaff(world);
    const op = world.workers[world.equipment['RT-01'].operatorId!];
    op.productivity = 1;
    expect(workerTempo(op, 6 * 3600)).toBe(1);
    expect(workerTempo(op, 13 * 3600)).toBeCloseTo(1 - FATIGUE_MAX);
    op.lastBreakAt = 13 * 3600;
    expect(workerTempo(op, 13 * 3600)).toBe(1);
    op.shift = 'night';
    expect(workerTempo(op, 13 * 3600)).toBeCloseTo(1 - NIGHT_PENALTY);
  });

  it('wolniejszy operator wydłuża czynności ręczne, a jazdy nie', () => {
    const durations = (productivity: number) => {
      const { world, engine } = setupRt();
      engine.step();
      const rt = world.equipment['RT-01'];
      // Tempo na wózku = wprawa na nim (pełna) do pułapu.
      const op = world.workers[rt.operatorId!];
      op.productivityCap = productivity;
      op.skillDays = { RT: 1000 };
      emptySlot(world);
      runUntil(engine, () => rt.taskId !== null, 30);
      const phases = rt.motion!.phases.filter((p) => p.start >= world.time - 1);
      const of = (kind: string) => phases.filter((p) => p.kind === kind).map((p) => p.end - p.start);
      return { scan: of('scan'), drive: of('drive').reduce((a, b) => a + b, 0) };
    };
    const normal = durations(1);
    const slow = durations(0.5);
    expect(normal.scan.length).toBeGreaterThan(0);
    slow.scan.forEach((d, i) => expect(d).toBe(normal.scan[i] * 2));
    expect(slow.drive).toBeCloseTo(normal.drive);
  });

  it('bez wymogu obsady czasy są nominalne', () => {
    const world = morningWorld(3);
    expect(manualSeconds(world, world.equipment['KP-01'], 60)).toBe(60);
  });
});

describe('przerwy', () => {
  function shiftWorld() {
    const world = morningWorld(3);
    hireInitialStaff(world);
    tickStaff(world);
    return world;
  }
  const rtOnBreak = (world: WorldState) =>
    Object.values(world.workers).filter((w) => w.state === 'break' && w.equipmentId && world.equipment[w.equipmentId].type === 'reachTruck');

  it('na przerwie naraz najwyżej 1/3 grupy, a każdy dostaje dwie przerwy na zmianę', () => {
    const world = shiftWorld();
    let most = 0;
    for (world.time = 6 * 3600; world.time < 14 * 3600 - 1; world.time += 30) {
      // Wózki stoją bez zadań, a postój zalicza przerwę – tu sprawdzamy limit grupy, więc postój „nie trwa”.
      for (const w of Object.values(world.workers)) w.idleSince = world.time;
      tickStaff(world);
      most = Math.max(most, rtOnBreak(world).length);
    }
    expect(most).toBe(Math.max(1, Math.floor(DEFAULT_CREW.morning.RT / 3))); // najwyżej 1/3 operatorów RT naraz
    const rt = Object.values(world.workers).filter((w) => w.shift === 'morning' && w.permits[0] === 'RT');
    for (const w of rt) expect(w.breaksTaken).toBe(2);
  });

  it('przerwa nie zaczyna się przed porą i czeka na koniec zadania', () => {
    const world = shiftWorld();
    const eq = world.equipment['RT-01'];
    const op = world.workers[eq.operatorId!];
    eq.taskId = 'T-zajęty'; // pracuje cały czas – postój nie zalicza przerwy
    world.time = 6 * 3600 + BREAK_AFTER_S[0] - 60;
    tickStaff(world);
    expect(op.state).toBe('onDuty');
    world.time = 6 * 3600 + BREAK_AFTER_S[0];
    tickStaff(world);
    expect(op.state).toBe('break'); // zgłoszona: wózek nie weźmie już nowej pracy
    expect(crewReady(world, eq)).toBe(false);
    world.time += 10 * 60;
    tickStaff(world);
    expect(op.breakUntil).toBeUndefined(); // zadanie trwa – kwadrans jeszcze nie liczy się
    eq.taskId = null;
    tickStaff(world);
    expect(op.breakUntil).toBe(world.time + BREAK_SECONDS);
    world.time += BREAK_SECONDS;
    tickStaff(world);
    expect(op.state).toBe('onDuty');
    expect(op.breaksTaken).toBe(1);
  });

  it('postój bez pracy przed porą przerwy zalicza przerwę', () => {
    const world = shiftWorld();
    const eq = world.equipment['RT-01'];
    const op = world.workers[eq.operatorId!];
    eq.taskId = 'T-zajęty';
    world.time = 6 * 3600 + BREAK_AFTER_S[0] - 2 * 3600; // za wcześnie – postój się nie liczy
    tickStaff(world);
    eq.taskId = null;
    tickStaff(world);
    world.time += BREAK_SECONDS;
    tickStaff(world);
    expect(op.breaksTaken).toBe(0);
    world.time = 6 * 3600 + BREAK_AFTER_S[0] - 30 * 60; // pół godziny przed porą, stoi od dawna
    tickStaff(world);
    expect(op.breaksTaken).toBe(1);
    expect(op.state).toBe('onDuty');
    world.time = 6 * 3600 + BREAK_AFTER_S[0] + 60; // pora pierwszej minęła – nie idzie drugi raz
    tickStaff(world);
    expect(op.state).toBe('onDuty');
    expect(op.breaksTaken).toBe(1);
  });

  it('paleciak przy TIR-ze z załadunkiem nie idzie na przerwę w połowie – dopiero po TIR-ze', () => {
    const world = shiftWorld();
    const eq = Object.values(world.equipment).find((e) => e.type === 'palletTruck' && e.operatorId)!;
    const op = world.workers[eq.operatorId!];
    eq.taskId = 'T-ładuje';
    world.time = 6 * 3600 + 3600;
    tickStaff(world);
    const route = {
      id: 'TR-9', name: 'Test', waveId: 'FA-9', dockId: 'WZ-01', cutoff: 10 * 3600, stopOrder: [], orderIds: [],
      status: 'released', departedAt: null, truck: { stage: 'docked', motion: null, x: 0, y: 0, heading: 0, parkingSpot: null, stageUntil: null },
    } as Route;
    world.routes[route.id] = route;
    eq.assignedRouteId = route.id;
    world.time = 6 * 3600 + BREAK_AFTER_S[0];
    eq.taskId = null; // między dwiema paletami – chwila bez zadania
    tickStaff(world);
    expect(op.state).toBe('onDuty');
    route.paperwork = { remaining: 600, total: 600 }; // załadowany – dokumenty
    tickStaff(world);
    expect(op.state).toBe('break');
  });

  it('jedyna osoba w biurze też idzie na przerwę', () => {
    const world = shiftWorld();
    const clerk = Object.values(world.workers).find((w) => w.atDesk)!;
    world.time = 6 * 3600 + BREAK_AFTER_S[0];
    tickStaff(world);
    expect(clerk.state).toBe('break');
    expect(clerk.breakUntil).toBe(world.time + BREAK_SECONDS);
  });
});

describe('komendy gracza', () => {
  function shiftWorld() {
    const world = morningWorld(3);
    hireInitialStaff(world);
    tickStaff(world);
    return world;
  }
  const person = (world: WorldState, shift: string, permit: string) =>
    Object.values(world.workers).find((w) => w.shift === shift && w.permits[0] === permit)!;

  it('przesadzenie: na wolny wózek z uprawnieniem, automat go już nie rusza', () => {
    const world = shiftWorld();
    const free = Object.values(world.equipment).find((e) => e.type === 'orderPicker' && !e.operatorId)!;
    const clerk = Object.values(world.workers).find((w) => w.atDesk)!;
    expect(assignOperator(world, clerk.id, free.id).ok).toBe(false); // biuro bez uprawnień wózkowych
    const picker = Object.values(world.workers).find((w) => w.equipmentId && world.equipment[w.equipmentId].type === 'orderPicker')!;
    const from = picker.equipmentId!;
    expect(assignOperator(world, picker.id, free.id)).toEqual({ ok: true });
    expect(free.operatorId).toBe(picker.id);
    expect(world.equipment[from].operatorId).toBeNull();
    tickStaff(world);
    expect(picker.equipmentId).toBe(free.id);
  });

  it('przesadzenie na zajęty wózek czeka na koniec zadania; poprzedni operator wraca do automatu', () => {
    const world = shiftWorld();
    const [a, b] = ['KP-01', 'KP-02'].map((id) => world.equipment[id]);
    const wa = world.workers[a.operatorId!];
    const wb = world.workers[b.operatorId!];
    b.taskId = 'T-zajęty';
    expect(assignOperator(world, wa.id, b.id)).toEqual({ ok: true });
    expect(wa.pendingStation).toBe(b.id);
    expect(crewReady(world, a)).toBe(false); // wa czeka na przesiadkę – jego wózek nie bierze pracy
    tickStaff(world);
    expect(b.operatorId).toBe(wb.id);
    b.taskId = null;
    tickStaff(world);
    expect(b.operatorId).toBe(wa.id);
    expect(wa.pendingStation).toBeUndefined();
    tickStaff(world);
    expect(wb.equipmentId).not.toBeNull(); // automat posadził go na wolny KP
  });

  it('zdjęcie z wózka w trakcie zadania: po zadaniu i powrocie na postój', () => {
    const world = shiftWorld();
    const eq = world.equipment['RT-02'];
    const op = world.workers[eq.operatorId!];
    eq.taskId = 'T-zajęty';
    expect(assignOperator(world, op.id, null)).toEqual({ ok: true });
    tickStaff(world);
    expect(eq.operatorId).toBe(op.id); // jeszcze kończy
    expect(crewReady(world, eq)).toBe(false);
    eq.taskId = null;
    tickStaff(world);
    expect(op.equipmentId).toBeNull();
    expect(eq.operatorId).toBeNull();
    expect(op.state).toBe('onDuty');
    tickStaff(world);
    expect(op.equipmentId).toBeNull(); // ręcznie zdjęty – automat go nie sadza
    expect(assignOperator(world, person(world, 'night', 'RT').id, 'RT-02').ok).toBe(false); // poza zmianą
  });

  it('przeniesienie w trakcie zmiany: po niej i co najmniej 11 h odpoczynku; godzina znana od razu', () => {
    const world = shiftWorld();
    const w = person(world, 'morning', 'KP');
    expect(moveWorkerShift(world, w.id, 'night')).toEqual({ ok: true });
    // Dziś kończy o 14, o 22 miałby tylko 8 h przerwy – przychodzi następnej nocy.
    expect(w.nextShiftAt).toBe(24 * 3600 + 22 * 3600);
    world.time = 14 * 3600;
    tickStaff(world);
    expect(w.state).toBe('off');
    expect(w.shift).toBe('night');
    expect(w.arrivesAt).toBe(24 * 3600 + 22 * 3600);
    world.time = 22 * 3600;
    tickStaff(world);
    expect(w.state).toBe('off');
    world.time = w.arrivesAt!;
    tickStaff(world);
    expect(w.state).toBe('onDuty');
  });

  it('przeniesienie kogoś poza pracą: od razu, gdy odpoczynek pozwala', () => {
    const world = shiftWorld();
    const w = person(world, 'afternoon', 'KP'); // jeszcze dziś nie pracował
    expect(moveWorkerShift(world, w.id, 'afternoon').ok).toBe(false);
    expect(moveWorkerShift(world, w.id, 'night')).toEqual({ ok: true });
    expect(w.shift).toBe('night');
    expect(w.arrivesAt).toBe(22 * 3600); // dziś o 22
    world.time = 22 * 3600;
    tickStaff(world);
    expect(w.state).toBe('onDuty');
  });

  it('agencja: na jedną zmianę – najbliższą co najmniej 2 h po zamówieniu, tylko PT i KP', () => {
    const world = shiftWorld();
    world.time = 12 * 3600 + 30 * 60; // 12:30: do 14:00 tylko 1,5 h – agencja przyśle ludzi jutro na 14:00
    expect(agencyArrival(world.time, 'afternoon')).toBe(24 * 3600 + 14 * 3600);
    expect(orderAgency(world, 'RT', 'afternoon', 1).ok).toBe(false);
    expect(orderAgency(world, 'KP', 'afternoon', 2)).toEqual({ ok: true });
    const agency = Object.values(world.workers).filter((w) => w.employment === 'agency');
    expect(agency).toHaveLength(2);
    expect(new Set(agency.map((w) => w.name)).size).toBe(2);
    for (const w of agency) {
      expect(w.arrivesAt).toBe(24 * 3600 + 14 * 3600);
      expect(w.permits[0]).toBe('KP');
      expect(w.productivity).toBeCloseTo(0.7);
    }
    world.time = 24 * 3600 + 14 * 3600;
    tickStaff(world);
    expect(agency.every((w) => w.state === 'onDuty')).toBe(true);
    world.time = 24 * 3600 + 22 * 3600;
    tickStaff(world);
    for (const w of agency) expect(world.workers[w.id]).toBeUndefined(); // po zmianie odchodzą
  });

  it('anulowanie agencji przed przyjściem – od razu', () => {
    const world = shiftWorld();
    orderAgency(world, 'PT', 'night', 1);
    const [w] = Object.values(world.workers).filter((x) => x.employment === 'agency');
    expect(dismissWorker(world, w.id)).toEqual({ ok: true });
    expect(world.workers[w.id]).toBeUndefined();
  });

  it('rynek pracy: kandydaci co dzień, zatrudniony przychodzi od jutra na wybraną zmianę', () => {
    const world = shiftWorld();
    const today = world.candidates!;
    expect(today).toHaveLength(CANDIDATES_PER_DAY);
    const c = today[0];
    expect(hireCandidate(world, c.id, 'morning')).toEqual({ ok: true });
    expect(world.candidates!.some((x) => x.id === c.id)).toBe(false);
    const w = Object.values(world.workers).find((x) => x.name === c.name && x.employment === 'own' && x.arrivesAt)!;
    expect(w.permits).toEqual(c.permits);
    expect(w.arrivesAt).toBe(hireArrival(world.time, 'morning'));
    expect(w.arrivesAt).toBe(24 * 3600 + 6 * 3600);
    expect(hireCandidate(world, c.id, 'morning').ok).toBe(false);
    world.time = 24 * 3600 + 6 * 3600;
    tickStaff(world);
    expect(w.state).toBe('onDuty');
    expect(world.candidates!.map((x) => x.id)).not.toEqual(today.map((x) => x.id)); // nowy dzień – nowi kandydaci
  });

  it('zwolnienie: w pracy – po bieżącej zmianie, poza pracą – od razu', () => {
    const world = shiftWorld();
    const working = person(world, 'morning', 'KP');
    const home = person(world, 'night', 'KP');
    expect(dismissWorker(world, home.id)).toEqual({ ok: true });
    expect(world.workers[home.id]).toBeUndefined();
    expect(dismissWorker(world, working.id)).toEqual({ ok: true });
    world.time += 3600;
    tickStaff(world);
    expect(world.workers[working.id]?.state).toBe('onDuty');
    world.time = 14 * 3600;
    tickStaff(world);
    expect(world.workers[working.id]).toBeUndefined();
  });
});
