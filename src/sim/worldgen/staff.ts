// Załoga: imienni pracownicy z uprawnieniami, stałą zmianą i tempem pracy.
// Generator ma własne losowanie (z seeda świata), więc nie przesuwa losowania reszty gry.

import type { Candidate, Employment, Id, Permit, Shift, WorldState, Worker } from '../model/types';
import { Rng } from '../rng';

/** Obsada startowa według głównego uprawnienia. */
// Pod rytm dnia z kontraktu (worldgen/contract.ts): rano lżej (reszta fali dziennej, początek
// wieczornej, przyjęcia), po południu najciężej (wieczorna i start porannej), w nocy poranna i dzienna.
export const DEFAULT_CREW: Record<Shift, Record<Permit, number>> = {
  // Biuro 3/3/4 (4.12, z graczem): w nocy fala poranna – ok. 16 TIR-ów na godzinę do dokumentów.
  morning: { RT: 5, PT: 3, KP: 8, office: 3 },
  afternoon: { RT: 5, PT: 3, KP: 14, office: 3 },
  night: { RT: 3, PT: 3, KP: 8, office: 4 },
};

/** Tempo nowego pracownika (własnego i z agencji) w pierwszym dniu. */
export const NEW_HIRE_PRODUCTIVITY = 0.7;
/** Po tylu przepracowanych dniach tempo dochodzi do pułapu. */
export const LEARNING_DAYS = 10;

/** Tempo po danej liczbie przepracowanych dni (liniowo od 0,7 do pułapu). */
export function productivityAfter(daysWorked: number, cap: number): number {
  const k = Math.min(1, daysWorked / LEARNING_DAYS);
  return NEW_HIRE_PRODUCTIVITY + (cap - NEW_HIRE_PRODUCTIVITY) * k;
}

const FEMALE = ['Anna', 'Katarzyna', 'Magdalena', 'Agnieszka', 'Joanna', 'Monika', 'Ewa', 'Natalia', 'Karolina', 'Aleksandra', 'Marta', 'Justyna', 'Paulina', 'Dorota', 'Beata'];
const MALE = ['Piotr', 'Krzysztof', 'Tomasz', 'Paweł', 'Michał', 'Marcin', 'Jakub', 'Adam', 'Łukasz', 'Grzegorz', 'Mateusz', 'Kamil', 'Rafał', 'Dariusz', 'Sebastian', 'Bartosz', 'Wojciech', 'Damian'];
// Nazwiska w formie męskiej; dla kobiet -ski/-cki/-dzki → -ska/-cka/-dzka, reszta bez zmian.
const SURNAMES = ['Nowak', 'Kowalski', 'Wiśniewski', 'Wójcik', 'Kowalczyk', 'Kamiński', 'Lewandowski', 'Zieliński', 'Szymański', 'Woźniak', 'Dąbrowski', 'Kozłowski', 'Jankowski', 'Mazur', 'Kwiatkowski', 'Krawczyk', 'Piotrowski', 'Grabowski', 'Nowakowski', 'Pawłowski', 'Michalski', 'Król', 'Wieczorek', 'Jabłoński', 'Wróbel', 'Majewski', 'Olszewski', 'Stępień', 'Malinowski', 'Jaworski', 'Adamczyk', 'Dudek', 'Nowicki', 'Pawlak', 'Górski', 'Witkowski', 'Walczak', 'Sikora', 'Baran', 'Rutkowski'];

function pick<T>(rng: Rng, list: readonly T[]): T {
  return list[rng.int(0, list.length - 1)];
}

export function randomName(rng: Rng): string {
  const female = rng.chance(0.4);
  const surname = pick(rng, SURNAMES);
  const first = pick(rng, female ? FEMALE : MALE);
  return `${first} ${female ? surname.replace(/ki$/, 'ka') : surname}`;
}

/**
 * Uprawnienia według głównej roli (1.12, zasady z użytkownikiem): PT i KP to te same uprawnienia
 * „wózkowe” – ma je każdy magazynier, także z agencji. Operator RT prowadzi też PT i KP.
 * Ludzi różni wprawa na danym wózku (skillDays), nie papiery. Główna rola jest pierwsza.
 */
function permitsFor(main: Permit): Permit[] {
  if (main === 'office') return ['office'];
  if (main === 'RT') return ['RT', 'PT', 'KP'];
  return main === 'PT' ? ['PT', 'KP'] : ['KP', 'PT'];
}

/** Dzień wprawy na stanowisku daje zmiana, na której przepracował na nim co najmniej tyle. */
export const SKILL_DAY_SECONDS = 2 * 3600;

/** Tempo pracownika na danym typie stanowiska: wprawa na nim (od 0,7 do pułapu). */
export function tempoOn(w: Worker, permit: Permit): number {
  return productivityAfter(w.skillDays?.[permit] ?? w.daysWorked, w.productivityCap);
}

/**
 * Wprawa startowa: na głównym stanowisku tyle, ile staż. Doświadczeni bywali już na innych
 * wózkach (rotacja), więc tam mają 0 – LEARNING_DAYS dni; nowi zaczynają od zera.
 */
function initialSkill(rng: Rng, permits: Permit[], daysWorked: number): Partial<Record<Permit, number>> {
  const skill: Partial<Record<Permit, number>> = {};
  permits.forEach((p, i) => {
    skill[p] = i === 0 ? daysWorked : daysWorked >= LEARNING_DAYS ? rng.int(0, LEARNING_DAYS) : 0;
  });
  return skill;
}

function nextId(world: WorldState, prefix: string): Id {
  const no = (world.nextWorkerNo ??= 1);
  world.nextWorkerNo = no + 1;
  return `${prefix}-${String(no).padStart(3, '0')}`;
}

export interface NewWorker {
  main: Permit;
  /** Gotowe uprawnienia i nazwisko (zatrudniony kandydat); bez nich – losowane. */
  permits?: Permit[];
  name?: string;
  shift: Shift;
  employment: Employment;
  /** Przepracowane dni (staż). */
  daysWorked: number;
  cap: number;
}

export function createWorker(world: WorldState, rng: Rng, spec: NewWorker): Worker {
  const id = nextId(world, spec.employment === 'agency' ? 'A' : 'P');
  const name = spec.name ?? randomName(rng);
  const permits = spec.permits ?? permitsFor(spec.main);
  const worker: Worker = {
    id,
    name,
    employment: spec.employment,
    permits,
    shift: spec.shift,
    productivity: productivityAfter(spec.daysWorked, spec.cap),
    productivityCap: spec.cap,
    daysWorked: spec.daysWorked,
    skillDays: initialSkill(rng, permits, spec.daysWorked),
    errorRate: 0.01,
    state: 'off',
    equipmentId: null,
    breaksTaken: 0,
  };
  world.workers[worker.id] = worker;
  return worker;
}

/** Losowanie dla ludzi: osobna sekwencja z seeda świata. */
export function staffRng(world: WorldState): Rng {
  return new Rng((world.seed ^ 0x5eed5a1f) >>> 0);
}

/** Zatrudnia załogę startową i włącza wymóg obsady wózków i biura. */
export function hireInitialStaff(world: WorldState, crew: Record<Shift, Record<Permit, number>> = DEFAULT_CREW): void {
  const rng = staffRng(world);
  for (const shift of ['morning', 'afternoon', 'night'] as Shift[]) {
    for (const main of ['RT', 'PT', 'KP', 'office'] as Permit[]) {
      for (let i = 0; i < crew[shift][main]; i++) {
        // Co dziesiąty jest nowy (kilka dni stażu), reszta pracuje od dawna.
        const daysWorked = rng.chance(0.1) ? rng.int(0, LEARNING_DAYS - 1) : rng.int(LEARNING_DAYS, 2000);
        const cap = 0.85 + rng.int(0, 30) / 100;
        createWorker(world, rng, { main, shift, employment: 'own', daysWorked, cap });
      }
    }
  }
  for (const eq of Object.values(world.equipment)) eq.operatorId = null;
  world.staffRngState = rng.getState();
  world.crewRequired = true;
}

/** Obsada „pełna” (domyślny start gry): na każdej zmianie człowiek na każdy wózek, w biurze jak w DEFAULT_CREW (3/3/4). */
export function fullFleetCrew(world: WorldState): Record<Shift, Record<Permit, number>> {
  const count = (t: string) => Object.values(world.equipment).filter((e) => e.type === t).length;
  const perShift = { RT: count('reachTruck'), PT: count('palletTruck'), KP: count('orderPicker') };
  const office = (s: Shift) => DEFAULT_CREW[s].office;
  return { morning: { ...perShift, office: office('morning') }, afternoon: { ...perShift, office: office('afternoon') }, night: { ...perShift, office: office('night') } };
}

/** Ilu kandydatów jest na rynku pracy każdego dnia. */
export const CANDIDATES_PER_DAY = 6;

/** Kandydaci na dziś: różne uprawnienia, staż (część bez doświadczenia) i pułap tempa. */
export function generateCandidates(rng: Rng, day: number): Candidate[] {
  const out: Candidate[] = [];
  for (let i = 0; i < CANDIDATES_PER_DAY; i++) {
    const r = rng.next();
    const main: Permit = r < 0.4 ? 'KP' : r < 0.65 ? 'PT' : r < 0.85 ? 'RT' : 'office';
    out.push({
      id: `K-${day}-${i + 1}`,
      name: randomName(rng),
      permits: permitsFor(main),
      productivityCap: 0.85 + rng.int(0, 30) / 100,
      daysWorked: rng.chance(0.5) ? 0 : rng.int(LEARNING_DAYS, 500),
    });
  }
  return out;
}
