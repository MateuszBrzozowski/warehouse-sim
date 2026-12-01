// Uzupełnianie (replenishment): WMS pilnuje lokacji kompletacyjnych. Gdy na półce zostanie
// mało kartonów – licząc też te, które zaplanowane kompletacje i tak zaraz zabiorą – zleca
// reach truckowi zwiezienie palety tego towaru z rezerwy. Dzięki temu puszczenie fali samo
// wywołuje uzupełnienie z wyprzedzeniem (a gdy fala potrzebuje więcej, niż mieści półka,
// kolejne palety jadą, gdy tylko zrobi się na nie miejsce). Braki, które kompletatorzy zastali
// na półce („do dobrania”), też są zapotrzebowaniem – takie uzupełnienie jest pilne (wyższy
// priorytet), bo trasa czeka na dobranie. Paleta jedzie od najkrótszej daty (FEFO), przy
// równych datach – najbliższa półce. Resztki ze starej palety przechodzą na nową (vehicles.ts).

import type { ChangeTracker, System } from '../engine';
import type { Id, Location, Pallet, WorldState } from '../model/types';
import { noticeUnservedUrgent } from './replenishManual';
import { createMoveTask, isActive } from './tasks';
import type { CommandResult } from './yard';
import { cartonsPerPallet } from '../worldgen/skus';
import { invalidatePickIndex } from '../wms/putaway';

/** Co ile sekund WMS przegląda lokacje kompletacyjne. */
const CHECK_EVERY_SECONDS = 10;
/** Priorytet uzupełnienia: przed rozładunkiem (2) i rozlokowaniem (1) – pusta półka zatrzymuje wysyłkę. */
export const REPLENISH_PRIORITY = 3;
/** Pilne uzupełnienie: kompletator zastał pustą półkę i zamówienie czeka na dobranie. */
export const URGENT_REPLENISH_PRIORITY = 4;

export function createReplenishmentSystem(): System {
  // Lokacje, o których już powiedzieliśmy graczowi, że w rezerwie nie ma ich towaru.
  const warnedNoStock = new Set<Id>();
  const toldUrgent = new Set<Id>();

  return (world, ctx) => {
    if (world.time % CHECK_EVERY_SECONDS !== 0) return;
    noticeUnservedUrgent(world, ctx.changes, toldUrgent);
    const needing = slotsToRefill(world);
    if (needing.length === 0) return;
    const reserveBySku = reservePalletsBySku(world, new Set(needing.map((n) => n.loc.pickSku!.skuId)));
    // Palety, które już mają zadanie (raz na przegląd, nie dla każdej półki osobno).
    const busy = new Set<Id>();
    for (const t of Object.values(world.tasks)) if (t.palletId && isActive(t)) busy.add(t.palletId);
    for (const { loc, cartons, urgent } of needing) {
      const pallet = chooseReplenishPallet(world, loc, cartons, reserveBySku.get(loc.pickSku!.skuId) ?? [], busy);
      if (pallet === 'noStock') {
        if (!warnedNoStock.has(loc.id)) {
          warnedNoStock.add(loc.id);
          const sku = world.skus[loc.pickSku!.skuId];
          ctx.changes.notice(`Brak towaru „${sku?.name ?? loc.pickSku!.skuId}” w rezerwie – lokacja ${loc.id} nie zostanie uzupełniona.`);
        }
        continue;
      }
      warnedNoStock.delete(loc.id);
      if (!pallet) continue; // paleta nie zmieści się do max – czekamy, aż kompletatorzy zbiorą więcej
      const made = createMoveTask(world, pallet.id, loc.id, ctx.changes, { type: 'replenish', priority: urgent ? URGENT_REPLENISH_PRIORITY : REPLENISH_PRIORITY });
      if (made.ok) busy.add(pallet.id);
    }
  };
}

/** Kartony na półce. */
function cartonsOn(world: WorldState, loc: Location): number {
  let n = 0;
  for (const id of loc.palletIds) for (const l of world.pallets[id]?.lines ?? []) n += l.cartons;
  return n;
}

/**
 * Miejsca kompletacyjne do uzupełnienia. Towar ma 1–3 sąsiednie miejsca w gnieździe (każde na
 * jedną paletę) i liczymy je razem: stan wszystkich miejsc minus kartony, które zabiorą
 * zaplanowane (i jeszcze nie zrobione) przystanki kompletacji oraz czekające dobrania. Gdy spadnie
 * do progu – (miejsca − 1) pełnych palet + min – paleta jedzie na najmniej zapełnione wolne
 * miejsce (bez uzupełnienia w drodze). Pilne – gdy czeka na towar dobranie.
 */
function slotsToRefill(world: WorldState): { loc: Location; cartons: number; urgent: boolean }[] {
  const claimed = new Map<Id, number>();
  for (const t of Object.values(world.tasks)) {
    if (t.type !== 'pick' || !isActive(t)) continue;
    for (const s of [...(t.picks ?? []), ...(t.legs ?? []).flatMap((l) => l.picks)]) if (!s.done) claimed.set(s.locationId, (claimed.get(s.locationId) ?? 0) + s.cartons);
  }
  const shortBySku = new Map<Id, number>();
  for (const o of Object.values(world.orders)) {
    if (o.status !== 'picking') continue;
    for (const l of o.lines) if (l.short > 0) shortBySku.set(l.skuId, (shortBySku.get(l.skuId) ?? 0) + l.short);
  }
  const groups = new Map<Id, Location[]>();
  for (const loc of pickLocations(world)) {
    if (!loc.pickSku) continue;
    if (!groups.has(loc.pickSku.skuId)) groups.set(loc.pickSku.skuId, []);
    groups.get(loc.pickSku.skuId)!.push(loc);
  }
  const out: { loc: Location; cartons: number; urgent: boolean }[] = [];
  for (const [skuId, faces] of groups) {
    const usable = faces.filter((f) => !f.blocked);
    if (usable.length === 0) continue;
    const sku = world.skus[skuId];
    const full = sku ? cartonsPerPallet(sku) : 0;
    let total = 0;
    let taken = 0;
    for (const f of faces) {
      total += cartonsOn(world, f);
      taken += claimed.get(f.id) ?? 0;
    }
    const short = shortBySku.get(skuId) ?? 0;
    const threshold = (usable.length - 1) * full + faces[0].pickSku!.min;
    if (total - taken - short > threshold) continue;
    // Gdzie postawić paletę: wolne od uzupełnienia miejsce, najmniej zapełnione.
    const target = usable
      .filter((f) => !f.reservedByTaskId)
      .map((f) => ({ f, c: cartonsOn(world, f) }))
      .sort((a, b) => a.c - b.c || (a.f.id < b.f.id ? -1 : 1))[0];
    if (target) out.push({ loc: target.f, cartons: target.c, urgent: short > 0 });
  }
  return out;
}

// Lokacje kompletacyjne (poziom 0) są stałe; przypisanie towaru (pickSku) gracz może zmienić.
const pickCache = new WeakMap<Record<Id, Location>, Location[]>();
function pickLocations(world: WorldState): Location[] {
  let list = pickCache.get(world.locations);
  if (!list) {
    list = Object.values(world.locations)
      .filter((l) => l.type === 'pick')
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    pickCache.set(world.locations, list);
  }
  return list;
}

/** Palety w rezerwie (na stanie, bez zadania) dla podanych SKU. */
function reservePalletsBySku(world: WorldState, skus: Set<Id>): Map<Id, Pallet[]> {
  const map = new Map<Id, Pallet[]>();
  for (const p of Object.values(world.pallets)) {
    if (!p.skuId || !skus.has(p.skuId) || p.status !== 'stored' || !p.locationId) continue;
    if (world.locations[p.locationId]?.type !== 'reserve') continue;
    if (!map.has(p.skuId)) map.set(p.skuId, []);
    map.get(p.skuId)!.push(p);
  }
  return map;
}

/**
 * Paleta z rezerwy dla półki: najkrótsza data (FEFO), potem najbliżej półki.
 * null – paleta jest, ale nie zmieści się do max; 'noStock' – w rezerwie nie ma tego towaru.
 */
function chooseReplenishPallet(world: WorldState, loc: Location, cartons: number, candidates: Pallet[], busy: Set<Id>): Pallet | null | 'noStock' {
  const free = candidates.filter((p) => !busy.has(p.id));
  if (free.length === 0) return 'noStock';
  const bestBefore = (p: Pallet) => p.lines.reduce((m, l) => (l.bestBefore < m ? l.bestBefore : m), '9999-12-31');
  const distance = (p: Pallet) => {
    const at = world.locations[p.locationId!];
    return Math.abs(at.x - loc.x) + Math.abs(at.y - loc.y) + at.level * 0.01;
  };
  free.sort((a, b) => (bestBefore(a) < bestBefore(b) ? -1 : bestBefore(a) > bestBefore(b) ? 1 : distance(a) - distance(b)));
  const pallet = free[0];
  const size = pallet.lines.reduce((s, l) => s + l.cartons, 0);
  return cartons + size <= loc.pickSku!.max ? pallet : null;
}

/** Gracz ustawia progi lokacji kompletacyjnej: min – kiedy uzupełniać, max – ile kartonów mieści półka. */
export function setPickThresholds(world: WorldState, locationId: Id, min: number, max: number): CommandResult {
  const loc = world.locations[locationId];
  if (!loc?.pickSku) return { ok: false, reason: 'To nie jest lokacja kompletacyjna.' };
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1) return { ok: false, reason: 'Próg min musi być liczbą całkowitą, co najmniej 1.' };
  if (max <= min) return { ok: false, reason: 'Max musi być większy niż min.' };
  loc.pickSku = { ...loc.pickSku, min, max };
  return { ok: true };
}


/** Najwięcej miejsc kompletacyjnych jednego towaru: całe gniazdo na poziomie 0 (3 pozycje). */
export const MAX_PICK_FACES = 3;

/**
 * Gracz zmienia, ile sąsiednich miejsc w gnieździe (poziom 0) ma towar tego miejsca: 1–3. Dodać
 * można tylko wolne miejsce w tym samym gnieździe (bez towaru i palety); oddać – tylko puste.
 * Każde miejsce mieści jedną paletę i ma te same progi min/max.
 */
export function setPickFaces(world: WorldState, locationId: Id, faces: number, changes: ChangeTracker): CommandResult {
  const loc = world.locations[locationId];
  if (!loc?.pickSku) return { ok: false, reason: 'To nie jest lokacja kompletacyjna.' };
  if (!Number.isInteger(faces) || faces < 1 || faces > MAX_PICK_FACES) return { ok: false, reason: `Towar może mieć od 1 do ${MAX_PICK_FACES} miejsc.` };
  const skuId = loc.pickSku.skuId;
  const bay = Object.values(world.locations)
    .filter((l) => l.type === 'pick' && l.zone === loc.zone && l.aisle === loc.aisle && l.column === loc.column)
    .sort((a, b) => a.position - b.position);
  const mine = bay.filter((l) => l.pickSku?.skuId === skuId);
  if (faces > mine.length) {
    const free = bay.filter((l) => !l.pickSku && l.palletIds.length === 0 && !l.reservedByTaskId && !l.blocked);
    if (free.length < faces - mine.length) return { ok: false, reason: 'W tym gnieździe nie ma wolnego miejsca na poziomie 0 – sąsiednie zajmuje inny towar.' };
    for (const l of free.slice(0, faces - mine.length)) {
      l.pickSku = { ...loc.pickSku };
      changes.location(l.id);
    }
  } else if (faces < mine.length) {
    // Oddajemy od końca, tylko puste miejsca (nie to, na które patrzy gracz, jeśli da się inaczej).
    const removable = mine.filter((l) => l.palletIds.length === 0 && !l.reservedByTaskId).sort((a, b) => Number(a.id === loc.id) - Number(b.id === loc.id) || b.position - a.position);
    if (removable.length < mine.length - faces) return { ok: false, reason: 'Oddać można tylko puste miejsce – na pozostałych stoją palety albo jedzie uzupełnienie.' };
    for (const l of removable.slice(0, mine.length - faces)) {
      delete l.pickSku;
      changes.location(l.id);
    }
  }
  invalidatePickIndex(world);
  changes.location(loc.id);
  return { ok: true };
}
