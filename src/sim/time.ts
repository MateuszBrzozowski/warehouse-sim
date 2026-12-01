import type { Shift, SimTime } from './model/types';

export const SECONDS_PER_DAY = 24 * 3600;

/**
 * Gra startuje pierwszego dnia (poniedziałek) o 6:00, na początku zmiany I. Nocna zmiana zostawiła
 * skompletowaną falę dzienną na polach przy dokach i pełne półki (worldgen/gameStart.ts), a o 6:00
 * spływa fala południowa (1.12; wcześniej start o 2:00 w trakcie nocy).
 */
export const GAME_START_TIME: SimTime = 6 * 3600;

export interface ClockReading {
  day: number; // od 1
  hours: number;
  minutes: number;
  seconds: number;
}

export function readClock(time: SimTime): ClockReading {
  const whole = Math.floor(time);
  const secondOfDay = whole % SECONDS_PER_DAY;
  return {
    day: Math.floor(whole / SECONDS_PER_DAY) + 1,
    hours: Math.floor(secondOfDay / 3600),
    minutes: Math.floor((secondOfDay % 3600) / 60),
    seconds: secondOfDay % 60,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "06:00:00" */
export function formatClock(time: SimTime): string {
  const c = readClock(time);
  return `${pad(c.hours)}:${pad(c.minutes)}:${pad(c.seconds)}`;
}

/** Data kalendarzowa pierwszego dnia gry (poniedziałek). */
export const GAME_START_DATE = '2027-03-01';

const DAY_MS = 24 * 3600 * 1000;
const WEEKDAYS = ['nd.', 'pon.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.'];

/** Data ISO przesunięta o podaną liczbę dni (liczona w UTC, bez stref czasowych). */
export function addDays(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + Math.round(days) * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

/** Data ISO dnia gry, w którym przypada podany czas. */
export function dateAt(time: SimTime): string {
  return addDays(GAME_START_DATE, readClock(time).day - 1);
}

/** "2027-03-31" → "31.03.2027" */
export function formatDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  return `${d}.${m}.${y}`;
}

/** "pon. 01.03.2027" */
export function formatDateWithWeekday(isoDate: string): string {
  const weekday = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return `${WEEKDAYS[weekday]} ${formatDate(isoDate)}`;
}

/** Liczba dni od a do b (daty ISO). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** Zmiana trwająca o danej godzinie: 6–14 poranna, 14–22 popołudniowa, 22–6 nocna. */
export function shiftAt(time: SimTime): Shift {
  const { hours } = readClock(time);
  if (hours >= 6 && hours < 14) return 'morning';
  if (hours >= 14 && hours < 22) return 'afternoon';
  return 'night';
}

/** Godzina rozpoczęcia każdej zmiany. */
export const SHIFT_START_HOUR: Record<Shift, number> = { morning: 6, afternoon: 14, night: 22 };
/** Długość zmiany (s). */
export const SHIFT_SECONDS = 8 * 3600;

/** Początek zmiany trwającej o danej chwili (nocna po północy zaczęła się poprzedniego dnia o 22). */
export function shiftStartAt(time: SimTime): SimTime {
  const dayStart = Math.floor(time / SECONDS_PER_DAY) * SECONDS_PER_DAY;
  const shift = shiftAt(time);
  const start = dayStart + SHIFT_START_HOUR[shift] * 3600;
  return start > time ? start - SECONDS_PER_DAY : start;
}

/** Najbliższy początek danej zmiany nie wcześniej niż w chwili from. */
export function nextShiftStart(shift: Shift, from: SimTime): SimTime {
  const dayStart = Math.floor(from / SECONDS_PER_DAY) * SECONDS_PER_DAY;
  const start = dayStart + SHIFT_START_HOUR[shift] * 3600;
  return start >= from ? start : start + SECONDS_PER_DAY;
}
