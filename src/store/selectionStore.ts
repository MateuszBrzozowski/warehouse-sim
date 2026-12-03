// Stan zaznaczenia na planie hali i w panelu. To czysto interfejsowa rzecz,
// więc nie idzie do workera – symulacji jest obojętne, na co patrzy gracz.

import { create } from 'zustand';
import type { Id } from '../sim/model/types';
import { formatAddress, formatBayId, isLocationAddress, parseAddress } from '../sim/worldgen/address';
import { useSimStore } from './simStore';

export type GoToResult = 'ok' | 'invalid' | 'notFound';
export type PanelTab = 'location' | 'sku' | 'yard' | 'reach' | 'pickers' | 'office' | 'inbound' | 'outbound' | 'people' | 'results';

/** Prośba o wycentrowanie widoku; seq rośnie, żeby ponowne „Idź do” też działało. */
export type FocusRequest = { seq: number } & ({ bayId: Id } | { x: number; y: number });

/** Prośba do kamery: pokaż całą halę albo jedź za wózkiem (seq jak wyżej). */
export type CameraRequest = { seq: number } & ({ kind: 'fit' } | { kind: 'follow'; vehicleId: Id });

interface SelectionStore {
  panelTab: PanelTab;
  /** Okienko doku na planie (klik w dok) – przypięte do doku, przesuwa się z mapą. */
  dockPopup: { dockId: Id } | null;
  openDockPopup: (dockId: Id) => void;
  closeDockPopup: () => void;
  /** Okienko TIR-a na planie (klik w ciężarówkę) – karta z zakładki „Plac”, jedzie razem z TIR-em. */
  truckPopup: { truckId: Id } | null;
  openTruckPopup: (truckId: Id) => void;
  closeTruckPopup: () => void;
  /** Okienko biura na planie (klik w „Biuro i socjal”). */
  officePopup: { x: number; y: number } | null;
  openOfficePopup: (x: number, y: number) => void;
  closeOfficePopup: () => void;
  selectedBayId: Id | null;
  selectedLocationId: Id | null;
  selectedSkuId: Id | null;
  selectedVehicleId: Id | null;
  /** Podstrefa kompletacji kliknięta na planie (okienko: kto tam pracuje). */
  selectedSubzone: string | null;
  /** TIR (awizacja) zaznaczony na placu albo w zakładce Przyjęcia. */
  selectedAppointmentId: Id | null;
  /** Trasa rozwinięta w zakładce Wysyłki (klik w trasę albo w jej TIR-a na placu). */
  selectedRouteId: Id | null;
  /** Paleta, dla której gracz wybiera lokację docelową („Przenieś paletę”). */
  moveSourcePalletId: Id | null;
  /** Wózek do ręcznych przeniesień; null = najbliższy wolny. Zostaje między przeniesieniami. */
  moveVehicleId: Id | null;
  focusRequest: FocusRequest | null;
  cameraRequest: CameraRequest | null;
  /** TIR zaznaczony na placu (zakładka Plac) – klik w niego na planie. */
  selectedTruckId: Id | null;
  /** Prośba o przewinięcie panelu do elementu o tym id (seq jak wyżej). */
  scrollRequest: { elementId: string; seq: number } | null;
  /** Klik w TIR-a na planie: zakładka Plac, przewinięcie do jego karty. */
  showTruckOnYard: (truckId: Id) => void;
  /** Link z karty TIR-a: dostawa – Przyjęcia, trasa – Wysyłki, przewinięcie do niej. */
  openTruckInTab: (truckId: Id) => void;
  setPanelTab: (tab: PanelTab) => void;
  selectBay: (bayId: Id | null) => void;
  selectLocation: (locationId: Id | null) => void;
  selectSku: (skuId: Id | null) => void;
  selectVehicle: (vehicleId: Id | null) => void;
  selectSubzone: (subzone: string | null) => void;
  selectAppointment: (appointmentId: Id | null) => void;
  selectRoute: (routeId: Id | null) => void;
  focusPoint: (x: number, y: number) => void;
  /** Pokaż całą halę (reset kamery). */
  fitHall: () => void;
  /** Kamera na wózku i za nim (do przesunięcia widoku albo „Pokaż całą halę”). */
  followVehicle: (vehicleId: Id) => void;
  /** Pokaż lokację: gniazdo w panelu i na planie; naczepa (dok) – tylko widok na nią. */
  goToLocation: (locationId: Id) => void;
  startMove: (palletId: Id) => void;
  cancelMove: () => void;
  setMoveVehicle: (vehicleId: Id | null) => void;
  goToAddress: (input: string) => GoToResult;
}

export const useSelectionStore = create<SelectionStore>((set, get) => ({
  panelTab: 'location',
  dockPopup: null,
  openDockPopup: (dockId) => set({ dockPopup: { dockId }, officePopup: null, truckPopup: null }),
  closeDockPopup: () => set({ dockPopup: null }),
  truckPopup: null,
  openTruckPopup: (truckId) => set({ truckPopup: { truckId }, selectedTruckId: truckId, dockPopup: null, officePopup: null }),
  closeTruckPopup: () => set({ truckPopup: null }),
  officePopup: null,
  openOfficePopup: (x, y) => set({ officePopup: { x, y }, dockPopup: null, truckPopup: null }),
  closeOfficePopup: () => set({ officePopup: null }),
  selectedBayId: null,
  selectedLocationId: null,
  selectedSkuId: null,
  selectedVehicleId: null,
  selectedSubzone: null,
  selectedAppointmentId: null,
  moveSourcePalletId: null,
  selectedRouteId: null,
  moveVehicleId: null,
  focusRequest: null,
  cameraRequest: null,
  selectedTruckId: null,
  scrollRequest: null,

  showTruckOnYard: (truckId) =>
    set({ panelTab: 'yard', selectedTruckId: truckId, scrollRequest: { elementId: `yard-${truckId}`, seq: (get().scrollRequest?.seq ?? 0) + 1 } }),

  openTruckInTab: (truckId) => {
    const isRoute = useSimStore.getState().routes.some((r) => r.id === truckId);
    const seq = (get().scrollRequest?.seq ?? 0) + 1;
    if (isRoute) set({ selectedRouteId: truckId, panelTab: 'outbound', scrollRequest: { elementId: `route-${truckId}`, seq } });
    else set({ selectedAppointmentId: truckId, panelTab: 'inbound', scrollRequest: { elementId: `appt-${truckId}`, seq } });
  },

  setPanelTab: (tab) => set({ panelTab: tab }),

  selectBay: (bayId) => set({ selectedBayId: bayId, selectedLocationId: null, panelTab: 'location' }),

  selectLocation: (locationId) => set({ selectedLocationId: locationId }),

  selectSku: (skuId) => set({ selectedSkuId: skuId, panelTab: 'sku' }),

  selectVehicle: (vehicleId) => set({ selectedVehicleId: vehicleId }),

  selectSubzone: (subzone) => set({ selectedSubzone: subzone }),

  selectAppointment: (appointmentId) =>
    set(appointmentId ? { selectedAppointmentId: appointmentId, panelTab: 'inbound' } : { selectedAppointmentId: null }),

  selectRoute: (routeId) => set(routeId ? { selectedRouteId: routeId, panelTab: 'outbound' } : { selectedRouteId: null }),

  focusPoint: (x, y) => set({ focusRequest: { x, y, seq: (get().focusRequest?.seq ?? 0) + 1 } }),

  fitHall: () => set({ cameraRequest: { kind: 'fit', seq: (get().cameraRequest?.seq ?? 0) + 1 } }),

  followVehicle: (vehicleId) => set({ selectedVehicleId: vehicleId, cameraRequest: { kind: 'follow', vehicleId, seq: (get().cameraRequest?.seq ?? 0) + 1 } }),

  goToLocation: (locationId) => {
    if (get().goToAddress(locationId) === 'ok') return;
    const loc = useSimStore.getState().world?.locations[locationId];
    if (loc) get().focusPoint(loc.x, loc.y);
  },

  startMove: (palletId) => set({ moveSourcePalletId: palletId, panelTab: 'location' }),

  cancelMove: () => set({ moveSourcePalletId: null }),

  setMoveVehicle: (vehicleId) => set({ moveVehicleId: vehicleId }),

  goToAddress: (input) => {
    const addr = parseAddress(input);
    if (!addr) return 'invalid';

    const world = useSimStore.getState().world;
    const bayId = formatBayId(addr);
    if (!world?.layout.bays[bayId]) return 'notFound';

    let locationId: Id | null = null;
    if (isLocationAddress(addr)) {
      locationId = formatAddress(addr);
      if (!world.locations[locationId]) return 'notFound';
    }

    const seq = (get().focusRequest?.seq ?? 0) + 1;
    set({
      selectedBayId: bayId,
      selectedLocationId: locationId,
      focusRequest: { bayId, seq },
      panelTab: 'location',
    });
    return 'ok';
  },
}));
