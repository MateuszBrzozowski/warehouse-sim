// Tablet kierownika (4.12, pomysł gracza): wyskakuje na pierwszy plan z animacją, mapa pod
// nim ciemnieje. W środku „aplikacje” z paskiem ikon po lewej. Gra leci dalej – pauza na zegarze.
// Tablet jest zawsze w drzewie (klasa is-open), żeby animacja działała w obie strony.

import { useEffect, useState } from 'react';
import { SPEEDS } from '../sim/engine';
import { useSimStore } from '../store/simStore';
import { type TabletApp, useTabletStore } from '../store/tabletStore';
import { DocksPanel } from './DocksPanel';
import { InboundApp } from './InboundApp';
import { LocationApp, SkuApp } from './LocationApp';
import { OfficePanel } from './OfficePanel';
import { OutboundApp } from './OutboundApp';
import { PeopleApp } from './PeopleApp';
import { PickingApp } from './PickingApp';
import { ReachApp } from './ReachApp';
import { ResultsApp } from './ResultsApp';
import { YardApp } from './YardApp';
// Wspólne klasy kart, list i siatki gniazd (dawny boczny pasek) – część aplikacji z nich korzysta.
import './LocationPanel.css';
import './Tablet.css';

const APPS: { id: TabletApp; icon: string; label: string }[] = [
  { id: 'picking', icon: '📦', label: 'Kompletacja' },
  { id: 'reach', icon: '🏗️', label: 'Wózki RT' },
  { id: 'docks', icon: '🚚', label: 'Doki' },
  { id: 'yard', icon: '🅿️', label: 'Plac' },
  { id: 'inbound', icon: '📥', label: 'Przyjęcia' },
  { id: 'outbound', icon: '📤', label: 'Wysyłki' },
  { id: 'office', icon: '📄', label: 'Biuro' },
  { id: 'people', icon: '👷', label: 'Ludzie' },
  { id: 'location', icon: '🔲', label: 'Lokacja' },
  { id: 'sku', icon: '🏷️', label: 'Towar' },
  { id: 'results', icon: '📊', label: 'Wyniki' },
];

export function Tablet() {
  const open = useTabletStore((s) => s.open);
  const app = useTabletStore((s) => s.app);
  const setOpen = useTabletStore((s) => s.setOpen);
  const toggle = useTabletStore((s) => s.toggle);
  const openApp = useTabletStore((s) => s.openApp);
  // Treść liczy się tylko przy otwartym tablecie (i chwilę po zamknięciu – na animację).
  const [shown, setShown] = useState(open);
  const setSpeed = useSimStore((s) => s.setSpeed);
  useEffect(() => {
    if (open) {
      setShown(true);
      // Otwarcie tabletu zawsze zwalnia czas do x1 (4.12, gracz) – decyzje podejmuje się spokojnie.
      setSpeed(SPEEDS[0]);
      return;
    }
    const t = window.setTimeout(() => setShown(false), 350);
    return () => window.clearTimeout(t);
  }, [open, setSpeed]);

  // T – otwórz/zamknij, Esc – zamknij (poza polami do pisania).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.code === 'KeyT') {
        e.preventDefault();
        toggle();
      } else if (e.code === 'Escape' && useTabletStore.getState().open) {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle, setOpen]);

  const current = APPS.find((a) => a.id === app) ?? APPS[0];

  return (
    <div className={`tablet-layer${open ? ' is-open' : ''}`} aria-hidden={!open} onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="tablet" role="dialog" aria-label="Tablet kierownika">
        <span className="tablet-camera" />
        <div className="tablet-screen">
          <nav className="tablet-apps">
            {APPS.map((a) => (
              <button key={a.id} type="button" className={a.id === app ? 'is-active' : undefined} onClick={() => openApp(a.id)} title={a.label}>
                <span className="icon">{a.icon}</span>
                <small>{a.label}</small>
              </button>
            ))}
          </nav>
          <section className="tablet-app">
            <header className="tablet-app-header">
              <strong>{current.label}</strong>
            </header>
            <div className="tablet-app-body">
              {(open || shown) && app === 'picking' && <PickingApp />}
              {(open || shown) && app === 'reach' && <ReachApp />}
              {(open || shown) && app === 'yard' && <YardApp />}
              {(open || shown) && app === 'inbound' && <InboundApp />}
              {(open || shown) && app === 'outbound' && <OutboundApp />}
              {(open || shown) && app === 'office' && <OfficePanel board />}
              {(open || shown) && app === 'people' && <PeopleApp />}
              {(open || shown) && app === 'location' && <LocationApp />}
              {(open || shown) && app === 'sku' && <SkuApp />}
              {(open || shown) && app === 'results' && <ResultsApp />}
              {(open || shown) && app === 'docks' && (
                // Klasy zakładki „Plac” – karty doków wyglądają tak samo jak w pasku.
                <div className="inbound-tab yard-tab docks-app">
                  <DocksPanel board />
                </div>
              )}
            </div>
          </section>
        </div>
        <button type="button" className="tablet-home" onClick={() => setOpen(false)} title="Zamknij tablet (Esc)" />
      </div>
    </div>
  );
}
