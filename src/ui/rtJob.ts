// Opis roboty reach trucka (4.12, aleje i rodzaj pracy) – wspólny dla Doków i zakładki „Wózki RT”.

import type { Equipment, ReplenishWork } from '../sim/model/types';
import { describeAisles } from '../sim/wms/pickZones';

const WORK_SHORT: Record<ReplenishWork, string> = { replenish: 'uzup.', fullPallet: 'pełne' };

/** Aleje RT tekstem: „A-01…A-05” albo „cała hala”, gdy bez alej. */
export const rtAislesText = (aisles: string[] | undefined): string => (aisles?.length ? describeAisles(aisles) : 'cała hala');

/** Robota RT krótko: „uzup.+pełne · A-01…A-05”. */
export const rtWorkText = (work: ReplenishWork[] | undefined, aisles: string[] | undefined): string =>
  `${(work ?? []).map((w) => WORK_SHORT[w]).join('+') || 'bez pracy'} · ${rtAislesText(aisles)}`;

/** Robota, do której RT wróci po rozlokowaniu – albo null. */
export const rtSavedText = (e: Equipment): string | null => (e.replenishSaved ? rtWorkText(e.replenishSaved.work, e.replenishSaved.aisles) : null);
