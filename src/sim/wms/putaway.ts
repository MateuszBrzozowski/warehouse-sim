// Rozlokowanie (putaway): WMS wskazuje lokację w rezerwie dla sprawdzonej palety.
// Reguła jak przy zapasie startowym: strefa według towaru (chemia tylko C, klasa A
// w A, reszta w B), a w strefie – rezerwa możliwie blisko lokacji kompletacyjnej SKU
// (ta sama aleja, potem sąsiednie), żeby późniejsze uzupełnianie było krótkie.

import type { Id, Location, Pallet, Sku, WorldState } from '../model/types';
import { moveTargetProblem } from '../systems/tasks';
import { searchOrder } from './zones';

interface PutawayIndex {
  /** Miejsca kompletacyjne towaru (sąsiednie pozycje jednego gniazda), po pozycji. */
  pickBySku: Map<Id, Location[]>;
  /** Rezerwa po alejach, klucz jak w searchOrder: "B-7". */
  reserveByAisle: Map<string, Location[]>;
  zoneAisles: Map<string, number[]>;
}

// Lokacje się nie zmieniają (zmienia się tylko ich zawartość), więc indeks liczymy raz.
const cache = new WeakMap<Record<Id, Location>, PutawayIndex>();

function indexFor(world: Pick<WorldState, 'locations'>): PutawayIndex {
  const cached = cache.get(world.locations);
  if (cached) return cached;
  const pickBySku = new Map<Id, Location[]>();
  const reserveByAisle = new Map<string, Location[]>();
  const aisles = new Map<string, Set<number>>();
  for (const l of Object.values(world.locations)) {
    if (l.pickSku) {
      if (!pickBySku.has(l.pickSku.skuId)) pickBySku.set(l.pickSku.skuId, []);
      pickBySku.get(l.pickSku.skuId)!.push(l);
    }
    if (l.type !== 'reserve') continue;
    const key = `${l.zone}-${l.aisle}`;
    if (!reserveByAisle.has(key)) reserveByAisle.set(key, []);
    reserveByAisle.get(key)!.push(l);
    if (!aisles.has(l.zone)) aisles.set(l.zone, new Set());
    aisles.get(l.zone)!.add(l.aisle);
  }
  const zoneAisles = new Map([...aisles].map(([z, set]) => [z, [...set].sort((a, b) => a - b)]));
  for (const list of pickBySku.values()) list.sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1));
  const index = { pickBySku, reserveByAisle, zoneAisles };
  cache.set(world.locations, index);
  return index;
}

/** Lokacja kompletacyjna SKU (z indeksu – bez przeglądania wszystkich lokacji). */
export function pickLocationOf(world: Pick<WorldState, 'locations'>, skuId: Id): Location | undefined {
  return indexFor(world).pickBySku.get(skuId)?.[0];
}

/** Wszystkie miejsca kompletacyjne towaru (1–3 sąsiednie pozycje jednego gniazda). */
export function pickFacesOf(world: Pick<WorldState, 'locations'>, skuId: Id): Location[] {
  return indexFor(world).pickBySku.get(skuId) ?? [];
}

/** Przypisanie miejsc kompletacyjnych się zmieniło (gracz dodał albo oddał miejsce) – indeks od nowa. */
export function invalidatePickIndex(world: WorldState): void {
  cache.delete(world.locations);
}

/** Aleja zajęta pracą wózków – tu WMS nie kieruje nowej palety (strefa + numer alei). */
export type AisleBusy = (zone: string, aisle: number) => boolean;

/**
 * Najlepsza wolna lokacja w rezerwie dla palety albo null, gdy nigdzie się nie mieści.
 *
 * WMS (jak prawdziwy) wskazuje miejsce w chwili, gdy reach truck bierze paletę – patrzy wtedy,
 * gdzie wózki naprawdę pracują (`busy`). Aleje zajęte pomija i bierze następną najbliższą
 * kompletacji; gdy wszystkie pasujące są zajęte, wybiera jak zwykle (zadanie poczeka na aleję).
 * Bez `busy` – podgląd: aleje, w których pracują już PUTAWAYS_PER_AISLE reach trucki.
 */
export function choosePutawayLocation(world: WorldState, pallet: Pallet, busy?: AisleBusy, taken?: Set<Id>): Location | null {
  const sku = pallet.skuId ? world.skus[pallet.skuId] : undefined;
  if (!sku) return null;
  const index = indexFor(world);
  const pick = index.pickBySku.get(sku.id)?.[0];
  if (!pick) return null;
  const isBusy = busy ?? workingAisles(world);
  const order = searchOrder(sku, pick, index.zoneAisles);
  const open = order.filter((k) => {
    const [zone, n] = k.split('-');
    return !isBusy(zone, Number(n));
  });
  return bestIn(open, index, pallet, sku, pick, taken) ?? bestIn(order, index, pallet, sku, pick, taken);
}

/** Ile reach trucków naraz może pracować w alei, zanim WMS (podgląd) zacznie wskazywać inne. */
export const PUTAWAYS_PER_AISLE = 2;

/** Aleje, w których pracuje już PUTAWAYS_PER_AISLE reach trucków (zadania w trakcie, cel albo źródło). */
function workingAisles(world: WorldState): AisleBusy {
  const count = new Map<string, number>();
  for (const t of Object.values(world.tasks)) {
    if (t.status !== 'inProgress' || t.requires.equipment !== 'reachTruck') continue;
    const keys = new Set<string>();
    for (const id of [t.fromLocationId, t.toLocationId]) {
      const l = id ? world.locations[id] : undefined;
      if (l && (l.type === 'reserve' || l.type === 'pick')) keys.add(`${l.zone}-${l.aisle}`);
    }
    for (const k of keys) count.set(k, (count.get(k) ?? 0) + 1);
  }
  return (zone, aisle) => (count.get(`${zone}-${aisle}`) ?? 0) >= PUTAWAYS_PER_AISLE;
}

/** `taken` – miejsca z podglądu innych palet (bez rezerwacji), żeby podglądy się nie nakładały. */
function bestIn(order: string[], index: PutawayIndex, pallet: Pallet, sku: Sku, pick: Location, taken?: Set<Id>): Location | null {
  for (const key of order) {
    let best: Location | null = null;
    for (const l of index.reserveByAisle.get(key) ?? []) {
      if (taken?.has(l.id) || moveTargetProblem(pallet, sku, l) !== null) continue;
      if (
        !best ||
        Math.abs(l.x - pick.x) < Math.abs(best.x - pick.x) - 1e-9 ||
        (Math.abs(Math.abs(l.x - pick.x) - Math.abs(best.x - pick.x)) < 1e-9 && (l.level < best.level || (l.level === best.level && l.id < best.id)))
      ) {
        best = l;
      }
    }
    if (best) return best;
  }
  return null;
}

export type PutawayRatingLevel = 'good' | 'ok' | 'far';

/**
 * Ocena miejsca dla palety (etap 10b): blisko kompletacji (aleja kompletacji), sąsiednia aleja
 * (do 2 alej dalej w tej samej strefie), daleko. Inna strefa niż kompletacja daje ostrzeżenie.
 */
export function putawayRating(world: Pick<WorldState, 'locations'>, pallet: Pallet, loc: Location): { level: PutawayRatingLevel; text: string } {
  const pick = pallet.skuId ? pickLocationOf(world, pallet.skuId) : undefined;
  if (!pick) return { level: 'ok', text: 'towar bez miejsca kompletacyjnego' };
  if (loc.zone !== pick.zone) return { level: 'far', text: `daleko – inna strefa niż kompletacja (${pick.zone})` };
  const d = Math.abs(loc.aisle - pick.aisle);
  if (d === 0) return { level: 'good', text: 'blisko kompletacji' };
  if (d <= 2) return { level: 'ok', text: 'sąsiednia aleja' };
  return { level: 'far', text: `daleko – ${d} alej od kompletacji` };
}
