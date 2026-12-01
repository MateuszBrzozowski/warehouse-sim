// Plan ruchu w czasie: budowanie faz i odczyt stanu w dowolnej chwili.
// Ten sam kod wywołuje silnik (dla kroku symulacji) i UI (dla każdej klatki),
// więc obraz zawsze zgadza się z symulacją.
//
// Pozycja w planie leży na torze (prawym pasie drogi – pathing/graph.ts), więc
// wózki z naprzeciwka mijają się naturalnie. `lateral` zostało na postoje odsunięte
// w bok (domyślnie 0).

import type { Motion, MotionPhase, MotionPoint, PhaseKind, SimTime } from '../model/types';
import { edgeContaining, LANE_OFFSET_M, type Graph } from '../pathing/graph';
import { REACH_TRUCK_SPEC, type EquipmentSpec } from './equipment';

/** O ile w prawo od osi drogi dwukierunkowej leży tor (m) – do rysowania pasów. */
export const MAIN_LANE_OFFSET_M = LANE_OFFSET_M;

export interface MotionSample {
  x: number;
  y: number;
  heading: number;
  forkCm: number;
  loaded: boolean;
  /** Przesunięcie w prawo od osi pasa (m) – tylko do rysowania. */
  lateral: number;
  phase: MotionPhase | null;
}

/** Punkt na rysunku: oś pasa + przesunięcie w prawo względem kierunku jazdy (y rośnie w dół planu). */
export function drawPosition(s: { x: number; y: number; heading: number; lateral?: number }): { x: number; y: number } {
  const lat = s.lateral ?? 0;
  return { x: s.x - Math.sin(s.heading) * lat, y: s.y + Math.cos(s.heading) * lat };
}

/**
 * Faza jazdy po trasie z grafu. Czas każdego odcinka = długość / prędkość pasa
 * (wolniej z ładunkiem), a na każdym zakręcie wózek zwalnia i obraca się.
 * `start` to punkt początkowy, jeśli wózek nie stoi dokładnie w pierwszym węźle.
 */
export function buildDrive(
  graph: Graph,
  path: number[],
  startTime: SimTime,
  loaded: boolean,
  forkCm: number,
  start?: { x: number; y: number },
  spec: EquipmentSpec = REACH_TRUCK_SPEC,
  startHeading?: number,
): MotionPhase | null {
  // Punkty trasy, prędkość dojazdu do punktu i czy dojazd jest po jednym torze (bez zawracania).
  const pts: { x: number; y: number; speed: number; single: boolean }[] = [];
  if (start) pts.push({ ...start, speed: 0, single: false });
  for (let i = 0; i < path.length; i++) {
    const node = graph.nodes[path[i]];
    let speed = graph.maxSpeedMps;
    let single = false;
    if (i > 0) {
      const edge = graph.adjacency[path[i - 1]].find((e) => e.to === path[i]);
      speed = edge?.speedMps ?? graph.maxSpeedMps;
      single = !!edge?.single;
    } else if (start) {
      // Start w pół krawędzi: prędkość krawędzi, na której wózek stoi (dojeżdżającej do path[0]).
      const edge = edgeInto(graph, path[0], start);
      speed = edge?.speedMps ?? graph.maxSpeedMps;
      single = !!edge?.single;
    }
    const prev = pts[pts.length - 1];
    if (prev && Math.hypot(prev.x - node.x, prev.y - node.y) < 1e-6) continue;
    pts.push({ x: node.x, y: node.y, speed, single });
  }
  if (pts.length < 2) return null;
  const lat = pts.map(() => 0);

  const factor = loaded ? spec.loadedSpeedFactor : 1;
  const points: MotionPoint[] = [{ x: pts[0].x, y: pts[0].y, t: startTime, lat: lat[0] }];
  let t = startTime;
  // Ruszanie w innym kierunku, niż wózek stoi (od regału, zawracanie): najpierw obrót w miejscu.
  // Na jednym torze nie ma miejsca na zawracanie – w przeciwną stronę wózek rusza tyłem.
  const firstHeading = headingOf(pts[0], pts[1]);
  let startTurn =
    startHeading === undefined
      ? 0
      : Math.abs(Math.atan2(Math.sin(firstHeading - startHeading), Math.cos(firstHeading - startHeading)));
  let rev = false;
  if (startTurn > REVERSAL_RAD && pts[1].single) {
    rev = true;
    startTurn = 0;
  }
  const startRev = rev;
  if (startTurn > 0.1) {
    t += spec.turnSeconds * Math.max(1, startTurn / (Math.PI / 2));
    points.push({ x: pts[0].x, y: pts[0].y, t, lat: lat[0] });
  }
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    // zakręt w punkcie a: kierunek dojazdu inny niż kierunek wyjazdu
    if (i >= 2) {
      const before = pts[i - 2];
      const angle = Math.abs(angleBetween(before, a, b));
      if (angle > REVERSAL_RAD && a.single && b.single) {
        // Zmiana kierunku na jednym torze: krótki postój i dalej w drugą stronę (przodem albo tyłem).
        rev = !rev;
        t += spec.turnSeconds / 2;
        points.push({ x: a.x, y: a.y, t, lat: lat[i - 1] });
      } else if (angle > 0.1 || (rev && !b.single)) {
        // Zjazd z jednego toru jadąc tyłem: obrót i dalej przodem.
        const wasRev = rev;
        rev = false;
        t += spec.turnSeconds * (wasRev && angle < 0.1 ? 2 : 1);
        points.push({ x: a.x, y: a.y, t, lat: lat[i - 1] });
      }
    }
    t += Math.hypot(b.x - a.x, b.y - a.y) / (b.speed * factor);
    points.push(rev ? { x: b.x, y: b.y, t, lat: lat[i], rev } : { x: b.x, y: b.y, t, lat: lat[i] });
  }

  return {
    kind: 'drive',
    start: startTime,
    end: t,
    x: points[0].x,
    y: points[0].y,
    heading: startTurn > 0.1 ? startHeading! : startRev ? firstHeading + Math.PI : firstHeading,
    forkFrom: forkCm,
    forkTo: forkCm,
    loaded,
    points,
  };
}

/**
 * Jazda po zadanych punktach, bez grafu (np. TIR na placu). Na każdym zakręcie
 * pojazd zwalnia i obraca się przez `turnSeconds`. `reverse` = jazda tyłem.
 */
export function polylineDrive(
  path: { x: number; y: number }[],
  startTime: SimTime,
  speedMps: number,
  options: { reverse?: boolean; turnSeconds?: number } = {},
): MotionPhase {
  const turnSeconds = options.turnSeconds ?? 0;
  const pts = path.filter((p, i) => i === 0 || Math.hypot(p.x - path[i - 1].x, p.y - path[i - 1].y) > 1e-6);
  const points: MotionPoint[] = [{ x: pts[0].x, y: pts[0].y, t: startTime }];
  let t = startTime;
  for (let i = 1; i < pts.length; i++) {
    if (i >= 2 && Math.abs(angleBetween(pts[i - 2], pts[i - 1], pts[i])) > 0.1 && turnSeconds > 0) {
      t += turnSeconds;
      points.push({ x: pts[i - 1].x, y: pts[i - 1].y, t });
    }
    t += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y) / speedMps;
    points.push({ x: pts[i].x, y: pts[i].y, t });
  }
  return {
    kind: 'drive',
    start: startTime,
    end: t,
    x: pts[0].x,
    y: pts[0].y,
    heading: pts.length > 1 ? headingOf(pts[0], pts[1]) : 0,
    forkFrom: 0,
    forkTo: 0,
    loaded: false,
    points,
    reverse: options.reverse || undefined,
  };
}

/** Krawędź prowadząca do węzła, na której leży punkt p. */
function edgeInto(graph: Graph, node: number, p: { x: number; y: number }) {
  for (let a = 0; a < graph.adjacency.length; a++) {
    for (const e of graph.adjacency[a]) {
      if (e.to !== node) continue;
      if (edgeContaining(graph, a, p)?.to === node) return e;
    }
  }
  return undefined;
}

function headingOf(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.atan2(b.y - a.y, b.x - a.x);
}

function angleBetween(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }): number {
  const d = headingOf(b, c) - headingOf(a, b);
  return Math.atan2(Math.sin(d), Math.cos(d));
}

/** Kąt pośredni między a i b najkrótszą drogą, k = 0…1. */
function lerpAngle(a: number, b: number, k: number): number {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * k;
}

const smooth = (k: number) => k * k * (3 - 2 * k);

/** Zmiana kierunku o więcej niż tyle (rad) to zawracanie – na jednym torze jazda tyłem. */
const REVERSAL_RAD = 2.5;

/** Faza w miejscu (skan, podnoszenie, widły, czekanie). */
export function stationaryPhase(
  kind: Exclude<PhaseKind, 'drive'>,
  start: SimTime,
  duration: number,
  at: { x: number; y: number; heading: number },
  forkFrom: number,
  forkTo: number,
  loaded: boolean,
  extra: Partial<Pick<MotionPhase, 'locationId' | 'event' | 'aisleKey' | 'lat' | 'stopIndex'>> = {},
): MotionPhase {
  return {
    kind,
    start,
    end: start + duration,
    x: at.x,
    y: at.y,
    heading: at.heading,
    forkFrom,
    forkTo,
    loaded,
    ...extra,
  };
}

/** Czas podniesienia lub opuszczenia wideł między dwiema wysokościami. */
export function forkTravelSeconds(
  fromCm: number,
  toCm: number,
  loaded: boolean,
  spec: EquipmentSpec = REACH_TRUCK_SPEC,
): number {
  const meters = Math.abs(toCm - fromCm) / 100;
  if (toCm >= fromCm) return meters / (loaded ? spec.liftLoadedMps : spec.liftEmptyMps);
  return meters / spec.lowerMps;
}

export function motionEnd(motion: Motion): SimTime {
  return motion.phases.length ? motion.phases[motion.phases.length - 1].end : 0;
}

/** Stan wózka w chwili t według planu. Przed planem – stan początkowy, po planie – końcowy. */
export function sampleMotion(motion: Motion, t: SimTime): MotionSample {
  const phases = motion.phases;
  const first = phases[0];
  if (!first) return { x: 0, y: 0, heading: 0, forkCm: 0, loaded: false, lateral: 0, phase: null };

  let phase = phases[phases.length - 1];
  let clamped = Math.min(t, phase.end);
  if (t <= first.start) {
    phase = first;
    clamped = first.start;
  } else {
    for (const p of phases) {
      if (t < p.end) {
        phase = p;
        break;
      }
    }
  }

  const progress = phase.end > phase.start ? Math.min(1, Math.max(0, (clamped - phase.start) / (phase.end - phase.start))) : 1;
  const forkCm = phase.forkFrom + (phase.forkTo - phase.forkFrom) * progress;

  if (phase.kind === 'drive' && phase.points && phase.points.length > 1) {
    const pts = phase.points;
    let i = 1;
    while (i < pts.length - 1 && pts[i].t < clamped) i++;
    const a = pts[i - 1];
    const b = pts[i];
    const k = b.t > a.t ? Math.min(1, Math.max(0, (clamped - a.t) / (b.t - a.t))) : 1;
    const lateral = (a.lat ?? 0) + ((b.lat ?? 0) - (a.lat ?? 0)) * k;
    const moving = Math.hypot(b.x - a.x, b.y - a.y) > 1e-6;
    let heading = phase.heading;
    // Kierunek przodu na odcinku kończącym się w punkcie q (tyłem = odwrotnie do ruchu).
    const facing = (from: MotionPoint, q: MotionPoint) => headingOf(from, q) + (q.rev ? Math.PI : 0);
    if (moving) {
      heading = facing(a, b);
    } else {
      // Zakręt: wózek stoi w węźle i płynnie obraca się z kierunku dojazdu na kierunek wyjazdu.
      const pi = pts.slice(0, i - 1).findLastIndex((p) => Math.hypot(p.x - a.x, p.y - a.y) > 1e-6);
      const next = pts.slice(i + 1).find((p) => Math.hypot(p.x - a.x, p.y - a.y) > 1e-6);
      const hin = pi >= 0 ? facing(pts[pi], pts[pi + 1]) : phase.heading;
      const hout = next ? facing(a, next) : hin;
      heading = lerpAngle(hin, hout, smooth(k));
    }
    // Jazda tyłem: przód patrzy przeciwnie do kierunku ruchu.
    if (phase.reverse) heading += Math.PI;
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, heading, forkCm, loaded: phase.loaded, lateral, phase };
  }

  return { x: phase.x, y: phase.y, heading: phase.heading, forkCm, loaded: phase.loaded, lateral: phase.lat ?? 0, phase };
}

/** Punkt, w którym jazda zostanie przerwana w chwili t: bieżąca pozycja i następny węzeł trasy. */
export function interruptDrive(phase: MotionPhase, t: SimTime): { x: number; y: number; next: { x: number; y: number } } | null {
  if (phase.kind !== 'drive' || !phase.points) return null;
  const pts = phase.points;
  const s = sampleMotion({ phases: [phase] }, t);
  const ahead = pts.find((p) => p.t > t + 1e-9);
  if (!ahead) return null;
  return { x: s.x, y: s.y, next: { x: ahead.x, y: ahead.y } };
}

/** Ta sama faza przesunięta w czasie o dt. */
export function shiftPhase(p: MotionPhase, dt: number): MotionPhase {
  return {
    ...p,
    start: p.start + dt,
    end: p.end + dt,
    points: p.points?.map((q) => ({ ...q, t: q.t + dt })),
  };
}

/**
 * Wstawia do planu postój o długości `duration` w chwili t (w trakcie jazdy dzieli ją
 * na dwie części), a wszystko, co było dalej, przesuwa o ten czas. Zwraca nowy plan;
 * fazy przed chwilą t zostają nietknięte (także ich indeksy).
 */
export function insertWait(
  plan: MotionPhase[],
  t: SimTime,
  duration: number,
  extra: Pick<MotionPhase, 'aisleKey' | 'lat' | 'waitFor'> = {},
): MotionPhase[] {
  const pi = plan.findIndex((p) => t < p.end || (t === p.start && p.start === p.end));
  if (pi < 0 || duration <= 0) return plan;
  const p = plan[pi];
  const out = plan.slice(0, pi);
  const at = Math.max(t, p.start);

  if (p.kind === 'drive' && p.points && at > p.start) {
    const s = sampleMotion({ phases: [p] }, at);
    // Postój może być odsunięty w bok (extra.lat): jazda płynnie zjeżdża tam i wraca na pas.
    const lat = extra.lat ?? s.lateral;
    const cut: MotionPoint = { x: s.x, y: s.y, t: at, lat };
    if (p.points.find((q) => q.t >= at)?.rev) cut.rev = true;
    const before = [...p.points.filter((q) => q.t < at), cut];
    const after = [{ ...cut, t: at + duration }, ...p.points.filter((q) => q.t > at).map((q) => ({ ...q, t: q.t + duration }))];
    out.push({ ...p, end: at, points: before, event: undefined });
    out.push(stationaryPhase('wait', at, duration, { x: s.x, y: s.y, heading: s.heading }, p.forkTo, p.forkTo, p.loaded, { ...extra, lat }));
    out.push({ ...p, start: at + duration, end: p.end + duration, x: s.x, y: s.y, heading: s.heading, points: after });
  } else {
    const s = sampleMotion({ phases: [p] }, p.start);
    out.push(stationaryPhase('wait', p.start, duration, { x: s.x, y: s.y, heading: s.heading }, p.forkFrom, p.forkFrom, p.loaded, { ...extra, lat: s.lateral }));
    out.push(shiftPhase(p, duration));
  }
  for (const rest of plan.slice(pi + 1)) out.push(shiftPhase(rest, duration));
  return out;
}

/**
 * Plan obcięty w chwili t: fazy skończone przed t bez zmian, faza trwająca w t
 * kończy się w t (jazda w miejscu, w którym wózek wtedy jest). Do doklejenia nowego
 * planu od t – przeszłość (i to, co UI mogło już narysować) zostaje nietknięta.
 */
export function truncatePlan(plan: MotionPhase[], t: SimTime): MotionPhase[] {
  const out: MotionPhase[] = [];
  for (const p of plan) {
    if (p.end <= t) {
      out.push(p);
      continue;
    }
    if (p.start >= t) break;
    const s = sampleMotion({ phases: [p] }, t);
    if (p.kind === 'drive' && p.points) {
      const end: MotionPoint = { x: s.x, y: s.y, t, lat: s.lateral };
      if (p.points.find((q) => q.t >= t)?.rev) end.rev = true;
      out.push({ ...p, end: t, points: [...p.points.filter((q) => q.t < t), end], event: undefined });
    } else {
      out.push({ ...p, end: t, forkTo: s.forkCm, event: undefined });
    }
    break;
  }
  return out;
}

/** Zmienia koniec fazy czekania i przesuwa o tyle samo wszystko, co było po niej. */
export function retimeWait(plan: MotionPhase[], index: number, newEnd: SimTime): MotionPhase[] {
  const p = plan[index];
  const delta = newEnd - p.end;
  if (p.kind !== 'wait' || Math.abs(delta) < 1e-9) return plan;
  return [
    ...plan.slice(0, index),
    { ...p, end: Math.max(p.start, newEnd) },
    ...plan.slice(index + 1).map((q) => shiftPhase(q, delta)),
  ];
}
