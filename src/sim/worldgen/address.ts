// Adresacja lokacji: strefa-aleja-kolumna-poziom-pozycja, np. "B-07-023-2-1".
// Gniazdo regału to pierwsze trzy człony: "B-07-023".
// Bufor przyjęć ma strefę "PZ" i numer doku zamiast alei: "PZ-03-005-0-2".
// Kolumny: lewa strona alei nieparzyste (001, 003…), prawa parzyste (002, 004…).

export interface BayAddress {
  zone: string;
  aisle: number;
  column: number;
}

export interface LocationAddress extends BayAddress {
  level: number;
  position: number;
}

const pad = (n: number, len: number) => String(n).padStart(len, '0');

export function formatBayId(a: BayAddress): string {
  return `${a.zone}-${pad(a.aisle, 2)}-${pad(a.column, 3)}`;
}

export function formatAddress(a: LocationAddress): string {
  return `${formatBayId(a)}-${a.level}-${a.position}`;
}

const ADDRESS_RE = /^([A-Z]{1,2})-(\d{1,2})-(\d{1,3})(?:-(\d)-(\d))?$/;

/**
 * Czyta adres gniazda ("B-07-023") albo lokacji ("B-07-023-2-1").
 * Toleruje małe litery, spacje dookoła i brak zer wiodących ("b-7-23-2-1").
 * Zwraca null, gdy format jest zły.
 */
export function parseAddress(input: string): BayAddress | LocationAddress | null {
  const m = ADDRESS_RE.exec(input.trim().toUpperCase());
  if (!m) return null;
  const bay: BayAddress = { zone: m[1], aisle: Number(m[2]), column: Number(m[3]) };
  if (m[4] === undefined) return bay;
  return { ...bay, level: Number(m[4]), position: Number(m[5]) };
}

export function isLocationAddress(a: BayAddress | LocationAddress): a is LocationAddress {
  return 'level' in a;
}

/** Numer kolumny dla k-tego gniazda (od 1) po danej stronie alei. */
export function columnNumber(side: 'left' | 'right', k: number): number {
  return side === 'left' ? 2 * k - 1 : 2 * k;
}
