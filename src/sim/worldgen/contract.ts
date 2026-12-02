// Kontrakt z klientem (siecią sklepów): stały rozkład tras i rytm tygodnia.
// Godziny wyjazdów i spływu zamówień są stałe (jak w realu – ustala je klient z magazynem
// i przewoźnikiem). Seed losuje kontrakt raz na grę, a potem już tylko ilości (dayVolume).
// Kontrakt i ilości mają własne losowanie, więc nie przesuwają losowania reszty gry.

import type { Contract, ContractRoute, DayVolume, SimTime, WaveKind, WorldState } from '../model/types';
import { Rng } from '../rng';
import { addDays, GAME_START_DATE, SECONDS_PER_DAY } from '../time';
import { DEFAULT_INBOUND_CONFIG, type InboundConfig } from './appointments';
import { DEFAULT_SKU_CONFIG } from './skus';

export interface WaveSpec {
  /** Pierwszy i ostatni wyjazd fali (godzina). */
  departFrom: number;
  departTo: number;
  /** Spływ zamówień: godzina i dzień względem dnia wyjazdu (-1 = dzień wcześniej). */
  ordersHour: number;
  ordersDayOffset: 0 | -1;
  /** Część towaru dnia. */
  share: number;
  /** Ile tras ma fala w kontrakcie. */
  routes: number;
}

export const WAVE_KINDS: WaveKind[] = ['morning', 'day', 'noon', 'evening'];

// Fala południowa (1.12, pomysł użytkownika): zamówienia o 6:00 dają robotę zmianie porannej,
// która wcześniej do 12:00 (spływ wieczornej) miała mało kompletacji.
export const WAVE_SPECS: Record<WaveKind, WaveSpec> = {
  morning: { departFrom: 3, departTo: 6, ordersHour: 14, ordersDayOffset: -1, share: 0.45, routes: 12 },
  day: { departFrom: 10, departTo: 13, ordersHour: 22, ordersDayOffset: -1, share: 0.2, routes: 6 },
  noon: { departFrom: 14, departTo: 16, ordersHour: 6, ordersDayOffset: 0, share: 0.15, routes: 4 },
  evening: { departFrom: 19, departTo: 22, ordersHour: 12, ordersDayOffset: 0, share: 0.2, routes: 6 },
};

export const WAVE_NAMES: Record<WaveKind, string> = { morning: 'poranna', day: 'dzienna', noon: 'południowa', evening: 'wieczorna' };

/** Ilość towaru według dnia tygodnia (indeks jak Date.getUTCDay: 0 = niedziela – bez wyjazdów). */
export const WEEKDAY_WEIGHT = [0, 1.25, 0.9, 1.0, 1.05, 1.2, 1.0];
/** Losowe odchylenie ilości dnia (±) i błąd prognozy klienta (±). */
export const DAY_NOISE = 0.1;
export const FORECAST_ERROR = 0.08;
/** Na ile dni do przodu klient przysyła prognozę. */
export const FORECAST_DAYS = 7;

/** Dzień tygodnia dnia gry (od 1): 0 = niedziela, 1 = poniedziałek… */
export function weekdayOf(day: number): number {
  return new Date(`${addDays(GAME_START_DATE, day - 1)}T00:00:00Z`).getUTCDay();
}

/** Czy w dniu gry są wyjazdy do sklepów (niedziela – nie). */
export function isShippingDay(day: number): boolean {
  return weekdayOf(day) !== 0;
}

const dayStartOf = (day: number): SimTime => (day - 1) * SECONDS_PER_DAY;

/** Chwila spływu zamówień fali z wyjazdem w danym dniu. */
export function waveOrdersAt(kind: WaveKind, departDay: number): SimTime {
  const s = WAVE_SPECS[kind];
  return dayStartOf(departDay) + s.ordersDayOffset * SECONDS_PER_DAY + s.ordersHour * 3600;
}

/** Pierwszy wyjazd fali w danym dniu. */
export function waveFirstDeparture(kind: WaveKind, departDay: number): SimTime {
  return dayStartOf(departDay) + WAVE_SPECS[kind].departFrom * 3600;
}

/** Bazowa ilość kartonów na dzień o wadze 1 – tygodniowo tyle, ile przywożą dostawcy (pon–sob). */
export function baseDailyCartons(world: WorldState, inbound: InboundConfig = DEFAULT_INBOUND_CONFIG): number {
  const palletsIn = inbound.perDay * ((inbound.palletsMin + inbound.palletsMax) / 2);
  const scale = palletsIn / DEFAULT_SKU_CONFIG.outboundPalletsPerDay;
  const fullTurnover = Object.values(world.skus).reduce((s, sku) => s + sku.avgDailyCartons, 0);
  const weekWeight = WEEKDAY_WEIGHT.reduce((a, b) => a + b, 0);
  const inboundDays = WEEKDAY_WEIGHT.filter((w) => w > 0).length;
  return (fullTurnover * scale * inboundDays) / weekWeight;
}

// Regiony dostaw w centralnej Polsce; sklep = miejscowość + numer sklepu sieci.
const REGIONS: { name: string; towns: string[] }[] = [
  { name: 'Łódź Północ', towns: ['Łódź Bałuty', 'Zgierz', 'Ozorków', 'Stryków', 'Aleksandrów Łódzki'] },
  { name: 'Łódź Południe', towns: ['Łódź Górna', 'Pabianice', 'Rzgów', 'Tuszyn', 'Ksawerów'] },
  { name: 'Kutno', towns: ['Kutno', 'Łęczyca', 'Żychlin', 'Krośniewice', 'Gostynin'] },
  { name: 'Łowicz', towns: ['Łowicz', 'Głowno', 'Skierniewice', 'Bolimów', 'Nieborów'] },
  { name: 'Piotrków', towns: ['Piotrków Trybunalski', 'Bełchatów', 'Sulejów', 'Wolbórz', 'Moszczenica'] },
  { name: 'Sieradz', towns: ['Sieradz', 'Zduńska Wola', 'Łask', 'Szadek', 'Warta'] },
  { name: 'Tomaszów', towns: ['Tomaszów Mazowiecki', 'Opoczno', 'Rawa Mazowiecka', 'Brzeziny', 'Koluszki'] },
  { name: 'Radomsko', towns: ['Radomsko', 'Przedbórz', 'Kamieńsk', 'Gidle', 'Kobiele Wielkie'] },
];

/**
 * Kontrakt: trasy każdej fali z rozłożonymi godzinami wyjazdu (co 15 min) i stałymi sklepami.
 * `scale` – skala ruchu (próby wydajności, `?ruch=` w adresie): tyle razy więcej tras i towaru.
 */
export function generateContract(world: WorldState, scale = 1): Contract {
  const rng = new Rng((world.seed ^ 0xc0ffee11) >>> 0);
  const routes: ContractRoute[] = [];
  const usedNumbers = new Set<number>();
  for (const kind of WAVE_KINDS) {
    const s = { ...WAVE_SPECS[kind], routes: Math.max(1, Math.round(WAVE_SPECS[kind].routes * scale)) };
    const slots = (s.departTo - s.departFrom) * 4 + 1;
    for (let i = 0; i < s.routes; i++) {
      // Wyjazdy rozłożone równo w oknie fali, z drobnym przesunięciem o kwadrans.
      const base = s.routes === 1 ? 0 : Math.round((i * (slots - 1)) / (s.routes - 1));
      const slot = Math.min(slots - 1, Math.max(0, base + rng.int(-1, 1)));
      const region = REGIONS[rng.int(0, REGIONS.length - 1)];
      const towns = [...region.towns];
      const count = rng.int(3, 5);
      const stores: string[] = [];
      for (let k = 0; k < count && towns.length; k++) {
        const town = towns.splice(rng.int(0, towns.length - 1), 1)[0];
        let no = rng.int(100, 899);
        while (usedNumbers.has(no)) no = rng.int(100, 899);
        usedNumbers.add(no);
        stores.push(`Sklep ${no} ${town}`);
      }
      routes.push({
        key: `${kind}-${String(i + 1).padStart(2, '0')}`,
        name: region.name,
        wave: kind,
        departSecond: s.departFrom * 3600 + slot * 900,
        stores,
      });
    }
  }
  routes.sort((a, b) => a.departSecond - b.departSecond || (a.key < b.key ? -1 : 1));
  return { routes, baseCartons: baseDailyCartons(world) * scale, rngState: rng.getState() };
}

/**
 * Ilość towaru na dzień wyjazdów (od 1): waga dnia tygodnia z losowym odchyleniem i prognoza
 * klienta (z błędem). Liczona po kolei od dnia 1, więc wynik nie zależy od tego, kto zapyta pierwszy.
 */
export function dayVolume(world: WorldState, day: number): DayVolume {
  const contract = world.contract!;
  const volumes = (world.volumes ??= {});
  if (volumes[day]) return volumes[day];
  const rng = new Rng(contract.rngState);
  for (let d = 1; d <= day; d++) {
    if (volumes[d]) continue;
    const weight = WEEKDAY_WEIGHT[weekdayOf(d)];
    const factor = weight * (1 + (rng.next() * 2 - 1) * DAY_NOISE);
    const forecast = factor * (1 + (rng.next() * 2 - 1) * FORECAST_ERROR);
    volumes[d] = { day: d, factor, forecast };
  }
  contract.rngState = rng.getState();
  return volumes[day];
}

/** Prognoza kartonów fali (to, co klient przysłał w prognozie). */
export function forecastCartons(world: WorldState, kind: WaveKind, day: number): number {
  return Math.round(world.contract!.baseCartons * dayVolume(world, day).forecast * WAVE_SPECS[kind].share);
}
