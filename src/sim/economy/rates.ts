// Stawki ekonomii (zł). Umowa z siecią sklepów: przychód i kary; koszty magazynu: ludzie,
// flota, prąd, materiały. Wartości w okolicach polskich cen logistyki kontraktowej
// (zasady i uzasadnienie: docs/DESIGN.md, „Ekonomia”). Pieniądze liczy się zawsze ze stawek
// i liczników dnia (economy/ledger.ts), więc zmiana stawki działa też wstecz – na raporty.

import type { EquipmentType } from '../model/types';

export interface Rates {
  revenue: {
    /** Przyjęcie palety (rozładunek, kontrola, rozlokowanie). */
    inboundPallet: number;
    /** Składowanie palety przez dobę. */
    storagePalletDay: number;
    /** Kompletacja: za karton, który pojechał do sklepu. */
    shippedCarton: number;
    /** Wydanie palety (owinięcie, etykieta, załadunek). */
    outboundPallet: number;
  };
  penalty: {
    /** Trasa spóźniona z winy magazynu: kara stała… */
    lateRoute: number;
    /** …i za każdy rozpoczęty kwadrans spóźnienia. */
    lateQuarter: number;
    /** Karton, który był w magazynie, a nie pojechał (brak na półce, nie zdążyli). */
    lostCarton: number;
    /** Przestój TIR-a z naszej winy: za każdą rozpoczętą godzinę ponad czas wolny (etap 10a). */
    demurrageHour: number;
    /** Czas wolny TIR-a na placu (s), liczony od późniejszej z godzin: awizacja albo przyjazd. */
    demurrageFreeS: number;
  };
  labor: {
    /** Godzina pracownika własnego (pełny koszt pracodawcy). */
    ownHour: number;
    /** Godzina pracownika z agencji (stawka agencji z jej marżą). */
    agencyHour: number;
    /** Dodatek za godzinę w porze nocnej (22–6). */
    nightBonusHour: number;
  };
  /** Flota: leasing za dobę i prąd za godzinę pracy. */
  fleet: Record<EquipmentType, { day: number; busyHour: number }>;
  materials: {
    /** Folia, etykieta i narożniki na paletę wysyłkową. */
    outboundPallet: number;
  };
  /** Saldo na starcie gry. */
  startBalance: number;
}

// Strojenie 30.11 (próba 3 dni, seedy 3 i 5, automat, pełna obsada): koszty dnia roboczego ok. 27 tys. zł
// (ludzie ok. 20 tys.), przychód ok. 29–31 tys. → wynik ok. +2–4 tys. zł (marża kilka–kilkanaście %,
// jak w logistyce kontraktowej). Niedziela (bez wyjazdów, ludzie na zmianach) jest na minusie.
// Pierwsze stawki (składowanie 1 zł) dawały +20 tys. zł dziennie – 22,7 tys. palet na stanie to
// za dużo darmowego przychodu.
export const RATES: Rates = {
  revenue: { inboundPallet: 8, storagePalletDay: 0.45, shippedCarton: 0.38, outboundPallet: 7 },
  penalty: { lateRoute: 500, lateQuarter: 150, lostCarton: 15, demurrageHour: 150, demurrageFreeS: 2 * 3600 },
  labor: { ownHour: 42, agencyHour: 58, nightBonusHour: 6 },
  fleet: {
    reachTruck: { day: 160, busyHour: 4 },
    orderPicker: { day: 110, busyHour: 3 },
    palletTruck: { day: 45, busyHour: 1.5 },
    counterbalance: { day: 120, busyHour: 5 },
  },
  materials: { outboundPallet: 6 },
  startBalance: 0,
};
