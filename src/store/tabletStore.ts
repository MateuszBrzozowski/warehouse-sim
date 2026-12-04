// Tablet kierownika (4.12): okno na pierwszym planie z „aplikacjami” – tu stopniowo trafiają
// rzeczy z bocznego paska. Czysto interfejsowy stan, symulacja o nim nie wie.

import { create } from 'zustand';
import { PICK_AISLES } from '../sim/wms/pickZones';

export type TabletApp = 'picking' | 'reach' | 'docks' | 'yard' | 'office' | 'inbound' | 'outbound' | 'people' | 'location' | 'sku' | 'results';
/** Sortowanie kompletatorów w tablecie: numer, wprawa (najlepsi na górze), praca (najmniej na górze). */
export type KpSort = 'id' | 'skill' | 'work';
/** Sortowanie alej: kolejność hali albo najwięcej czasu / palet / przystanków na górze. */
export type AisleSort = 'hall' | 'work' | 'pallets' | 'stops';

interface TabletStore {
  open: boolean;
  /** Ostatnio otwarta aplikacja – tablet wraca do niej po ponownym otwarciu. */
  app: TabletApp;
  /** Aleje zaznaczone w „Kompletacji” i „Wózkach RT” (wspólne, do przypisywania hurtem). Zostają po zamknięciu. */
  selectedAisles: string[];
  /** Ostatnio kliknięta aleja – początek zakresu przy Shift+klik. */
  anchorAisle: string | null;
  kpSort: KpSort;
  /** Kolejność wózków ustalona przy kliknięciu sortowania (żeby karty nie skakały). */
  kpOrder: string[];
  /** Kierunek odwrócony (drugi klik w ten sam przycisk). */
  kpFlipped: boolean;
  sortKps: (by: KpSort, order: string[], flipped: boolean) => void;
  aisleSort: AisleSort;
  /** Kolejność alej ustalona przy kliknięciu sortowania (grupy w kolejności pierwszych alej). */
  aisleOrder: string[];
  aisleFlipped: boolean;
  sortAisles: (by: AisleSort, order: string[], flipped: boolean) => void;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  openApp: (app: TabletApp) => void;
  /**
   * Klik w aleję (4.12, gracz): sam klik – tylko ona (klik w zaznaczoną ją odznacza); z Ctrl – dokłada
   * albo zdejmuje ją z zaznaczenia; z Shiftem – zakres od poprzednio klikniętej (w kolejności `visible`).
   */
  clickAisle: (aisle: string, mode: 'only' | 'toggle' | 'range', visible?: string[]) => void;
  /** Ustawia albo zdejmuje zaznaczenie wielu alej naraz (grupa). */
  markAisles: (aisles: string[], on: boolean) => void;
  setSelectedAisles: (aisles: string[]) => void;
  /** Prośba o przewinięcie listy alej do tej alei (seq rośnie, żeby ponowny klik też działał). */
  focusAisle: { aisle: string; seq: number } | null;
  /** Prośba o przewinięcie „Doków” do doku i jedno mrugnięcie (seq jak wyżej). */
  focusDock: { dockId: string; seq: number } | null;
  /** Klik w dok na mapie: otwiera „Doki” na tym doku. */
  showDock: (dockId: string) => void;
  /** Prośba o przewinięcie „Placu” do karty TIR-a i jedno mrugnięcie (seq jak wyżej). */
  focusTruck: { truckId: string; seq: number } | null;
  /** Klik w TIR-a na placu (mapa, biuro): otwiera „Plac” na jego karcie. */
  showTruck: (truckId: string) => void;
  /** Prośba o przewinięcie „Przyjęć” do dostawy i jedno mrugnięcie (seq jak wyżej). */
  focusInbound: { id: string; seq: number } | null;
  /** Odnośnik „→ Przyjęcia” z karty TIR-a: otwiera „Przyjęcia” na tej dostawie. */
  showInbound: (appointmentId: string) => void;
  /** Prośba o przewinięcie „Wysyłek” do trasy i jedno mrugnięcie (seq jak wyżej). */
  focusOutbound: { id: string; seq: number } | null;
  /** Odnośnik „→ Wysyłki” z karty TIR-a: otwiera „Wysyłki” na tej trasie. */
  showOutbound: (routeId: string) => void;
  /** Klik w aleję albo grupę na mapie: otwiera „Kompletację” (albo „Wózki RT”, gdy były otwarte) z nimi zaznaczonymi. */
  showAisles: (aisles: string[]) => void;
}

const ORDER = new Map(PICK_AISLES.map((k, i) => [k, i]));
const sorted = (keys: Iterable<string>) => [...new Set(keys)].sort((a, b) => (ORDER.get(a) ?? 0) - (ORDER.get(b) ?? 0));

export const useTabletStore = create<TabletStore>((set) => ({
  open: false,
  app: 'picking',
  selectedAisles: [],
  anchorAisle: null,
  kpSort: 'id',
  kpOrder: [],
  kpFlipped: false,
  sortKps: (kpSort, kpOrder, kpFlipped) => set({ kpSort, kpOrder, kpFlipped }),
  aisleSort: 'hall',
  aisleOrder: [],
  aisleFlipped: false,
  sortAisles: (aisleSort, aisleOrder, aisleFlipped) => set({ aisleSort, aisleOrder, aisleFlipped }),
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
  openApp: (app) => set({ app, open: true }),
  clickAisle: (aisle, mode, visible = PICK_AISLES) =>
    set((s) => {
      if (mode === 'range' && s.anchorAisle) {
        const a = Math.max(0, visible.indexOf(s.anchorAisle));
        const b = Math.max(0, visible.indexOf(aisle));
        const span = visible.slice(Math.min(a, b), Math.max(a, b) + 1);
        return { selectedAisles: sorted([...s.selectedAisles, ...span]), anchorAisle: aisle };
      }
      const on = s.selectedAisles.includes(aisle);
      if (mode === 'only') return { selectedAisles: on ? s.selectedAisles.filter((k) => k !== aisle) : [aisle], anchorAisle: aisle };
      return { selectedAisles: on ? s.selectedAisles.filter((k) => k !== aisle) : sorted([...s.selectedAisles, aisle]), anchorAisle: aisle };
    }),
  markAisles: (aisles, on) => set((s) => ({ selectedAisles: on ? sorted([...s.selectedAisles, ...aisles]) : s.selectedAisles.filter((k) => !aisles.includes(k)) })),
  setSelectedAisles: (aisles) => set({ selectedAisles: sorted(aisles), anchorAisle: null }),
  focusAisle: null,
  focusDock: null,
  focusTruck: null,
  focusInbound: null,
  focusOutbound: null,
  showOutbound: (id) => set((s) => ({ open: true, app: 'outbound', focusOutbound: { id, seq: (s.focusOutbound?.seq ?? 0) + 1 } })),
  showInbound: (id) => set((s) => ({ open: true, app: 'inbound', focusInbound: { id, seq: (s.focusInbound?.seq ?? 0) + 1 } })),
  showTruck: (truckId) => set((s) => ({ open: true, app: 'yard', focusTruck: { truckId, seq: (s.focusTruck?.seq ?? 0) + 1 } })),
  showDock: (dockId) => set((s) => ({ open: true, app: 'docks', focusDock: { dockId, seq: (s.focusDock?.seq ?? 0) + 1 } })),
  showAisles: (aisles) =>
    set((s) => ({
      open: true,
      app: s.app === 'reach' ? 'reach' : 'picking',
      selectedAisles: sorted(aisles),
      anchorAisle: aisles[0] ?? null,
      focusAisle: aisles.length ? { aisle: aisles[0], seq: (s.focusAisle?.seq ?? 0) + 1 } : null,
    })),
}));
