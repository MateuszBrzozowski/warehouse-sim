// Deterministyczny generator liczb losowych (mulberry32).
// Cały stan to jedna liczba 32-bitowa, więc da się go zapisać razem ze światem
// i po wczytaniu gra potoczy się dokładnie tak samo.

export class Rng {
  private state: number;

  constructor(state: number) {
    this.state = state >>> 0;
  }

  /** Liczba z przedziału [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Liczba całkowita z przedziału [min, max] (obustronnie domknięty). */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** true z prawdopodobieństwem p. */
  chance(p: number): boolean {
    return this.next() < p;
  }

  getState(): number {
    return this.state;
  }
}
