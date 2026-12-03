// Stan początkowy magazynu: przydział lokacji kompletacyjnych (slotting)
// i rozłożenie zapasu na paletach w rezerwie.
//
// Zasady, jak w typowym centrum dystrybucyjnym:
// - każde SKU ma lokację kompletacyjną na poziomie 0 (jedno miejsce = jedna paleta);
//   najszybsze (kilka palet dziennie) dostają 2–3 sąsiednie miejsca w tym samym gnieździe
//   (szerszy front kompletacji) – kompletator bierze z nich, stojąc w jednym miejscu,
//   a reach truck dokłada paletę na wolne miejsce, zanim poprzednia się skończy;
// - chemia i aerozole tylko w strefie C;
// - klasa A w strefie A (przy wysyłkach), reszta w strefie B;
//   w obrębie strefy najszybsze SKU najbliżej wysyłek;
// - rezerwa danego SKU możliwie blisko jego lokacji kompletacyjnej
//   (ta sama aleja, potem sąsiednie), żeby uzupełnianie było krótkie;
// - paleta trafia tylko tam, gdzie mieści się wysokością i wagą.

import type { Id, Location, Pallet, Sku } from '../model/types';
import type { Rng } from '../rng';
import { addDays, GAME_START_DATE } from '../time';
import { cartonsPerPallet, palletHeightFor, palletWeightFor } from './skus';
import { dailyDemandScale } from './orders';
import { makeSscc } from './sscc';
import { FAST_ZONE, HAZARD_ZONE, searchOrder, STANDARD_ZONE } from '../wms/zones';
import { PICK_SUBZONES } from '../wms/pickZones';

export interface StockConfig {
  /** Docelowe zapełnienie miejsc w rezerwie (0–1), osobno dla chemii i reszty. */
  reserveOccupancy: number;
  /** Żadna aleja nie jest zapełniona bardziej – zostaje miejsce na przyjęcia. */
  maxAisleOccupancy: number;
  /** Ile dni sprzedaży trzymamy w zapasie, zależnie od klasy ABC. */
  daysOfCover: Record<Sku['abcClass'], number>;
  /** Próg uzupełniania lokacji kompletacyjnej jako ułamek pełnej palety. */
  pickMinFraction: number;
}

export const DEFAULT_STOCK_CONFIG: StockConfig = {
  reserveOccupancy: 0.8,
  maxAisleOccupancy: 0.92,
  daysOfCover: { A: 6, B: 12, C: 25 },
  pickMinFraction: 0.3,
};

// Strefy i kolejność przeszukiwania alei są wspólne z rozlokowaniem (wms/zones.ts).
export { FAST_ZONE, HAZARD_ZONE, STANDARD_ZONE } from '../wms/zones';

interface Batch {
  code: string;
  bestBefore: string;
}

export interface StockResult {
  pallets: Record<Id, Pallet>;
  /** SKU, którym nie starczyło lokacji kompletacyjnej (powinno być puste). */
  unslotted: Id[];
  /** Palety, które się nie zmieściły w rezerwie. */
  unplacedPallets: number;
}

export function generateInitialStock(
  rng: Rng,
  skus: Record<Id, Sku>,
  locations: Record<Id, Location>,
  config: StockConfig = DEFAULT_STOCK_CONFIG,
): StockResult {
  const pallets: Record<Id, Pallet> = {};
  let serial = 1;
  const bySpeed = Object.values(skus).sort((a, b) => b.avgDailyCartons - a.avgDailyCartons || (a.id < b.id ? -1 : 1));
  const batches = new Map<Id, Batch[]>();
  for (const sku of bySpeed) batches.set(sku.id, makeBatches(rng, sku));

  const placePallet = (sku: Sku, loc: Location, cartons: number, batch: Batch) => {
    const id = makeSscc(serial++);
    pallets[id] = {
      id,
      skuId: sku.id,
      lines: [{ skuId: sku.id, cartons, batch: batch.code, bestBefore: batch.bestBefore }],
      heightCm: palletHeightFor(sku, cartons),
      weightKg: palletWeightFor(sku, cartons),
      status: 'stored',
      locationId: loc.id,
      carriedBy: null,
    };
    loc.palletIds.push(id);
  };

  // --- 1. Slotting: lokacje kompletacyjne ---
  // Najbliżej wysyłek (prawa strona hali) najpierw. W strefie szybkiej przy tej samej odległości
  // aleje idą na zmianę po podstrefach (A1, A2, A3, A4, druga aleja A1…), a najpierw jedna strona
  // alei, potem druga – najszybszy towar rozkłada się po wszystkich alejach i podstrefach, zamiast
  // stłoczyć się w pierwszych (decyzja gracza 3.12.2026: A-01 miała kilka razy więcej pracy niż reszta).
  const aisleRank = (zone: string, aisle: number): number => {
    const subs = PICK_SUBZONES.filter((s) => s.zone === zone);
    const k = subs.findIndex((s) => aisle >= s.from && aisle <= s.to);
    return zone === FAST_ZONE && k >= 0 ? (aisle - subs[k].from) * subs.length + k : aisle;
  };
  const sideRank = (l: Location, zone: string) => (zone === FAST_ZONE ? l.column % 2 : 0);
  const pickSlots = (zone: string) =>
    Object.values(locations)
      .filter((l) => l.type === 'pick' && l.zone === zone)
      .sort((a, b) => b.x - a.x || sideRank(b, zone) - sideRank(a, zone) || aisleRank(zone, a.aisle) - aisleRank(zone, b.aisle) || a.y - b.y);
  const free: Record<string, Location[]> = {
    [FAST_ZONE]: pickSlots(FAST_ZONE),
    [STANDARD_ZONE]: pickSlots(STANDARD_ZONE),
    [HAZARD_ZONE]: pickSlots(HAZARD_ZONE),
  };

  const pickOf = new Map<Id, Location>();
  const unslotted: Id[] = [];
  const sameBay = (a: Location, b: Location) => a.zone === b.zone && a.aisle === b.aisle && a.column === b.column;
  /** Pierwsze w kolejności wolne miejsce, w którego gnieździe jest jeszcze `n` wolnych miejsc (sąsiednie pozycje). */
  const takeFaces = (zone: string, n: number): Location[] | null => {
    const list = free[zone];
    for (const first of list) {
      const group = list.filter((l) => sameBay(l, first)).sort((a, b) => a.position - b.position);
      if (group.length < n) continue;
      const taken = group.slice(0, n);
      free[zone] = list.filter((l) => !taken.includes(l));
      return taken;
    }
    return null;
  };
  for (const sku of bySpeed) {
    const zones = sku.hazardous ? [HAZARD_ZONE] : sku.abcClass === 'A' ? [FAST_ZONE, STANDARD_ZONE] : [STANDARD_ZONE, FAST_ZONE];
    const faces = pickFacesFor(sku);
    // Szybki towar bez wolnego całego gniazda – dostaje tyle miejsc, ile się da (w ostateczności jedno).
    let slots: Location[] | null = null;
    for (let n = faces; n >= 1 && !slots; n--) slots = zones.map((z) => takeFaces(z, n)).find((s) => s !== null) ?? null;
    if (!slots) {
      unslotted.push(sku.id);
      continue;
    }
    // Próg min: uzupełniamy, gdy zostanie ok. 30% palety. Max: pełna paleta + resztki ze starej –
    // tyle mieści półka po uzupełnieniu, więc uzupełnienie przy min zawsze się zmieści.
    const full = cartonsPerPallet(sku);
    const min = Math.max(1, Math.ceil(full * config.pickMinFraction));
    slots.forEach((slot, k) => {
      slot.pickSku = { skuId: sku.id, min, max: full + min };
      // Na pierwszym miejscu napoczęta paleta z najstarszą partią (FEFO), na sąsiednich pełne.
      placePallet(sku, slot, k === 0 ? rng.int(min, full) : full, batches.get(sku.id)![0]);
    });
    pickOf.set(sku.id, slots[0]);
  }

  // --- 2. Rezerwa ---
  const reserve = Object.values(locations).filter((l) => l.type === 'reserve' && !l.blocked);
  const freeByAisle = new Map<string, Location[]>();
  for (const l of reserve) {
    const key = `${l.zone}-${l.aisle}`;
    if (!freeByAisle.has(key)) freeByAisle.set(key, []);
    freeByAisle.get(key)!.push(l);
  }
  const aislesOf = (zone: string) =>
    [...new Set(reserve.filter((l) => l.zone === zone).map((l) => l.aisle))].sort((a, b) => a - b);
  const zoneAisles = new Map([FAST_ZONE, STANDARD_ZONE, HAZARD_ZONE].map((z) => [z, aislesOf(z)]));

  // Ile palet zmieści jeszcze aleja, zanim przekroczy limit zapełnienia.
  const aisleRoom = new Map<string, number>();
  for (const [key, list] of freeByAisle) aisleRoom.set(key, Math.floor(list.length * config.maxAisleOccupancy));

  // Zapas proporcjonalny do rotacji, przeskalowany do docelowego zapełnienia.
  // Chemia ma własną strefę, więc skalujemy ją osobno.
  const desired = bySpeed.map((sku) => {
    const palletsPerDay = sku.avgDailyCartons / cartonsPerPallet(sku);
    return palletsPerDay * config.daysOfCover[sku.abcClass];
  });
  const scaleFor = (hazardous: boolean) => {
    const capacity = reserve.filter((l) => (l.zone === HAZARD_ZONE) === hazardous).length;
    const sum = bySpeed.reduce((s, sku, i) => (sku.hazardous === hazardous ? s + desired[i] : s), 0);
    return sum > 0 ? (capacity * config.reserveOccupancy) / sum : 0;
  };
  const scale = { hazardous: scaleFor(true), standard: scaleFor(false) };

  let unplacedPallets = 0;
  bySpeed.forEach((sku, i) => {
    const pick = pickOf.get(sku.id);
    if (!pick) return;
    let needed = Math.max(1, Math.round(desired[i] * (sku.hazardous ? scale.hazardous : scale.standard)));
    const height = sku.palletHeightCm;
    const weight = palletWeightFor(sku, cartonsPerPallet(sku));
    const skuBatches = batches.get(sku.id)!;

    for (const key of searchOrder(sku, pick, zoneAisles)) {
      if (needed === 0) break;
      const list = freeByAisle.get(key);
      const room = aisleRoom.get(key) ?? 0;
      if (!list || list.length === 0 || room === 0) continue;
      const fitting = list
        .filter((l) => l.palletIds.length === 0 && l.maxHeightCm >= height && l.maxWeightKg >= weight)
        .sort((a, b) => Math.abs(a.x - pick.x) - Math.abs(b.x - pick.x) || a.level - b.level || a.y - b.y);
      const take = fitting.slice(0, Math.min(needed, room));
      for (const loc of take) {
        placePallet(sku, loc, cartonsPerPallet(sku), skuBatches[rng.int(0, skuBatches.length - 1)]);
      }
      needed -= take.length;
      aisleRoom.set(key, room - take.length);
      freeByAisle.set(
        key,
        list.filter((l) => l.palletIds.length === 0),
      );
    }
    unplacedPallets += needed;
  });

  return { pallets, unslotted, unplacedPallets };
}

/** 1–3 partie produkcyjne, od najkrótszej daty ważności. */
function makeBatches(rng: Rng, sku: Sku): Batch[] {
  const count = rng.int(1, 3);
  const batches: Batch[] = [];
  for (let i = 0; i < count; i++) {
    // Do końca terminu zostało 40–95% okresu przydatności.
    const remainingDays = Math.round(sku.shelfLifeDays * (0.4 + rng.next() * 0.55));
    const bestBefore = addDays(GAME_START_DATE, remainingDays);
    const produced = addDays(bestBefore, -sku.shelfLifeDays);
    batches.push({ code: `L${produced.slice(2).replaceAll('-', '')}${rng.int(1, 9)}`, bestBefore });
  }
  return batches.sort((a, b) => (a.bestBefore < b.bestBefore ? -1 : a.bestBefore > b.bestBefore ? 1 : 0));
}

/** Palety dziennie, od których towar dostaje 2 i 3 miejsca kompletacyjne (popyt po przeskalowaniu do przyjęć). */
export const PICK_FACES_THRESHOLDS = { two: 2, three: 5 };

/** Ile sąsiednich miejsc kompletacyjnych dostaje towar: 1, a najszybsze 2 albo 3 (całe gniazdo). */
export function pickFacesFor(sku: Sku): number {
  if (sku.hazardous) return 1;
  const perDay = (sku.avgDailyCartons * dailyDemandScale()) / cartonsPerPallet(sku);
  return perDay >= PICK_FACES_THRESHOLDS.three ? 3 : perDay >= PICK_FACES_THRESHOLDS.two ? 2 : 1;
}
