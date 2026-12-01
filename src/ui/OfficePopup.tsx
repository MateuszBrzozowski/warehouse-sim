// Okienko biura na planie: klik w „Biuro i socjal” pokazuje kolejkę dokumentów (to samo co zakładka „Biuro”).

import { useEffect } from 'react';
import { useSelectionStore } from '../store/selectionStore';
import { OfficePanel } from './OfficePanel';

const WIDTH = 440;

export function OfficePopup() {
  const popup = useSelectionStore((s) => s.officePopup);
  const close = useSelectionStore((s) => s.closeOfficePopup);

  useEffect(() => {
    if (!popup) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [popup, close]);

  if (!popup) return null;
  const host = document.querySelector('.hall-view')?.getBoundingClientRect();
  const left = Math.max(8, Math.min(popup.x + 16, (host?.width ?? 1200) - WIDTH - 8));
  const top = Math.max(8, Math.min(popup.y - 200, (host?.height ?? 800) - 300));

  return (
    <div className="dock-popup" style={{ left, top, width: WIDTH }} role="dialog" aria-label="Biuro">
      <header className="dock-popup-head office-popup-head">
        <div>
          <div className="dock-popup-title">Biuro</div>
          <div className="dock-popup-sub">dokumenty PZ i WZ – ustaw kolejkę strzałkami</div>
        </div>
        <button type="button" className="dock-popup-close" onClick={close} title="Zamknij (Esc)">
          ×
        </button>
      </header>
      <div className="dock-popup-body">
        <OfficePanel />
      </div>
    </div>
  );
}
