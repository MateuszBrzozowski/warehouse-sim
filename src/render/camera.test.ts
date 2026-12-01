import { describe, expect, it } from 'vitest';
import { Camera } from './camera';

describe('Camera', () => {
  it('screenToWorld odwraca worldToScreen', () => {
    const c = new Camera();
    c.x = 30;
    c.y = -12;
    c.scale = 4;
    const s = c.worldToScreen(10, 20);
    expect(c.screenToWorld(s.x, s.y)).toEqual({ x: 10, y: 20 });
  });

  it('zoom trzyma punkt pod kursorem w miejscu', () => {
    const c = new Camera();
    c.scale = 4;
    const before = c.screenToWorld(300, 200);
    c.zoomAt(300, 200, 2.5);
    expect(c.scale).toBe(10);
    const after = c.screenToWorld(300, 200);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('zoom nie wychodzi poza limity', () => {
    const c = new Camera();
    c.maxScale = 50;
    c.zoomAt(0, 0, 1000);
    expect(c.scale).toBe(50);
  });

  it('fit mieści halę w widoku i ją centruje', () => {
    const c = new Camera();
    c.fit({ x: 0, y: 0, w: 240, h: 168 }, 1000, 800, 20);
    expect(c.scale).toBeCloseTo(960 / 240);
    const center = c.worldToScreen(120, 84);
    expect(center.x).toBeCloseTo(500);
    expect(center.y).toBeCloseTo(400);
  });
});
