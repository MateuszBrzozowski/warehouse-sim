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
  (layout.homes.reachTruck ?? []).forEach((p, i) => {
    const truck = createReachTruck(`RT-${String(i + 1).padStart(2, '0')}`, p.x, p.y);
    truck.heading = p.heading ?? truck.heading;
    world.equipment[truck.id] = truck;
  });
  (layout.homes.palletTruck ?? []).forEach((p, i) => {
    const truck = createPalletTruck(`PT-${String(i + 1).padStart(2, '0')}`, p.x, p.y);
    truck.heading = p.heading ?? truck.heading;
    // Połowa paleciaków rozładowuje dostawy, połowa ładuje trasy (stoją przy swoich dokach).
    truck.roles = p.x < layout.width / 2 ? ['unload'] : ['load'];
    world.equipment[truck.id] = truck;
  });
  (layout.homes.orderPicker ?? []).forEach((p, i) => {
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
