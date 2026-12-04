// Planowanie dnia: prognoza klienta (rozkład tras i ilości na 7 dni) i okna przyjęć dostawców.
// Prognoza jest w „Wysyłkach” i w „Ludziach” (pod nią planuje się obsadę), okna – w „Przyjęciach”.

import { useState } from 'react';
import { WAVE_KINDS, WAVE_NAMES, WAVE_SPECS } from '../sim/worldgen/contract';
import { MAX_TRUCKS_PER_HOUR } from '../sim/worldgen/appointments';
import { readClock } from '../sim/time';
import { dayLabel, waveTimes } from './planLabels';
import { useSimStore } from '../store/simStore';

const fmt = (n: number) => n.toLocaleString('pl-PL');

/** Prognoza klienta: ilość towaru (kartony) na każdą falę przez najbliższy tydzień. */
export function ForecastTable({ open = false }: { open?: boolean }) {
  // Tabela liczy się tylko rozwinięta – zwinięta nie przerysowuje się przy każdej migawce (4.12).
  const [shown, setShown] = useState(open);
  const hasForecast = useSimStore((s) => (s.snapshot?.forecast.length ?? 0) > 0);
  if (!hasForecast) return null;
  return (
    <details className="plan-box" open={shown} onToggle={(e) => setShown(e.currentTarget.open)}>
      <summary>
        <strong>Prognoza klienta – 7 dni</strong>
        <span className="muted"> · kartony na falę (prawdziwe ilości znane przy spływie zamówień, prognoza myli się do ok. 10%)</span>
      </summary>
      {shown && <ForecastBody />}
    </details>
  );
}

function ForecastBody() {
  const forecast = useSimStore((s) => s.snapshot?.forecast);
  const now = useSimStore((s) => s.snapshot?.time ?? 0);
  if (!forecast || forecast.length === 0) return null;
  const today = readClock(now).day;
  const max = Math.max(1, ...forecast.flatMap((f) => (f.waves ? WAVE_KINDS.map((k) => f.waves![k]) : [])));
  return (
    <>
      <table className="forecast">
        <thead>
          <tr>
            <th>Dzień</th>
            {WAVE_KINDS.map((k) => (
              <th key={k} title={waveTimes(k)}>
                {WAVE_NAMES[k]}
                <div className="muted small">
                  {WAVE_SPECS[k].departFrom}–{WAVE_SPECS[k].departTo}
                </div>
              </th>
            ))}
            <th>razem</th>
          </tr>
        </thead>
        <tbody>
          {forecast.map((f) => (
            <tr key={f.day} className={f.day === today ? 'is-current' : undefined}>
              <td>
                {f.day === today ? 'dziś' : dayLabel(f.day)}
              </td>
              {f.waves ? (
                <>
                  {WAVE_KINDS.map((k) => (
                    <td key={k}>
                      <span className="bar" style={{ width: `${Math.round((f.waves![k] / max) * 100)}%` }} />
                      <span className="num">{fmt(f.waves![k])}</span>
                    </td>
                  ))}
                  <td className="num">{fmt(WAVE_KINDS.reduce((s, k) => s + f.waves![k], 0))}</td>
                </>
              ) : (
                <td colSpan={4} className="muted sunday">
                  sklepy zamknięte – bez wyjazdów i dostaw
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        Fala poranna (wyjazdy 3–6) kompletowana jest od 14:00 dnia wcześniej, głównie przez popołudnie i noc. Dzienna (10–13) – zamówienia o
        22:00, noc i rano. Południowa (14–16) – zamówienia o 6:00, rano. Wieczorna (19–22) – zamówienia o 12:00, rano i po
        południu.
      </p>
    </>
  );
}

/** Okna przyjęć: ile TIR-ów dostawców magazyn przyjmuje w każdej godzinie. Zmiana działa od jutra. */
export function InboundWindowsEditor() {
  const current = useSimStore((s) => s.snapshot?.inboundWindows);
  const next = useSimStore((s) => s.snapshot?.inboundWindowsNext ?? null);
  const setInboundWindows = useSimStore((s) => s.setInboundWindows);
  const [draft, setDraft] = useState<number[] | null>(null);
  if (!current || current.length !== 24) return null;
  const shown = draft ?? next ?? current;
  const total = (w: number[]) => w.reduce((a, b) => a + b, 0);
  const changed = draft !== null && draft.some((n, h) => n !== (next ?? current)[h]);
  const set = (h: number, n: number) => setDraft(shown.map((x, i) => (i === h ? Math.max(0, Math.min(MAX_TRUCKS_PER_HOUR, n)) : x)));
  return (
    <details className="plan-box">
      <summary>
        <strong>Okna przyjęć dostawców</strong>
        <span className="muted">
          {' '}
          · dziś {total(current)} TIR-ów{next ? ` · od jutra ${total(next)}` : ''}
        </span>
      </summary>
      <p className="hint">
        Ile TIR-ów od producentów przyjmujesz w każdej godzinie. Dostawcy zapisują się w wolne okna (ok. 18 dostaw dziennie, w niedzielę
        żadnych). Gdy okien jest mniej niż dostaw, część towaru nie przyjedzie. Zmiana działa <strong>od jutra</strong> – na dziś dostawcy już się
        zapisali.
      </p>
      <div className="windows-grid">
        {shown.map((n, h) => (
          <label key={h} className={n > 0 ? 'is-open' : undefined} title={`${h}:00–${h + 1}:00`}>
            <span className="hour">{h}</span>
            <input type="number" min={0} max={MAX_TRUCKS_PER_HOUR} value={n} onChange={(e) => set(h, Number(e.target.value))} />
          </label>
        ))}
      </div>
      <div className="form-row">
        <span className="muted">razem {total(shown)} TIR-ów na dzień</span>
        <button type="button" className="release" disabled={!changed} onClick={() => (setInboundWindows(shown), setDraft(null))}>
          Zapisz – od jutra
        </button>
        {changed && (
          <button type="button" onClick={() => setDraft(null)}>
            Cofnij
          </button>
        )}
      </div>
    </details>
  );
}
