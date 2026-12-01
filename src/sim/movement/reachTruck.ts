// Parametry wózka wysokiego składowania (reach truck). Wartości przybliżone,
// w zakresie typowych maszyn: realne przełożenie palety z rezerwy to 1,5–3 minuty.

export const REACH_TRUCK = {
  /** Mnożnik prędkości jazdy z ładunkiem. */
  loadedSpeedFactor: 0.85,
  /** Zwolnienie na zakręcie (sekundy). */
  turnSeconds: 1.5,
  /** Podnoszenie wideł w m/s: z ładunkiem / bez. */
  liftLoadedMps: 0.4,
  liftEmptyMps: 0.55,
  /** Opuszczanie wideł w m/s. */
  lowerMps: 0.5,
  /** Wysunięcie wideł, pobranie lub odłożenie palety i cofnięcie. */
  forksSeconds: 8,
  /** Skan lokacji i palety terminalem. */
  scanSeconds: 2,
  /** Wysokość wideł w czasie jazdy. */
  travelForkCm: 20,
  /** Dodatkowe uniesienie nad belkę przy odkładaniu. */
  placeClearanceCm: 10,
  /** Maksymalna wysokość podnoszenia. */
  maxLiftCm: 1050,
  /** Wymiary do rysowania (m). */
  lengthM: 2.6,
  widthM: 1.3,
} as const;
