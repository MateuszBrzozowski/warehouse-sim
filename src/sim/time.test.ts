import { describe, expect, it } from 'vitest';
import { addDays, dateAt, formatClock, formatDateWithWeekday, readClock, SECONDS_PER_DAY, shiftAt } from './time';

const at = (h: number, m = 0, s = 0, day = 1) =>
  (day - 1) * SECONDS_PER_DAY + h * 3600 + m * 60 + s;

describe('zegar gry', () => {
  it('formatuje godzinę z zerami', () => {
    expect(formatClock(at(6))).toBe('06:00:00');
    expect(formatClock(at(23, 59, 59))).toBe('23:59:59');
  });

  it('po północy zaczyna kolejny dzień', () => {
    expect(readClock(at(0, 0, 0, 2))).toEqual({ day: 2, hours: 0, minutes: 0, seconds: 0 });
  });

  it('podaje datę dnia gry i dzień tygodnia', () => {
    expect(dateAt(at(6))).toBe('2027-03-01');
    expect(formatDateWithWeekday(dateAt(at(6)))).toBe('pon. 01.03.2027');
    expect(dateAt(at(0, 0, 0, 32))).toBe('2027-04-01');
    expect(addDays('2027-02-27', 2)).toBe('2027-03-01');
  });

  it('przypisuje zmianę do godziny', () => {
    expect(shiftAt(at(6))).toBe('morning');
    expect(shiftAt(at(13, 59, 59))).toBe('morning');
    expect(shiftAt(at(14))).toBe('afternoon');
    expect(shiftAt(at(22))).toBe('night');
    expect(shiftAt(at(5, 59, 59, 2))).toBe('night');
  });
});
