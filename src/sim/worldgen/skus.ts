// Generator katalogu SKU. Deterministyczny dla danego generatora losowego.

import { PALLET_BASE_HEIGHT_CM, PALLET_BASE_WEIGHT_KG, type Id, type Sku } from '../model/types';
import type { Rng } from '../rng';
import { CATEGORIES } from './catalog';

export interface SkuGenConfig {
  count: number; // docelowa liczba SKU (ok. 3 000)
  maxPalletHeightCm: number; // najwyższa paleta, jaka zmieści się w rezerwie
  minPalletHeightCm: number;
  maxPalletWeightKg: number;
  /** Ile palet dziennie średnio wychodzi z magazynu – skaluje rotację wszystkich SKU. */
  outboundPalletsPerDay: number;
  /** Klasa A = SKU dające łącznie tyle obrotu, B = do drugiego progu, reszta C. */
  abcThresholds: [number, number];
}

export const DEFAULT_SKU_CONFIG: SkuGenConfig = {
  count: 3000,
  maxPalletHeightCm: 170,
  minPalletHeightCm: 110,
  maxPalletWeightKg: 1000,
  outboundPalletsPerDay: 2300, // ok. 70 TIR-ów × 33 palety, magazyn w równowadze
  abcThresholds: [0.8, 0.95],
};

export function shuffle<T>(rng: Rng, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/** Kartonów na pełnej palecie. */
export function cartonsPerPallet(sku: Sku): number {
  return sku.cartonsPerLayer * sku.layersPerPallet;
}

/** Wysokość palety z daną liczbą kartonów (niepełna warstwa liczy się jak pełna). */
export function palletHeightFor(sku: Sku, cartons: number): number {
  const layerHeight = (sku.palletHeightCm - PALLET_BASE_HEIGHT_CM) / sku.layersPerPallet;
  return Math.round(PALLET_BASE_HEIGHT_CM + Math.ceil(cartons / sku.cartonsPerLayer) * layerHeight);
}

export function palletWeightFor(sku: Sku, cartons: number): number {
  return Math.round(PALLET_BASE_WEIGHT_KG + cartons * sku.cartonWeightKg);
}

export function generateSkus(rng: Rng, config: SkuGenConfig = DEFAULT_SKU_CONFIG): Record<Id, Sku> {
  const skus: Sku[] = [];

  for (const cat of CATEGORIES) {
    // Wszystkie kombinacje produkt × wariant × opakowanie × marka, potem losowy wybór.
    const combos: { name: string; pack: (typeof cat.products)[number]['packs'][number]; shelfLifeDays: number }[] = [];
    for (const product of cat.products) {
      for (const variant of product.variants) {
        for (const pack of product.packs) {
          for (const brand of cat.brands) {
            combos.push({ name: `${product.name} ${variant} ${brand} ${pack[0]}`, pack, shelfLifeDays: product.shelfLifeDays });
          }
        }
      }
    }
    const take = Math.min(combos.length, Math.round(cat.share * config.count));

    for (const combo of shuffle(rng, combos).slice(0, take)) {
      const [, units, cartonKg, cartonCm, perLayer] = combo.pack;
      const targetHeight = rng.int(config.minPalletHeightCm, config.maxPalletHeightCm);
      const byHeight = Math.floor((targetHeight - PALLET_BASE_HEIGHT_CM) / cartonCm);
      const byWeight = Math.floor((config.maxPalletWeightKg - PALLET_BASE_WEIGHT_KG) / (perLayer * cartonKg));
      const layers = Math.max(1, Math.min(byHeight, byWeight));

      skus.push({
        id: '', // nadawane niżej, po przetasowaniu
        name: combo.name,
        category: cat.category,
        unitsPerCarton: units,
        cartonsPerLayer: perLayer,
        layersPerPallet: layers,
        cartonWeightKg: cartonKg,
        palletHeightCm: PALLET_BASE_HEIGHT_CM + layers * cartonCm,
        abcClass: 'C',
        avgDailyCartons: 0,
        // Rozrzut ±15%, żeby nie wszystkie soki miały identyczny termin.
        shelfLifeDays: Math.round(combo.shelfLifeDays * (0.85 + rng.next() * 0.3)),
        hazardous: cat.hazardous,
      });
    }
  }

  assignDemand(rng, skus, config);

  // Indeksy w kolejności nazw – jak w prawdziwym katalogu, bez związku z rotacją.
  // Porównanie po kodach znaków, a nie localeCompare: ten sam wynik w każdej przeglądarce.
  skus.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const result: Record<Id, Sku> = {};
  skus.forEach((sku, i) => {
    sku.id = String(100001 + i);
    result[sku.id] = sku;
  });
  return result;
}

/**
 * Rotacja ma rozkład „długiego ogona”: niewiele SKU robi większość obrotu.
 * Wagi 1/(r+10) dają ok. 30% SKU w klasie A z 80% obrotu.
 * Kolejność to losowanie ważone kategorią: napoje częściej trafiają na szczyt niż kosmetyki.
 */
function assignDemand(rng: Rng, skus: Sku[], config: SkuGenConfig): void {
  const categoryWeight = new Map(CATEGORIES.map((c) => [c.category, c.demandWeight]));
  // Losowanie ważone bez zwracania: klucz -ln(u)/waga, mniejszy klucz = wyższa pozycja.
  const keyed = skus.map((sku) => ({ sku, key: -Math.log(1 - rng.next()) / categoryWeight.get(sku.category)! }));
  const ranked = keyed.sort((a, b) => a.key - b.key).map((k) => k.sku);
  const weights = ranked.map((_, r) => 1 / (r + 10));
  const total = weights.reduce((s, w) => s + w, 0);

  let cumulative = 0;
  ranked.forEach((sku, r) => {
    const share = weights[r] / total;
    const palletsPerDay = config.outboundPalletsPerDay * share;
    sku.avgDailyCartons = Math.max(1, Math.round(palletsPerDay * cartonsPerPallet(sku)));
    cumulative += share;
    sku.abcClass = cumulative <= config.abcThresholds[0] ? 'A' : cumulative <= config.abcThresholds[1] ? 'B' : 'C';
  });
}
