// Plan dostaw na dobę: awizacje TIR-ów od producentów. Każda awizacja to okno
// godzinowe, przewoźnik i lista towaru (całe palety). Towar losujemy według rotacji,
// więc częściej przyjeżdża to, co szybko schodzi. Wszystko z generatora z ziarnem.

import type { Id, InboundAppointment, SimTime, Sku, WorldState } from '../model/types';
import type { Rng } from '../rng';
import { dateAt } from '../time';
import { cartonsPerPallet } from './skus';

export interface InboundConfig {
  /** Ile TIR-ów na dobę. Ok. 1/4 pełnej hali (60–80) – popyt sklepów (worldgen/orders.ts) jest do tego dopasowany. */
  perDay: number;
  firstSlotHour: number;
  lastSlotHour: number;
  slotMinutes: number;
  palletsMin: number;
  palletsMax: number; // naczepa mieści 33 palety EUR
  skusMax: number;
  /** Odchylenie przyjazdu od początku okna (min): zwykle mały zapas lub lekkie spóźnienie. */
  earlyMinutes: number;
  lateMinutes: number;
  /** Część TIR-ów, które spóźniają się mocno (1–2,5 h). */
  veryLateShare: number;
  /** Część kierowców przyjeżdża dużo wcześniej (min: od–do przed oknem). */
  earlyShare: number;
  earlyMinutesRange: [number, number];
}

/**
 * Okna przyjęć na start: ile TIR-ów dostawców magazyn przyjmuje w każdej godzinie doby
 * (7 i 8 po 3, 9–14 po 2, 14–18 po 1, w nocy i o 6 nic). Gracz zmienia je od następnego dnia.
 */
export const DEFAULT_INBOUND_WINDOWS: number[] = Array.from({ length: 24 }, (_, h) =>
  h === 7 || h === 8 ? 3 : h >= 9 && h < 14 ? 2 : h >= 14 && h < 18 ? 1 : 0,
);

/**
 * Okna przyjęć pod skalę ruchu: domyślne × scale (najwyżej 4 TIR-y na godzinę),
 * nadwyżka w godzinach 6–21, najpierw tam, gdzie okien jest najmniej.
 */
export function scaledInboundWindows(scale: number, base: number[] = DEFAULT_INBOUND_WINDOWS): number[] {
  const target = Math.round(base.reduce((a, b) => a + b, 0) * scale);
  const win = base.map((n) => Math.min(MAX_TRUCKS_PER_HOUR, Math.round(n * scale)));
  let sum = win.reduce((a, b) => a + b, 0);
  while (sum < target) {
    let best = -1;
    for (let h = 6; h <= 21; h++) if (win[h] < MAX_TRUCKS_PER_HOUR && (best < 0 || win[h] < win[best])) best = h;
    if (best < 0) break;
    win[best]++;
    sum++;
  }
  while (sum > target) {
    win[win.lastIndexOf(Math.max(...win))]--;
    sum--;
  }
  return win;
}

/** Po otwarciu przyjęć TIR-y czekające za bramą zjeżdżają po kolei, co tyle sekund. */
export const GATE_OPEN_STAGGER_S = 120;
/** Najwięcej TIR-ów na godzinę w oknie (tyle mieści plac i portiernia). */
export const MAX_TRUCKS_PER_HOUR = 4;

/** Początki okien z ustawienia: w godzinie z n TIR-ami okna co 60/n minut. */
export function windowSlots(dayStart: SimTime, windows: number[]): SimTime[] {
  const out: SimTime[] = [];
  windows.forEach((n, h) => {
    for (let k = 0; k < n; k++) out.push(dayStart + h * 3600 + Math.round((k * 3600) / n));
  });
  return out;
}

export const DEFAULT_INBOUND_CONFIG: InboundConfig = {
  perDay: 18,
  firstSlotHour: 6,
  lastSlotHour: 20,
  slotMinutes: 30,
  palletsMin: 26,
  palletsMax: 33,
  skusMax: 6,
  earlyMinutes: 15,
  lateMinutes: 45,
  veryLateShare: 0.1,
  earlyShare: 0.25,
  earlyMinutesRange: [60, 240],
};

// Wymyślone firmy transportowe.
const CARRIERS = [
  'Trans-Wisła',
  'Mazowiecki Fracht',
  'Kujawy Cargo',
  'Spedycja Pod Lasem',
  'Bałtycki Przewóz',
  'Tatra-Trans',
  'Warta Logistyka',
  'Przewozy Nowak i Syn',
  'Podlaski Ekspres',
  'Odra Transport',
];

/** Losuje element z wagami (wagi > 0). */
export function weightedPick<T>(rng: Rng, items: T[], weight: (t: T) => number): T {
  const total = items.reduce((s, t) => s + weight(t), 0);
  let r = rng.next() * total;
  for (const t of items) {
    r -= weight(t);
    if (r <= 0) return t;
  }
  return items[items.length - 1];
}

/**
 * Awizacje na dobę zaczynającą się w `dayStart`. Okna, które zaczynają się przed
 * `fromTime`, pomijamy (np. start gry w środku dnia).
 */
export function generateDayAppointments(
  rng: Rng,
  world: WorldState,
  dayStart: SimTime,
  fromTime: SimTime,
  config: InboundConfig = DEFAULT_INBOUND_CONFIG,
  windows: number[] = DEFAULT_INBOUND_WINDOWS,
): InboundAppointment[] {
  // Niedziela: zakaz ruchu ciężarówek i zamknięte sklepy – dostawcy nie przyjeżdżają.
  if (new Date(`${dateAt(dayStart)}T00:00:00Z`).getUTCDay() === 0) return [];
  // SKU według kategorii, w stałej kolejności (determinizm).
  const byCategory = new Map<string, Sku[]>();
  for (const sku of Object.values(world.skus).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (!byCategory.has(sku.category)) byCategory.set(sku.category, []);
    byCategory.get(sku.category)!.push(sku);
  }
  const categories = [...byCategory.keys()].sort();
  const palletRate = (sku: Sku) => Math.max(sku.avgDailyCartons / cartonsPerPallet(sku), 0.0001);
  const categoryWeight = (c: string) => byCategory.get(c)!.reduce((s, sku) => s + palletRate(sku), 0);

  // Dostawcy zapisują się w wolne okna; gdy okien jest mniej niż dostaw, reszta nie przyjedzie.
  const free = windowSlots(dayStart, windows);
  const drafts: { slotStart: SimTime; eta: SimTime; carrier: string; expected: { skuId: Id; pallets: number }[]; heldUntilOpen?: SimTime }[] = [];
  const perDay = Math.round(config.perDay * (world.trafficScale ?? 1));
  for (let i = 0; i < perDay && free.length > 0; i++) {
    const slotStart = free.splice(rng.int(0, free.length - 1), 1)[0];
    const roll = rng.next();
    const delayMin =
      roll < config.earlyShare
        ? -rng.int(config.earlyMinutesRange[0], config.earlyMinutesRange[1])
        : roll < config.earlyShare + config.veryLateShare
          ? rng.int(65, 150)
          : rng.int(-config.earlyMinutes, config.lateMinutes);
    const carrier = CARRIERS[rng.int(0, CARRIERS.length - 1)];

    // Jeden producent = jedna kategoria, kilka indeksów losowanych według rotacji w paletach
    // (a nie w kartonach – inaczej towar z drobnym kartonem przychodził kilka razy częściej, niż
    // schodzi). Palety dzielimy między wybrane indeksy z wagą rotacja / szansa wylosowania: szybki
    // towar trafia na prawie każdy TIR swojej kategorii, więc bez tej poprawki przychodziłby za
    // często, a wolny – za rzadko.
    const pool = [...byCategory.get(weightedPick(rng, categories, categoryWeight))!];
    const poolRate = pool.reduce((sum, sku) => sum + palletRate(sku), 0);
    const count = Math.min(rng.int(1, config.skusMax), pool.length);
    const chosen: Sku[] = [];
    for (let k = 0; k < count; k++) {
      const sku = weightedPick(rng, pool, palletRate);
      chosen.push(sku);
      pool.splice(pool.indexOf(sku), 1);
    }
    chosen.sort((x, y) => (x.id < y.id ? -1 : 1));
    const share = (sku: Sku) => palletRate(sku) / (1 - Math.pow(1 - palletRate(sku) / poolRate, count));
    const total = rng.int(config.palletsMin, config.palletsMax);
    const pallets = new Map<Sku, number>();
    for (let k = 0; k < total; k++) {
      const sku = weightedPick(rng, chosen, share);
      pallets.set(sku, (pallets.get(sku) ?? 0) + 1);
    }
    drafts.push({
      slotStart,
      eta: slotStart + delayMin * 60,
      carrier,
      expected: chosen.filter((sku) => pallets.has(sku)).map((sku) => ({ skuId: sku.id, pallets: pallets.get(sku)! })),
    });
  }

  // Przyjęcia otwierają się z pierwszym oknem dnia (pierwsza godzina z TIR-ami > 0). Kto przyjedzie
  // wcześniej, czeka poza terenem (gracz go nie widzi) i o otwarciu wszyscy zjeżdżają po kolei –
  // poranny szczyt na portierni. Spóźnionych i godzin z zerem w środku dnia to nie dotyczy.
  const firstHour = windows.findIndex((n) => n > 0);
  if (firstHour >= 0) {
    const openAt = dayStart + firstHour * 3600;
    drafts
      .filter((d) => d.eta < openAt)
      .sort((a, b) => a.eta - b.eta || a.slotStart - b.slotStart)
      .forEach((d, k) => {
        d.eta = openAt + k * GATE_OPEN_STAGGER_S;
        d.heldUntilOpen = openAt;
      });
  }

  // Serie dostaw (3.12.2026): awizacje dnia po kolei dostają doki po kolei – nr 1 → PZ-01 …
  // nr 16 → PZ-16, nr 17 znowu PZ-01 (druga seria). Liczone przed odcięciem okien przed
  // `fromTime`, żeby start gry w środku dnia nie przesuwał przydziałów.
  const inboundDocks = world.layout.docks.filter((d) => d.kind === 'inbound').sort((a, b) => a.number - b.number);
  return drafts
    .sort((a, b) => a.slotStart - b.slotStart || a.eta - b.eta)
    .map((d, k) => ({ d, k }))
    .filter(({ d }) => d.slotStart >= fromTime)
    .map(({ d, k }) => ({
      id: `AW-${String(world.nextAppointmentNo++).padStart(4, '0')}`,
      ...(inboundDocks.length > 0
        ? { plannedDockId: inboundDocks[k % inboundDocks.length].id, series: Math.floor(k / inboundDocks.length) + 1 }
        : {}),
      carrier: d.carrier,
      slotStart: d.slotStart,
      eta: d.eta,
      ...(d.heldUntilOpen !== undefined ? { heldUntilOpen: d.heldUntilOpen } : {}),
      arrivedAt: null,
      dockId: null,
      expected: d.expected,
      palletIds: [],
      checkingPalletId: null,
      checkDoneAt: null,
      departAt: null,
      dockedAt: null,
      unloadHeld: false,
      status: 'planned' as const,
      truck: null,
    }));
}
