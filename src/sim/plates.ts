// Tablice rejestracyjne TIR-ów (etap 10a). Na mapie TIR ma tablicę zamiast numeru awizacji
// albo trasy, żeby z samego napisu nie dało się poznać, czy wiezie dostawę, czy przyjechał
// po trasę – gracz czyta to przy rejestracji.
//
// Tablica jest liczona z seeda i numeru (bez losowania z generatora świata), więc ten sam TIR
// ma zawsze tę samą tablicę, a dodanie tablic nie zmienia przebiegu symulacji.

import type { Id } from './model/types';

/** Wyróżniki powiatów – mieszanka z całej Polski (przewoźnicy z różnych stron). */
const AREAS = [
  'WGM', 'WPR', 'WWL', 'WZ', 'PO', 'PZ', 'PKN', 'KR', 'KRA', 'KWI', 'DW', 'DWR', 'DLU',
  'GD', 'GKA', 'GWE', 'LU', 'LLB', 'SK', 'SL', 'STY', 'EL', 'EPA', 'BI', 'BSU', 'CB',
  'CTR', 'FZ', 'NO', 'OP', 'RZ', 'TK', 'ZS', 'WRA', 'SBE', 'LZ',
];
/** Litery dopuszczone w części wyróżniającej (bez B, D, I, O, Z, które mylą się z cyframi). */
const LETTERS = 'ACEFGHJKLMNPRSTUVWXY';

function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Tablica TIR-a dostawy albo trasy, np. „WGM 4F21” albo „PO 7K231”. */
export function truckPlate(seed: number, id: Id): string {
  let h = hash(`${seed}:${id}`);
  const next = (n: number) => {
    const v = h % n;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    return v;
  };
  const area = AREAS[next(AREAS.length)];
  // Wyróżnik 3-literowy ma 4 znaki, 2-literowy – 5 znaków (jak na prawdziwych tablicach).
  const len = area.length === 3 ? 4 : 5;
  const letterAt = next(len - 1) + 1; // jedna litera w środku, np. 4F21
  let rest = '';
  for (let i = 0; i < len; i++) rest += i === letterAt ? LETTERS[next(LETTERS.length)] : String(i === 0 ? 1 + next(9) : next(10));
  return `${area} ${rest}`;
}
