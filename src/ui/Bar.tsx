// Pasek postępu z opisem (przyjęcia, wysyłki).

/** Kolor paska: w toku (niebieski), załadunek (pomarańczowy), gotowe (zielony), niepełne (czerwony). */
export type BarTone = 'progress' | 'loading' | 'done' | 'short';

export function Bar({ label, value, total, tone = 'done' }: { label: string; value: number; total: number; tone?: BarTone }) {
  return (
    <span className="bar" title={`${label}: ${value} z ${total}`}>
      <span className="track">
        <span className={`fill is-${tone}`} style={{ width: `${total ? (100 * value) / total : 0}%` }} />
      </span>
      <span className="muted">
        {label} {value}/{total}
      </span>
    </span>
  );
}
