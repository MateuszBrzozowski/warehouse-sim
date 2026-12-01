// Role reach trucków i paleciaków: gracz ustala, jakie rodzaje pracy wykonuje dany wózek.
// Role są wyłączne – wózek bez danej roli nie weźmie takiego zadania, nawet gdy stoi.

import type { Equipment, EquipmentType, TaskType } from '../model/types';

/** Rodzaje pracy, które gracz może przydzielać reach truckom. */
export const REACH_TRUCK_ROLES: TaskType[] = ['putaway', 'replenish', 'move'];

/** Rodzaje pracy paleciaków: rozładunek TIR-ów dostaw i załadunek TIR-ów tras. */
export const PALLET_TRUCK_ROLES: TaskType[] = ['unload', 'load'];

/** Role, które gracz może nadać wózkowi danego typu (pusta lista = bez ról). */
export function rolesFor(type: EquipmentType): TaskType[] {
  return type === 'reachTruck' ? REACH_TRUCK_ROLES : type === 'palletTruck' ? PALLET_TRUCK_ROLES : [];
}

/** Czy wózek w ogóle robi zadania tego rodzaju (wózek bez ról robi wszystko). */
export function doesTask(eq: Equipment, type: TaskType): boolean {
  // Pełna paleta na pole to praca dla wysyłek, jak uzupełnianie – robią ją ci sami.
  const role = type === 'fullPallet' ? 'replenish' : type;
  return !eq.roles || eq.roles.includes(role);
}

/** Czy żaden reach truck nie robi danego rodzaju pracy. */
function nobodyDoes(vehicles: Equipment[], type: TaskType): boolean {
  const rts = vehicles.filter((v) => v.type === 'reachTruck');
  return rts.length > 0 && rts.every((v) => !doesTask(v, type));
}

/** Czy żaden reach truck nie robi rozlokowania (palety z przyjęć utkną w buforze). */
export function noPutaway(vehicles: Equipment[]): boolean {
  return nobodyDoes(vehicles, 'putaway');
}

/** Czy żaden reach truck nie robi uzupełniania (półki kompletacyjne się opróżnią). */
export function noReplenish(vehicles: Equipment[]): boolean {
  return nobodyDoes(vehicles, 'replenish');
}

/** Czy żaden paleciak nie robi danej pracy (rozładunek albo załadunek). */
export function noPalletTruckFor(vehicles: Equipment[], type: 'unload' | 'load'): boolean {
  const pts = vehicles.filter((v) => v.type === 'palletTruck');
  return pts.length > 0 && pts.every((v) => !doesTask(v, type));
}
