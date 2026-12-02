import { useEffect } from 'react';
import { SPEEDS } from '../sim/engine';
import { dateAt, formatClock, formatDateWithWeekday, readClock, shiftAt } from '../sim/time';
import type { Shift } from '../sim/model/types';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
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

  // Spacja = pauza, jak w większości symulatorów.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      togglePause();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePause]);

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
        {SPEEDS.map((speed) => (
          <button
            key={speed}
            type="button"
            className={speed === snapshot.speed ? 'is-active' : undefined}
            onClick={() => setSpeed(speed)}
          >
            x{speed}
          </button>
        ))}
      </div>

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
