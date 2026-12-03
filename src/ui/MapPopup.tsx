// Okienko przypięte do punktu hali (dok, TIR): przesuwa się razem z mapą (przewijanie, zoom,
// jadący TIR), a gracz może je odsunąć, przeciągając nagłówek. Nie przycinamy go do ekranu –
// gdy coś wystaje poza dół, wystarczy przesunąć mapę albo samo okienko (3.12, prośba gracza).

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { mapAnchor, type ScreenPoint } from '../render/mapAnchor';

/** Domyślne położenie okienka względem punktu (na prawo, lekko w górę). */
const START_OFFSET = { x: 16, y: -40 };

export function MapPopup({
  anchor,
  startOffset = START_OFFSET,
  width,
  label,
  headClassName,
  head,
  onClose,
  children,
}: {
  /** Punkt hali na ekranie (np. przez mapAnchor.toScreen) albo null, gdy chwilowo niedostępny. */
  anchor: () => ScreenPoint | null;
  /** Gdzie okienko staje względem punktu na start (px). */
  startOffset?: ScreenPoint;
  width: number;
  label: string;
  headClassName?: string;
  head: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const offset = useRef({ ...startOffset });
  const last = useRef<ScreenPoint | null>(null);
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;

  const place = () => {
    const el = box.current;
    if (!el) return;
    const p = anchorRef.current() ?? last.current;
    if (!p) return;
    // Pierwsze ustawienie: gdy po prawej od punktu się nie mieści (doki WZ przy prawej krawędzi),
    // staje po lewej. Potem już tylko jedzie z mapą albo tam, gdzie gracz je przeciągnie.
    if (!last.current) {
      const hostW = (el.offsetParent as HTMLElement | null)?.clientWidth ?? window.innerWidth;
      if (p.x + offset.current.x + width > hostW - 8) offset.current.x = -width - Math.abs(startOffset.x);
    }
    last.current = p;
    const left = Math.round(p.x + offset.current.x);
    const top = Math.round(p.y + offset.current.y);
    if (el.style.left !== `${left}px`) el.style.left = `${left}px`;
    if (el.style.top !== `${top}px`) el.style.top = `${top}px`;
  };

  useLayoutEffect(place);
  useEffect(() => mapAnchor.subscribe(place), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Przeciąganie za nagłówek (nie za przyciski w nim).
  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    const start = { x: e.clientX, y: e.clientY, ox: offset.current.x, oy: offset.current.y };
    const head = e.currentTarget;
    head.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      offset.current = { x: start.ox + ev.clientX - start.x, y: start.oy + ev.clientY - start.y };
      place();
    };
    const up = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', up);
      head.removeEventListener('lostpointercapture', up);
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
    head.addEventListener('lostpointercapture', up);
    e.preventDefault();
  };

  return (
    <div ref={box} className="dock-popup inbound-tab yard-tab" style={{ width }} role="dialog" aria-label={label}>
      <header className={`dock-popup-head is-draggable ${headClassName ?? ''}`} onPointerDown={onPointerDown} title="Przeciągnij, żeby przesunąć okienko">
        <div>{head}</div>
        <button type="button" className="dock-popup-close" onClick={onClose} title="Zamknij (Esc)">
          ×
        </button>
      </header>
      <div className="dock-popup-body">{children}</div>
    </div>
  );
}
