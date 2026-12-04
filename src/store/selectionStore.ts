// Stan zaznaczenia na planie hali i w panelu. To czysto interfejsowa rzecz,
// więc nie idzie do workera – symulacji jest obojętne, na co patrzy gracz.

import { create } from 'zustand';
import type { Id } from '../sim/model/types';
import { formatAddress, formatBayId, isLocationAddress, parseAddress } from '../sim/worldgen/address';
import { useSimStore } from './simStore';
import { useTabletStore } from './tabletStore';

export type GoToResult = 'ok' | 'invalid' | 'notFound';

/** Prośba o wycentrowanie widoku; seq rośnie, żeby ponowne „Idź do” też działało. */
export type FocusRequest = { seq: number } & ({ bayId: Id } | { x: number; y: number });

/** Prośba do kamery: pokaż całą halę albo jedź za wózkiem (seq jak wyżej). */
export type CameraRequest = { seq: number } & ({ kind: 'fit' } | { kind: 'follow'; vehicleId: Id });

interface SelectionStore {
  selectedBayId: Id | null;
  selectedLocationId: Id | null;
  selectedSkuId: Id | null;
  selectedVehicleId: Id | null;
  /** TIR (awizacja) zaznaczony na placu albo w zakładce Przyjęcia. */
  selectedAppointmentId: Id | null;
  /** Trasa wybrana w „Wysyłkach” w tablecie (klik w trasę albo odnośnik z karty jej TIR-a). */
  selectedRouteId: Id | null;
  /** Paleta, dla której gracz wybiera lokację docelową („Przenieś paletę”). */
  moveSourcePalletId: Id | null;
  /** Wózek do ręcznych przeniesień; null = najbliższy wolny. Zostaje między przeniesieniami. */
  moveVehicleId: Id | null;
  focusRequest: FocusRequest | null;
  cameraRequest: CameraRequest | null;
  /** TIR zaznaczony (klik w niego na planie albo odnośnik) – obwódka na mapie i w „Placu”. */
  selectedTruckId: Id | null;
  /** Link z karty TIR-a: dostawa – Przyjęcia, trasa – Wysyłki (obie w tablecie), przewinięcie do niej. */
  openTruckInTab: (truckId: Id) => void;
  selectBay: (bayId: Id | null) => void;
  selectLocation: (locationId: Id | null) => void;
  selectSku: (skuId: Id | null) => void;
  selectVehicle: (vehicleId: Id | null) => void;
  selectAppointment: (appointmentId: Id | null) => void;
  selectRoute: (routeId: Id | null) => void;
  focusPoint: (x: number, y: number) => void;
  /** Pokaż całą halę (reset kamery). */
  fitHall: () => void;
  /** Kamera na wózku i za nim (do przesunięcia widoku albo „Pokaż całą halę”). */
  followVehicle: (vehicleId: Id) => void;
  /** Pokaż lokację: gniazdo zaznaczone (w „Lokacji”) i na planie; naczepa (dok) – tylko widok na nią. Tabletu nie otwiera. */
  goToLocation: (locationId: Id) => void;
  startMove: (palletId: Id) => void;
  cancelMove: () => void;
  setMoveVehicle: (vehicleId: Id | null) => void;
  goToAddress: (input: string) => GoToResult;
}

export const useSelectionStore = create<SelectionStore>((set, get) => ({
  selectedBayId: null,
  selectedLocationId: null,
  selectedSkuId: null,
  selectedVehicleId: null,
  selectedAppointmentId: null,
  moveSourcePalletId: null,
  selectedRouteId: null,
  moveVehicleId: null,
  focusRequest: null,
  cameraRequest: null,
  selectedTruckId: null,

  openTruckInTab: (truckId) => {
    const isRoute = useSimStore.getState().routes.some((r) => r.id === truckId);
    // Przyjęcia i Wysyłki są w tablecie (4.12).
    if (isRoute) useTabletStore.getState().showOutbound(truckId);
    else useTabletStore.getState().showInbound(truckId);
  },

  // Klik w gniazdo na mapie: „Lokacja” w tablecie (4.12, bez bocznego paska). Ponowny klik w zaznaczone
  // gniazdo je odznacza (Lokacja wraca do stanu magazynu) – poza przenoszeniem palety, gdzie gniazdo jest celem.
  selectBay: (bayId) => {
    if (bayId && bayId === get().selectedBayId && !get().moveSourcePalletId) bayId = null;
    set({ selectedBayId: bayId, selectedLocationId: null });
    if (bayId) useTabletStore.getState().openApp('location');
  },

  selectLocation: (locationId) => set({ selectedLocationId: locationId }),

  selectSku: (skuId) => {
    set({ selectedSkuId: skuId });
    if (skuId) useTabletStore.getState().openApp('sku');
  },

  selectVehicle: (vehicleId) => set({ selectedVehicleId: vehicleId }),


  selectAppointment: (appointmentId) =>
    set({ selectedAppointmentId: appointmentId }),

  selectRoute: (routeId) => set({ selectedRouteId: routeId }),

  focusPoint: (x, y) => set({ focusRequest: { x, y, seq: (get().focusRequest?.seq ?? 0) + 1 } }),

  fitHall: () => set({ cameraRequest: { kind: 'fit', seq: (get().cameraRequest?.seq ?? 0) + 1 } }),

  followVehicle: (vehicleId) => set({ selectedVehicleId: vehicleId, cameraRequest: { kind: 'follow', vehicleId, seq: (get().cameraRequest?.seq ?? 0) + 1 } }),

  goToLocation: (locationId) => {
    if (get().goToAddress(locationId) === 'ok') return;
    const loc = useSimStore.getState().world?.locations[locationId];
    if (loc) get().focusPoint(loc.x, loc.y);
  },

  // Gniazdo docelowe wskazuje się na mapie, więc tablet się chowa; klik w gniazdo otwiera go na „Lokacji”.
  startMove: (palletId) => {
    set({ moveSourcePalletId: palletId });
    useTabletStore.getState().setOpen(false);
  },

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
    });
    return 'ok';
  },
}));
