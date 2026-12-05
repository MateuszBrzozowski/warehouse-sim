// Pasek nad listą wózków (5.12, gracz): ile pracuje, ile jedzie albo czeka, ile na przerwie i ile stoi.
// Stojące wymienione z numerów – klik przewija listę do karty, żeby nie szukać.

export type TallyKind = 'work' | 'go' | 'break' | 'idle';

export interface TallyItem {
  id: string;
  kind: TallyKind;
}

/** Rodzaj stanu z karty: alarm – stoi, zadanie – pracuje, przerwa, reszta – jedzie albo czeka. */
export function tallyKind(hasTask: boolean, status: { text: string; alarm: boolean }): TallyKind {
  if (status.alarm) return 'idle';
  if (hasTask) return 'work';
  if (/^(przerwa|idzie na przerwę)/.test(status.text)) return 'break';
  return 'go';
}

export const cardId = (vehicleId: string) => `kp-card-${vehicleId}`;

const CELLS: { kind: TallyKind; label: string; title: string }[] = [
  { kind: 'idle', label: 'stoi', title: 'Stoją bez pracy (czerwona karta) – numery obok, klik przewija do karty' },
  { kind: 'work', label: 'pracuje', title: 'Mają zadanie' },
  { kind: 'go', label: 'jedzie', title: 'Jadą po pracę albo czekają na nią (bez alarmu)' },
  { kind: 'break', label: 'przerwa', title: 'Na przerwie albo idą na nią' },
];

// Komórki: podpis nad liczbą (4.12 „nic nie skacze”; 5.12 – w jednej linii tekst się ucinał).
export function FleetTally({ items }: { items: TallyItem[] }) {
  const n = (k: TallyKind) => items.filter((i) => i.kind === k).length;
  const idle = items.filter((i) => i.kind === 'idle');
  return (
    <div className="picking-toolbar is-sub fleet-tally">
      {CELLS.map((c) => {
        const v = n(c.kind);
        return (
          <span key={c.kind} className={`tally-cell${c.kind === 'idle' && v ? ' warning-text' : ''}`} title={c.title}>
            <small>{c.label}</small>
            <strong>{v}</strong>
          </span>
        );
      })}
      <span className="fleet-tally-idle">
        {idle.map((i) => (
          <button
            key={i.id}
            type="button"
            className="link-btn warning-text"
            title="Przewiń listę do tego wózka"
            onClick={() => document.getElementById(cardId(i.id))?.scrollIntoView({ block: 'center', behavior: 'smooth' })}
          >
            {i.id}
          </button>
        ))}
      </span>
    </div>
  );
}
