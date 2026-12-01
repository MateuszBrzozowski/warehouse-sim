import { describe, expect, it } from 'vitest';
import { truckPlate } from './plates';

describe('truckPlate', () => {
  it('ten sam TIR i seed – zawsze ta sama tablica', () => {
    expect(truckPlate(3, 'AW-0001')).toBe(truckPlate(3, 'AW-0001'));
  });

  it('wygląda jak polska tablica i nie zdradza rodzaju TIR-a', () => {
    for (let i = 1; i <= 200; i++) {
      for (const prefix of ['AW', 'TR']) {
        const plate = truckPlate(5, `${prefix}-${String(i).padStart(4, '0')}`);
        expect(plate).toMatch(/^[A-Z]{2,3} [1-9][0-9A-Z]{3,4}$/);
        expect(plate.replace(' ', '')).toHaveLength(7);
        expect(plate).not.toMatch(/AW|TR-/);
      }
    }
  });

  it('różne TIR-y mają prawie zawsze różne tablice', () => {
    const plates = new Set<string>();
    for (let i = 1; i <= 100; i++) plates.add(truckPlate(7, `AW-${i}`)).add(truckPlate(7, `TR-${i}`));
    expect(plates.size).toBeGreaterThanOrEqual(199);
  });
});
