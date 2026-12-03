// Okienko TIR-a na planie (klik w ciężarówkę, 3.12 – prośba gracza): karta z zakładki „Plac”
// przy ciężarówce. Jedzie razem z TIR-em i z mapą; nagłówek można przeciągnąć.

import { useCallback } from 'react';
import type { Id } from '../sim/model/types';
import { truckPlate } from '../sim/plates';
import { mapAnchor } from '../render/mapAnchor';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { MapPopup } from './MapPopup';
import { TruckCard, yardItems } from './TruckCard';

const WIDTH = 380;

export function TruckPopup() {
  const popup = useSelectionStore((s) => s.truckPopup);
  return popup ? <TruckPopupFor key={popup.truckId} truckId={popup.truckId} /> : null;
}

function TruckPopupFor({ truckId }: { truckId: Id }) {
  const close = useSelectionStore((s) => s.closeTruckPopup);
  const snapshot = useSimStore((s) => s.snapshot);
  const appointments = useSimStore((s) => s.appointments);
  const routes = useSimStore((s) => s.routes);
  const anchor = useCallback(() => mapAnchor.truckPosition(truckId) ?? null, [truckId]);

  if (!snapshot) return null;
  const item = yardItems(appointments, routes).find((i) => i.id === truckId);
  const registered = item && (item.truck.registeredAt != null || !['gateQueue', 'arriving', 'gate'].includes(item.truck.stage));

  return (
    <MapPopup
      anchor={anchor}
      // Obok ciężarówki, nie na niej (TIR na parkingu ma kilkadziesiąt pikseli).
      startOffset={{ x: 60, y: -40 }}
      width={WIDTH}
      label={`TIR ${truckPlate(snapshot.seed, truckId)}`}
      headClassName={registered ? (item!.kind === 'inbound' ? 'docks-pz' : 'docks-wz') : undefined}
      onClose={close}
      head={
        <>
          <div className="dock-popup-title">TIR {truckPlate(snapshot.seed, truckId)}</div>
          <div className="dock-popup-sub">{!item ? 'odjechał' : !registered ? 'przed rejestracją – nie wiadomo jeszcze, po co przyjechał' : item.kind === 'inbound' ? 'dostawa (PZ)' : 'po trasę (WZ)'}</div>
        </>
      }
    >
      {item ? (
        <div className="appointments truck-popup-card">
          <TruckCard item={item} />
        </div>
      ) : (
        <p className="muted">Tego TIR-a nie ma już na placu.</p>
      )}
    </MapPopup>
  );
}
