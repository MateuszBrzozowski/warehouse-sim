// Okienka przypięte do mapy (dok, TIR): renderer co klatkę podaje, gdzie na ekranie leży punkt
// hali, a okienka same przestawiają swoją pozycję (bez przerysowania Reacta).

export interface ScreenPoint {
  x: number;
  y: number;
}

interface MapView {
  worldToScreen(x: number, y: number): ScreenPoint;
  /** Bieżąca pozycja TIR-a na planie (środek), gdy jest na mapie. */
  truckPosition(id: string): ScreenPoint | undefined;
}

let view: MapView | null = null;
const listeners = new Set<() => void>();

export const mapAnchor = {
  setView(v: MapView | null): void {
    view = v;
    for (const l of listeners) l();
  },
  /** Renderer: kamera albo pojazdy mogły się przesunąć. */
  frame(): void {
    for (const l of listeners) l();
  },
  subscribe(cb: () => void): () => void {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
  toScreen(x: number, y: number): ScreenPoint | null {
    return view ? view.worldToScreen(x, y) : null;
  },
  truckPosition(id: string): ScreenPoint | undefined {
    return view?.truckPosition(id);
  },
};
