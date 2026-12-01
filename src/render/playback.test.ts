import { describe, expect, it } from 'vitest';
import type { Motion, MotionPhase } from '../sim/model/types';
import { MotionHistory, nextFrameTime, PLAYBACK_LAG_S, type PlaybackState } from './playback';

const clock = (displayTime: number, receivedAt: number, speed = 60) => ({ displayTime, receivedAt, speed, paused: false });

describe('nextFrameTime', () => {
  it('rysuje z opóźnieniem i nigdy dalej niż czas migawki', () => {
    const s: PlaybackState = { lastFrame: null };
    expect(nextFrameTime(s, clock(1000, 0), 0)).toBeCloseTo(1000 - PLAYBACK_LAG_S * 60);
    expect(nextFrameTime(s, clock(1000, 0), 100)).toBeCloseTo(1000 - (PLAYBACK_LAG_S - 0.1) * 60);
    // Długo bez migawki (pauza): zatrzymuje się na czasie migawki.
    expect(nextFrameTime(s, clock(1000, 0), 5000)).toBe(1000);
  });

  it('kolejne migawki dają płynny, rosnący czas', () => {
    const s: PlaybackState = { lastFrame: null };
    const a = nextFrameTime(s, clock(1000, 0), 140);
    // Migawka po 150 ms: czas gry +9 s.
    const b = nextFrameTime(s, clock(1009, 150), 150);
    expect(b).toBeGreaterThanOrEqual(a);
    expect(b - a).toBeLessThan(1);
  });

  it('migawka od razu po komendzie (ten sam czas) nie cofa obrazu', () => {
    const s: PlaybackState = { lastFrame: null };
    const a = nextFrameTime(s, clock(1000, 0), 5000);
    expect(nextFrameTime(s, clock(1000, 5000), 5000)).toBe(a);
  });

  it('nowa gra (czas migawki wcześniejszy niż ostatnia klatka) zaczyna od nowa', () => {
    const s: PlaybackState = { lastFrame: null };
    nextFrameTime(s, clock(5000, 0), 5000);
    expect(nextFrameTime(s, clock(100, 6000), 6000)).toBeLessThan(100);
  });
});

const phase = (start: number, end: number, x: number): MotionPhase =>
  ({ kind: 'wait', start, end, x, y: 0, heading: 0, forkFrom: 0, forkTo: 0 }) as MotionPhase;
const plan = (...phases: MotionPhase[]): Motion => ({ phases });

describe('MotionHistory', () => {
  it('przed początkiem nowego planu rysuje poprzedni', () => {
    const h = new MotionHistory();
    const old = plan(phase(0, 100, 1));
    const fresh = plan(phase(100, 200, 2));
    h.update('v', old);
    h.update('v', fresh);
    expect(h.planAt('v', fresh, 90)).toBe(old);
    expect(h.planAt('v', fresh, 100)).toBe(fresh);
  });

  it('ten sam plan z wstawionym postojem nie podmienia poprzedniego', () => {
    const h = new MotionHistory();
    const a = plan(phase(0, 100, 1));
    h.update('v', a);
    h.update('v', plan(phase(0, 100, 1), phase(100, 110, 1)));
    expect(h.planAt('v', a, 50)).toBe(a);
  });

  it('po końcu planu rysuje go do końca, potem postój', () => {
    const h = new MotionHistory();
    const old = plan(phase(0, 100, 1));
    h.update('v', old);
    h.update('v', null);
    expect(h.planAt('v', null, 90)).toBe(old);
    expect(h.planAt('v', null, 120)).toBeNull();
  });
});
