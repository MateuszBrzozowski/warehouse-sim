// Plan kompletacji: WMS dzieli zamówienie sklepu na palety wysyłkowe i układa ścieżkę
// kompletatora. Przystanki idą wężykiem (strefa po strefie, aleja po alei, w alei na zmianę
// w prawo i w lewo), a paleta zamyka się, gdy brakuje jej wysokości albo nośności – wtedy
// reszta linii przechodzi na następną. Chemia jedzie zawsze na osobnych paletach.

import { PALLET_BASE_HEIGHT_CM, type Id, type Location, type PickStop, type WorldState } from '../model/types';
import { OUTBOUND_BUFFER_ZONE, OUTBOUND_ZONE } from '../worldgen/warehouse';
import { pickLocationOf } from './putaway';

/** Ładunek palety wysyłkowej bez nośnika: do ok. 1,65 m razem z paletą i do 600 kg. */
export const MAX_LOAD_HEIGHT_CM = 150;
export const MAX_LOAD_WEIGHT_KG = 600;

/** Kolejność stref na ścieżce: najpierw daleka strefa B, potem A bliżej wysyłek; chemia osobno. */
const ZONE_RANK: Record<string, number> = { B: 0, A: 1, C: 2 };

/** Wysokość jednego kartonu w stosie: warstwa palety producenta dzielona na kartony warstwy. */
function cartonHeightCm(world: WorldState, skuId: Id): number {
  const sku = world.skus[skuId];
  return (sku.palletHeightCm - PALLET_BASE_HEIGHT_CM) / sku.layersPerPallet / sku.cartonsPerLayer;
}

/** Wysokość i waga ładunku (bez nośnika) z podanych kartonów. */
export function cartonLoad(world: WorldState, lines: { skuId: Id; cartons: number }[]): { heightCm: number; weightKg: number } {
  let heightCm = 0;
  let weightKg = 0;
  for (const l of lines) {
    heightCm += cartonHeightCm(world, l.skuId) * l.cartons;
    weightKg += world.skus[l.skuId].cartonWeightKg * l.cartons;
  }
  return { heightCm, weightKg };
}

/** Porównanie lokacji kompletacyjnych w kolejności ścieżki. */
function pathOrder(a: Location, b: Location): number {
  const za = ZONE_RANK[a.zone] ?? 9;
  const zb = ZONE_RANK[b.zone] ?? 9;
  if (za !== zb) return za - zb;
  if (a.aisle !== b.aisle) return a.aisle - b.aisle;
  // Aleje nieparzyste w prawo (rosnące x), parzyste w lewo – kompletator nie wraca po swoich śladach.
  const dx = a.aisle % 2 === 1 ? a.x - b.x : b.x - a.x;
  return dx || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Palety wysyłkowe dla linii zamówienia: każda paleta to lista przystanków w kolejności ścieżki.
 * Linie SKU bez lokacji kompletacyjnej są pomijane (nie ma skąd ich zebrać).
 */
export function planPickPallets(world: WorldState, lines: { skuId: Id; cartons: number }[]): PickStop[][] {
  const stops = lines
    .filter((l) => l.cartons > 0)
    .map((l) => ({ line: l, loc: pickLocationOf(world, l.skuId) }))
    .filter((s): s is { line: { skuId: Id; cartons: number }; loc: Location } => !!s.loc);
  // Paleta powstaje w jednej strefie kompletacji (A, B, C – wms/pickZones.ts): osobne palety
  // sklepu z każdej strefy. Chemia i tak leży tylko w C.
  const zones = [...new Set(stops.map((s) => s.loc.zone))].sort((a, b) => (ZONE_RANK[a] ?? 9) - (ZONE_RANK[b] ?? 9));
  const groups = zones.map((z) => stops.filter((s) => s.loc.zone === z));

  const pallets: PickStop[][] = [];
  for (const group of groups) {
    group.sort((a, b) => pathOrder(a.loc, b.loc));
    let current: PickStop[] = [];
    let height = 0;
    let weight = 0;
    for (const { line, loc } of group) {
      const h = cartonHeightCm(world, line.skuId);
      const w = world.skus[line.skuId].cartonWeightKg;
      let left = line.cartons;
      while (left > 0) {
        const fits = Math.min(left, Math.floor((MAX_LOAD_HEIGHT_CM - height) / h + 1e-9), Math.floor((MAX_LOAD_WEIGHT_KG - weight) / w + 1e-9));
        if (fits <= 0) {
          // Pełna paleta – zamykamy i zaczynamy następną (pusta paleta zawsze zmieści co najmniej karton).
          if (current.length === 0) break;
          pallets.push(current);
          current = [];
          height = 0;
          weight = 0;
          continue;
        }
        current.push({ locationId: loc.id, skuId: line.skuId, cartons: fits });
        height += fits * h;
        weight += fits * w;
        left -= fits;
      }
    }
    if (current.length) pallets.push(current);
  }
  return pallets;
}

// Miejsca pól odkładczych (przed bramami i w buforze). Lokacje są stałe, więc liczymy raz.
const fieldCache = new WeakMap<Record<Id, Location>, Map<Id, Location[]>>();

/** Id pola odkładczego: "WZ-03" (pole przed bramą WZ-03) albo "WB-07" (bufor wysyłkowy). */
export function fieldIdOf(zone: string, number: number): Id {
  return `${zone}-${String(number).padStart(2, '0')}`;
}

/** Numer pola (WZ-03 → 3, WB-07 → 7) i czy to bufor. */
export function parseFieldId(fieldId: Id): { buffer: boolean; number: number } {
  const [zone, n] = fieldId.split('-');
  return { buffer: zone === OUTBOUND_BUFFER_ZONE, number: Number(n) };
}

/**
 * Miejsca na polu odkładczym trasy w kolejności zapełniania: pole przed bramą od alei
 * przeładunkowej (od wjazdu), bufor WB od wschodu (od strony bram).
 */
export function fieldSpots(world: WorldState, fieldId: Id): Location[] {
  let byField = fieldCache.get(world.locations);
  if (!byField) {
    byField = new Map();
    for (const l of Object.values(world.locations)) {
      if (l.type !== 'staging' || (l.zone !== OUTBOUND_ZONE && l.zone !== OUTBOUND_BUFFER_ZONE)) continue;
      const id = fieldIdOf(l.zone, l.aisle);
      if (!byField.has(id)) byField.set(id, []);
      byField.get(id)!.push(l);
    }
    // Pole przed bramą od strony alei przeładunkowej (x rosnąco), bufor WB od wschodu – bliżej bram,
    // paleciak przy załadunku ma krócej (3.12, prośba gracza).
    for (const [id, list] of byField) {
      const east = parseFieldId(id).buffer ? -1 : 1;
      list.sort((p, q) => east * (p.x - q.x) || (p.id < q.id ? -1 : 1));
    }
    fieldCache.set(world.locations, byField);
  }
  return byField.get(fieldId) ?? [];
}

/** Pierwsze wolne miejsce na polu trasy (bez palety i bez rezerwacji) albo null, gdy pole pełne. */
export function chooseFieldSpot(world: WorldState, fieldId: Id): Location | null {
  return fieldSpots(world, fieldId).find((l) => l.palletIds.length === 0 && !l.reservedByTaskId && !l.blocked) ?? null;
}
