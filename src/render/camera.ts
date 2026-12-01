// Kamera planu hali: przekształcenie metry ↔ piksele ekranu (CSS px).
// ekran = świat * scale + (x, y). Bez zależności od PixiJS, żeby dało się ją testować.

import type { Rect } from '../sim/model/types';

export class Camera {
  x = 0;
  y = 0;
  scale = 1; // piksele na metr
  minScale = 0.5;
  maxScale = 120;

  worldToScreen(wx: number, wy: number): { x: number; y: number } {
    return { x: wx * this.scale + this.x, y: wy * this.scale + this.y };
  }

  screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return { x: (sx - this.x) / this.scale, y: (sy - this.y) / this.scale };
  }

  /** Przybliża o factor, trzymając punkt pod kursorem w miejscu. */
  zoomAt(sx: number, sy: number, factor: number): void {
    const next = clamp(this.scale * factor, this.minScale, this.maxScale);
    const k = next / this.scale;
    this.x = sx - (sx - this.x) * k;
    this.y = sy - (sy - this.y) * k;
    this.scale = next;
  }

  pan(dx: number, dy: number): void {
    this.x += dx;
    this.y += dy;
  }

  /** Dopasowuje prostokąt świata do widoku z marginesem w pikselach. Zwraca użytą skalę. */
  fit(r: Rect, viewW: number, viewH: number, marginPx = 24): number {
    const scale = Math.min((viewW - 2 * marginPx) / r.w, (viewH - 2 * marginPx) / r.h);
    this.scale = Math.max(scale, 0.01);
    this.x = (viewW - r.w * this.scale) / 2 - r.x * this.scale;
    this.y = (viewH - r.h * this.scale) / 2 - r.y * this.scale;
    return this.scale;
  }

  /** Ustawia punkt świata na środku widoku, opcjonalnie ze zmianą skali. */
  centerOn(wx: number, wy: number, viewW: number, viewH: number, scale = this.scale): void {
    this.scale = clamp(scale, this.minScale, this.maxScale);
    this.x = viewW / 2 - wx * this.scale;
    this.y = viewH / 2 - wy * this.scale;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
