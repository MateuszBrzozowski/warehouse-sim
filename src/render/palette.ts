// Kolory planu hali. Tło i tekst bierzemy ze zmiennych CSS (jasny/ciemny motyw),
// kolory stref są stałe i czytelne w obu motywach.

import type { AreaKind } from '../sim/model/types';

export interface Palette {
  background: string;
  floor: string;
  wall: string;
  text: string;
  muted: string;
  accent: string;
  zones: Record<string, string>;
  areas: Record<AreaKind, string>;
  dockInbound: string;
  dockOutbound: string;
}

export const ZONE_COLORS: Record<string, string> = {
  A: '#e0892b', // szybkorotujące
  B: '#3d7bd9', // standard
  C: '#b5478f', // chemia i aerozole
  PZ: '#6f86a8', // bufor przyjęć – miejsca na podłodze przed dokami
  WZ: '#c9822f', // pola odkładcze wysyłek – miejsca na podłodze przed dokami WZ
  WB: '#d9a441', // bufor wysyłkowy – pola bez bramy, między strefą A a aleją przeładunkową
  PA: '#2fae9a', // stanowiska przekazania palet (P&D) między podstrefami A
  PB: '#2fae9a', // i B – przy czołach regałów
};

export const ZONE_NAMES: Record<string, string> = {
  A: 'Strefa A – szybkorotujące',
  B: 'Strefa B – standard',
  C: 'Strefa C – chemia i aerozole',
  PZ: 'Bufor przyjęć',
  WZ: 'Pole odkładcze wysyłek',
  WB: 'Bufor wysyłkowy',
  PA: 'Przekazanie palet (P&D)',
};

export function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    background: v('--bg', '#f6f7f9'),
    floor: v('--panel', '#ffffff'),
    wall: v('--muted', '#6b7480'),
    text: v('--text', '#1d2228'),
    muted: v('--muted', '#6b7480'),
    accent: '#f2c94c',
    zones: ZONE_COLORS,
    areas: {
      inboundBuffer: '#3d7bd9',
      quarantine: '#d94a3d',
      staging: '#e0892b',
      charging: '#3fa66b',
      returns: '#8a8f98',
      office: '#8a8f98',
    },
    dockInbound: '#3d7bd9',
    dockOutbound: '#e0892b',
  };
}
