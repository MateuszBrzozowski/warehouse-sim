// Stan magazynu na start gry (poniedziałek 6:00, początek zmiany I) – to, co zostawiła nocna zmiana:
// - półki kompletacyjne uzupełnione do pełna (noc zrobiła uzupełnienia),
// - fala dzienna (spływ w niedzielę o 22:00, wyjazdy 10–13) skompletowana: owinięte palety sklepów
//   stoją na polach odkładczych przy dokach WZ i czekają na TIR-y i załadunek.
// Zapas startowy to już stan „po nocy”, więc palety fali dziennej nie zdejmują towaru z półek
// (inaczej na starcie ruszyłaby lawina uzupełnień). Fala poranna (3–6) już wyjechała.

import { PALLET_BASE_HEIGHT_CM, PALLET_BASE_WEIGHT_KG, type Pallet, type PalletLine, type WorldState } from '../model/types';
import { Rng } from '../rng';
import { freeOutboundFields } from '../systems/yard';
import { readClock } from '../time';
import { cartonLoad, fieldSpots, planPickPallets } from '../wms/picking';
import { pickFacesOf } from '../wms/putaway';
import { generateWaveOrders } from './orders';
import { cartonsPerPallet, palletHeightFor, palletWeightFor } from './skus';
import { makeSscc } from './sscc';

export function prepareGameStart(world: WorldState): void {
  fillPickFaces(world);
  stageDayWave(world);
}

/** Każde miejsce kompletacyjne z paletą dostaje pełną paletę (napoczęta – dopełniona). */
function fillPickFaces(world: WorldState): void {
  for (const loc of Object.values(world.locations)) {
    if (loc.type !== 'pick' || !loc.pickSku) continue;
    const sku = world.skus[loc.pickSku.skuId];
    const p = loc.palletIds.length ? world.pallets[loc.palletIds[0]] : undefined;
    if (!sku || !p || p.lines.length === 0) continue;
    const full = cartonsPerPallet(sku);
    const total = p.lines.reduce((s, l) => s + l.cartons, 0);
    if (total >= full) continue;
    p.lines[p.lines.length - 1].cartons += full - total;
    p.heightCm = palletHeightFor(sku, full);
    p.weightKg = palletWeightFor(sku, full);
  }
}

/** Fala dzienna dnia startu: puszczona, skompletowana, palety na polach doków WZ. */
function stageDayWave(world: WorldState): void {
  const day = readClock(world.time).day;
  const rng = new Rng(world.rngState);
  const { wave, routes, orders } = generateWaveOrders(rng, world, 'day', day);
  world.rngState = rng.getState();
  (world.plannedWaves ??= []).push(`${day}:day`);
  wave.status = 'released';
  world.waves[wave.id] = wave;
  for (const o of orders) world.orders[o.id] = o;
  for (const r of routes) {
    world.routes[r.id] = r;
    r.status = 'released';
    const field = freeOutboundFields(world)[0];
    if (!field) continue; // pól przed bramami jest 24 (i 24 w buforze), fala ma 6–24 tras
    r.fieldId = field;
    const spots = fieldSpots(world, field).filter((l) => l.palletIds.length === 0 && !l.blocked);
    for (const orderId of r.orderIds) {
      const order = world.orders[orderId];
      for (const l of order.lines) {
        l.allocated = l.cartons;
        l.picked = l.cartons;
      }
      order.status = 'picked';
      for (const stops of planPickPallets(world, order.lines)) {
        const spot = spots.shift();
        if (!spot) break;
        const lines: PalletLine[] = stops.map((s) => {
          const batch = pickFacesOf(world, s.skuId).flatMap((f) => f.palletIds.flatMap((id) => world.pallets[id]?.lines ?? []))[0];
          return { skuId: s.skuId, cartons: s.cartons, batch: batch?.batch ?? 'L000000', bestBefore: batch?.bestBefore ?? '2099-12-31' };
        });
        const load = cartonLoad(world, lines);
        const pallet: Pallet = {
          id: makeSscc(world.nextSsccNo++),
          skuId: null,
          lines,
          heightCm: Math.round(PALLET_BASE_HEIGHT_CM + load.heightCm),
          weightKg: Math.round(PALLET_BASE_WEIGHT_KG + load.weightKg),
          status: 'outbound',
          locationId: spot.id,
          carriedBy: null,
          orderId: order.id,
        };
        world.pallets[pallet.id] = pallet;
        spot.palletIds.push(pallet.id);
      }
    }
  }
}
