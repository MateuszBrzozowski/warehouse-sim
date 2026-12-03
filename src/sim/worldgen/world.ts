// Składa początkowy świat gry: hala, katalog SKU i zapas.
// Wszystko z jednego seeda – ta sama liczba daje identyczny magazyn.

import { createEmptyWorld } from '../engine';
import type { WorldState } from '../model/types';
import { Rng } from '../rng';
import { createOrderPicker, createPalletTruck, createReachTruck } from '../systems/vehicles';
import { DEFAULT_WAREHOUSE, type WarehouseConfig } from './config';
import { DEFAULT_SKU_CONFIG, generateSkus, type SkuGenConfig } from './skus';
import { DEFAULT_STOCK_CONFIG, generateInitialStock, type StockConfig } from './stock';
import { DEFAULT_INBOUND_WINDOWS, scaledInboundWindows } from './appointments';
import { generateContract } from './contract';
import { generateWarehouse } from './warehouse';

export interface WorldGenConfig {
  warehouse: WarehouseConfig;
  skus: SkuGenConfig;
  stock: StockConfig;
}

export const DEFAULT_WORLDGEN: WorldGenConfig = {
  warehouse: DEFAULT_WAREHOUSE,
  skus: DEFAULT_SKU_CONFIG,
  stock: DEFAULT_STOCK_CONFIG,
};

/**
 * Flota według ruchu (3.12.2026): przy ×1 6 RT, 4 PT, 18 KP; przy ×4 (ok. 2000 palet na dobę)
 * 13 RT, 6 PT, 26 KP – z czasów czynności zmierzonych w grze (RT 243 s na rozlokowanie, KP 20,7 s
 * na karton), ok. 22,5 h pracy wózka na dobę i 15% zapasu. Pomiędzy – liniowo, w górę.
 * Na planie są stanowiska dla największej floty; przy mniejszej część stoi pusta.
 */
export function fleetFor(trafficScale: number): { reachTruck: number; palletTruck: number; orderPicker: number } {
  const f = Math.min(1, Math.max(0, (trafficScale - 1) / 3));
  const lerp = (a: number, b: number) => Math.ceil(a + (b - a) * f - 1e-9);
  return { reachTruck: lerp(6, 13), palletTruck: lerp(4, 6), orderPicker: lerp(18, 26) };
}

export function createInitialWorld(seed: number, config: WorldGenConfig = DEFAULT_WORLDGEN, trafficScale = 1): WorldState {
  const world = createEmptyWorld(seed);
  if (trafficScale !== 1) world.trafficScale = trafficScale;
  const rng = new Rng(world.rngState);

  const { layout, locations } = generateWarehouse(config.warehouse);
  const skus = generateSkus(rng, config.skus);
  const { pallets } = generateInitialStock(rng, skus, locations, config.stock);

  world.layout = layout;
  world.locations = locations;
  world.skus = skus;
  world.pallets = pallets;
  // Zapas startowy ma numery SSCC 1…n, nowe palety (przyjęcia) dostają kolejne.
  world.nextSsccNo = Object.keys(pallets).length + 1;
  // Flota startowa: reach trucki na postoju RT, paleciaki przy dokach (dwa do rozładunku przy PZ,
  // dwa do załadunku przy WZ), wózki kompletacyjne na postoju KP.
  const fleet = fleetFor(trafficScale);
  (layout.homes.reachTruck ?? []).slice(0, fleet.reachTruck).forEach((p, i) => {
    const truck = createReachTruck(`RT-${String(i + 1).padStart(2, '0')}`, p.x, p.y);
    truck.heading = p.heading ?? truck.heading;
    world.equipment[truck.id] = truck;
  });
  // Numeracja: najpierw paleciaki dostaw (PZ, lewa strona), potem załadunku (WZ) – PT-01…03 i PT-04…06.
  const ptHomes = (layout.homes.palletTruck ?? []).slice(0, fleet.palletTruck);
  const isPz = (p: { x: number }) => p.x < layout.width / 2;
  [...ptHomes.filter(isPz), ...ptHomes.filter((p) => !isPz(p))].forEach((p, i) => {
    const truck = createPalletTruck(`PT-${String(i + 1).padStart(2, '0')}`, p.x, p.y);
    truck.heading = p.heading ?? truck.heading;
    // Połowa paleciaków rozładowuje dostawy, połowa ładuje trasy (stoją przy swoich dokach).
    truck.roles = isPz(p) ? ['unload'] : ['load'];
    world.equipment[truck.id] = truck;
  });
  (layout.homes.orderPicker ?? []).slice(0, fleet.orderPicker).forEach((p, i) => {
    const truck = createOrderPicker(`KP-${String(i + 1).padStart(2, '0')}`, p.x, p.y);
    truck.heading = p.heading ?? truck.heading;
    world.equipment[truck.id] = truck;
  });
  // Kontrakt z klientem (stałe trasy) i domyślne okna przyjęć – własne losowanie, bez wpływu na resztę.
  world.contract = generateContract(world, trafficScale);
  world.inboundWindows = trafficScale === 1 ? [...DEFAULT_INBOUND_WINDOWS] : scaledInboundWindows(trafficScale);
  // Silnik kontynuuje tę samą sekwencję losową, od miejsca, w którym skończył generator.
  world.rngState = rng.getState();
  return world;
}
