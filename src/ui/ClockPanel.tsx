import { useEffect } from 'react';
import { SPEEDS } from '../sim/engine';
import { dateAt, formatClock, formatDateWithWeekday, readClock, shiftAt } from '../sim/time';
import type { Shift } from '../sim/model/types';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';
import './ClockPanel.css';

const SHIFT_LABELS: Record<Shift, string> = {
  morning: 'Zmiana I (6–14)',
  afternoon: 'Zmiana II (14–22)',
  night: 'Zmiana III (22–6)',
};

export function ClockPanel() {
  const snapshot = useSimStore((s) => s.snapshot);
  const togglePause = useSimStore((s) => s.togglePause);
  const setSpeed = useSimStore((s) => s.setSpeed);
  const setPanelTab = useSelectionStore((s) => s.setPanelTab);
  const toggleTablet = useTabletStore((s) => s.toggle);

  // Spacja = pauza, jak w większości symulatorów; 1–5 = prędkości po kolei (x1, x5, x10, x30, x60).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePause();
        return;
      }
      const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      const speed = digit ? SPEEDS[Number(digit[1]) - 1] : undefined;
      if (speed === undefined) return;
      e.preventDefault();
      setSpeed(speed);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePause, setSpeed]);

  if (!snapshot) return <div className="clock-panel">Uruchamianie symulacji…</div>;

  const { day } = readClock(snapshot.time);

  return (
    <div className="clock-panel">
      <div className="clock-readout">
        <span className="clock-day">
          Dzień {day} · {formatDateWithWeekday(dateAt(snapshot.time))}
        </span>
        <span className="clock-time">{formatClock(snapshot.time)}</span>
        <span className="clock-shift">{SHIFT_LABELS[shiftAt(snapshot.time)]}</span>
      </div>

      <div className="clock-controls">
        <button
          type="button"
          className={snapshot.paused ? 'is-paused' : undefined}
          onClick={togglePause}
          title="Spacja"
        >
          {snapshot.paused ? '▶ Wznów' : '⏸ Pauza'}
        </button>
        {SPEEDS.map((speed, i) => (
          <button
            key={speed}
            type="button"
            className={speed === snapshot.speed ? 'is-active' : undefined}
            onClick={() => setSpeed(speed)}
            title={`Klawisz ${i + 1}`}
          >
            x{speed}
          </button>
        ))}
      </div>

      <button type="button" className="clock-tablet" onClick={toggleTablet} title="Tablet kierownika (T)">
        📱 Tablet
      </button>

      <button
        type="button"
        className={`clock-balance ${snapshot.economy.balance < 0 ? 'is-negative' : ''}`}
        onClick={() => setPanelTab('results')}
        title="Saldo od przejęcia magazynu – kliknij, żeby zobaczyć wyniki dnia"
      >
        Saldo {Math.round(snapshot.economy.balance).toLocaleString('pl-PL')} zł
      </button>

      <div className="clock-debug">
        seed {snapshot.seed}{snapshot.trafficScale !== 1 ? ` · ruch ×${snapshot.trafficScale}` : ''} · krok {snapshot.stepCount}
      </div>
    </div>
  );
}
