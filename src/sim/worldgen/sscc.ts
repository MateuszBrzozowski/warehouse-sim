// SSCC – 18-cyfrowy numer jednostki logistycznej (palety) według GS1:
// cyfra rozszerzenia + prefiks firmy + numer seryjny + cyfra kontrolna.
// 590 to prefiks GS1 Polska; dalsza część prefiksu jest wymyślona.

const EXTENSION = '0';
const COMPANY_PREFIX = '5909999';
const SERIAL_LENGTH = 17 - EXTENSION.length - COMPANY_PREFIX.length;

/** Cyfra kontrolna GS1 (mod 10, wagi 3 i 1 od prawej). */
export function gs1CheckDigit(digits: string): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const d = Number(digits[digits.length - 1 - i]);
    sum += i % 2 === 0 ? d * 3 : d;
  }
  return (10 - (sum % 10)) % 10;
}

export function makeSscc(serial: number): string {
  const body = EXTENSION + COMPANY_PREFIX + String(serial).padStart(SERIAL_LENGTH, '0');
  return body + gs1CheckDigit(body);
}

export function isValidSscc(sscc: string): boolean {
  return /^\d{18}$/.test(sscc) && gs1CheckDigit(sscc.slice(0, 17)) === Number(sscc[17]);
}
