// Profile sprzętu: jak szybko jeździ, podnosi i obsługuje widły dany typ wózka.
// Plan ruchu (motion.ts) i wózki (vehicles.ts) biorą parametry z profilu,
// więc nowy typ sprzętu to nowy profil, a nie nowy kod ruchu.

import type { EquipmentType } from '../model/types';
import { REACH_TRUCK } from './reachTruck';

export interface EquipmentSpec {
  /** Mnożnik prędkości jazdy z ładunkiem. */
  loadedSpeedFactor: number;
  /** Zwolnienie na zakręcie (sekundy). */
  turnSeconds: number;
  /** Podnoszenie wideł w m/s: z ładunkiem / bez. */
  liftLoadedMps: number;
  liftEmptyMps: number;
  /** Opuszczanie wideł w m/s. */
  lowerMps: number;
  /** Wysunięcie wideł (albo wjazd pod paletę), pobranie lub odłożenie i cofnięcie. */
  forksSeconds: number;
  /** Skan lokacji i palety terminalem. */
  scanSeconds: number;
  /** Wysokość wideł w czasie jazdy. */
  travelForkCm: number;
  /** Dodatkowe uniesienie nad belkę przy odkładaniu. */
  placeClearanceCm: number;
  /** Maksymalna wysokość podnoszenia. */
  maxLiftCm: number;
  /** Wymiary do rysowania (m). */
  lengthM: number;
  widthM: number;
}

export const REACH_TRUCK_SPEC: EquipmentSpec = { ...REACH_TRUCK };

/**
 * Paleciak elektryczny z platformą dla operatora: jeździ jak reach truck, ale
 * zwrotniej, a widły unosi tylko o kilkanaście centymetrów – bierze palety z podłogi
 * i z naczepy, nie z regału.
 */
export const PALLET_TRUCK_SPEC: EquipmentSpec = {
  loadedSpeedFactor: 0.9,
  turnSeconds: 1,
  liftLoadedMps: 0.05,
  liftEmptyMps: 0.06,
  lowerMps: 0.08,
  forksSeconds: 6,
  scanSeconds: 2,
  travelForkCm: 12,
  placeClearanceCm: 0,
  maxLiftCm: 20,
  lengthM: 2.2,
  widthM: 0.9,
};

/**
 * Wózek kompletacyjny z platformą: kompletator stoi na platformie i zdejmuje kartony
 * z lokacji na poziomie 0 na paletę na widłach. Widły nisko – nie sięga do rezerwy.
 */
export const ORDER_PICKER_SPEC: EquipmentSpec = {
  loadedSpeedFactor: 0.85,
  turnSeconds: 1.2,
  liftLoadedMps: 0.05,
  liftEmptyMps: 0.06,
  lowerMps: 0.08,
  forksSeconds: 6,
  scanSeconds: 2,
  travelForkCm: 10,
  placeClearanceCm: 0,
  maxLiftCm: 20,
  lengthM: 3,
  widthM: 1,
};

/** Kompletacja: czas na przystanek (podjazd pod lokację, skan, potwierdzenie) i na każdy zdjęty karton. */
export const PICK_STOP_SECONDS = 6;
export const PICK_CARTON_SECONDS = 4;

export function specFor(type: EquipmentType): EquipmentSpec {
  return type === 'palletTruck' ? PALLET_TRUCK_SPEC : type === 'orderPicker' ? ORDER_PICKER_SPEC : REACH_TRUCK_SPEC;
}
