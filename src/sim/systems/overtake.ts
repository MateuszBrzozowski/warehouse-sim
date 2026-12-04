// Omijanie stojącego wózka lewym pasem (przepisy ruchu, punkt 3 w docs/DESIGN.md).
//
// Wózek, który od OVERTAKE_AFTER_S czeka za stojącym (pracuje albo czeka na wjazd do
// alei, do której omijający nie jedzie), zjeżdża na lewy pas tuż przed nim, jedzie nim
// pod prąd na wprost (także przez skrzyżowania) i wraca na swój pas tuż za ostatnim
// omijanym – najwyżej dwoma. Cały manewr to jedna grupa odcinków: lewy pas od zjazdu do
// powrotu i miejsce powrotu na własnym pasie. Zajmujemy ją od razu, w całości albo
// wcale – jadący z naprzeciwka staje przed zajętym odcinkiem, a omijany, który ruszy,
// czeka przed miejscem powrotu. Tylko drogi dwukierunkowe (aleje robocze mają jeden tor).

import type { Equipment, MotionPhase, MotionPoint, WorldState } from '../model/types';
import { buildDrive, sampleMotion, shiftPhase } from '../movement/motion';
import { specFor } from '../movement/equipment';
import { LANE_OFFSET_M, nodeAtPoint, type Graph } from '../pathing/graph';
import { cellsAt, cellsOnPhase, JUNCTION_APPROACH_M, locate, type CellId, type CellNet } from '../traffic/cells';
import { seize, type TrafficState } from '../traffic/claims';
import { COMMIT_S, isHighWork, planGroups, waitsFor } from '../traffic/traffic';

/** Po tylu sekundach czekania za stojącym wózek go omija. */
export const OVERTAKE_AFTER_S = 3;
/** Najwięcej stojących wózków omijanych jednym manewrem. */
export const MAX_OVERTAKEN = 2;
/** Na jakiej długości wózek zjeżdża na lewy pas i z niego wraca (m). */
const LANE_CHANGE_M = 2.5;
/** Środek omijającego wraca na swój pas co najmniej tyle przed środkiem ostatniego omijanego (m). */
const CLEAR_AHEAD_M = 3.5;
/** Kolejny stojący jest „w tej samej grupie”, gdy stoi najwyżej tyle przed poprzednim (środek–środek, m). */
const CHAIN_GAP_M = 5;
/** Stojący, za którym się czeka, stoi najwyżej tyle przed czekającym (środek–środek, m). */
const BLOCKER_GAP_M = 6;
/** Najdalej tyle za ostatnim omijanym wózek wraca na swój pas (m) – dalej pod prąd nie jedzie. */
const MAX_RETURN_M = 7;
/** Prędkość podczas manewru (m/s, bez ładunku). */
const OVERTAKE_SPEED_MPS = 1.8;
/** Praca omijanego musi potrwać jeszcze co najmniej tyle (s) – krótszej nie warto omijać. */
const MIN_STANDING_S = 3;

const EPS = 1e-6;

/** Gracz może wyłączyć omijanie; brak ustawienia = włączone. */
export function overtakingEnabled(world: WorldState): boolean {
  return world.overtaking !== false;
}

export function setOvertaking(world: WorldState, enabled: boolean): void {
  world.overtaking = enabled;
}

/** Wózek jest w trakcie manewru omijania (albo zaraz go zacznie) – nie przerywamy mu planu. */
export function inOvertake(eq: Equipment, t: number): boolean {
  const phases = eq.motion?.phases ?? [];
  for (let i = eq.motionIndex; i < phases.length; i++) {
    if (phases[i].overtakeCells && phases[i].end > t) return true;
  }
  return false;
}

/** Jeden krok: każdy wózek czekający za stojącym próbuje go ominąć. */
export function tryOvertakes(world: WorldState, graph: Graph, net: CellNet, fleet: Equipment[]): void {
  if (!overtakingEnabled(world) || !world.traffic) return;
  for (const eq of fleet) overtake(world, graph, net, world.traffic, eq, fleet);
}

interface OnTrack {
  eq: Equipment;
  s: number;
}

function overtake(world: WorldState, graph: Graph, net: CellNet, st: TrafficState, eq: Equipment, fleet: Equipment[]): boolean {
  const now = world.time;
  const phases = eq.motion?.phases;
  if (!phases) return false;
  const i = eq.motionIndex;
  const cur = phases[i];
  // Czeka od co najmniej OVERTAKE_AFTER_S i będzie czekał do chwili przesądzonej.
  if (!cur || cur.kind !== 'wait') return false;
  // Czekanie to ciąg krótkich postojów jeden za drugim – liczymy od pierwszego.
  let since = cur.start;
  // Wystarczy dojść do OVERTAKE_AFTER_S wstecz – dalej nie trzeba (długie czekanie = długi ciąg).
  for (let b = i - 1; b >= 0 && since > now - OVERTAKE_AFTER_S && phases[b].kind === 'wait' && Math.abs(phases[b].end - since) < 1e-6; b--) since = phases[b].start;
  if (since > now - OVERTAKE_AFTER_S) return false;
  let d = i;
  while (phases[d]?.kind === 'wait') d++;
  const drive = phases[d];
  // Stoi co najmniej do chwili przesądzonej – manewr zaczyna się od niej.
  if (!drive || drive.kind !== 'drive' || !drive.points || drive.points.length < 2 || drive.overtakeCells || drive.start < now + COMMIT_S - 1e-6) return false;

  // Kierunek jazdy i własny tor.
  const p0 = drive.points[0];
  const ahead = drive.points.find((q) => Math.hypot(q.x - p0.x, q.y - p0.y) > 1e-3);
  if (!ahead) return false;
  const L = Math.hypot(ahead.x - p0.x, ahead.y - p0.y);
  const dx = (ahead.x - p0.x) / L;
  const dy = (ahead.y - p0.y) / L;
  const own = locate(net, p0.x, p0.y, dx, dy);
  if (!own || own.track.dx * dx + own.track.dy * dy < 0.99) return false;
  const T = own.track;
  // Lewy pas: tor tej samej drogi w przeciwną stronę, 2 × LANE_OFFSET_M w lewo (lewa strona (dx, dy) to (dy, -dx)).
  const W2 = 2 * LANE_OFFSET_M;
  const lx = dy;
  const ly = -dx;
  const onLeft = (s: number) => {
    const o = graph.nodes[T.nodes[0]];
    const x = o.x + T.dx * s + lx * W2;
    const y = o.y + T.dy * s + ly * W2;
    const hit = locate(net, x, y, -dx, -dy);
    return !!hit && hit.track.dx * dx + hit.track.dy * dy < -0.99;
  };
  const pos = (s: number, left: boolean) => {
    const o = graph.nodes[T.nodes[0]];
    return { x: o.x + T.dx * s + (left ? lx * W2 : 0), y: o.y + T.dy * s + (left ? ly * W2 : 0) };
  };
  const along = (x: number, y: number): number | null => {
    const o = graph.nodes[T.nodes[0]];
    const perp = Math.abs((x - o.x) * T.dy - (y - o.y) * T.dx);
    return perp > 0.05 ? null : (x - o.x) * T.dx + (y - o.y) * T.dy;
  };
  const sA = own.s;

  // Na kogo czeka: dokładnie jeden wózek, stojący tuż przed nim na tym samym torze.
  const blockers = waitsFor(st, eq.id);
  if (blockers.length !== 1) return false;
  const others: OnTrack[] = [];
  for (const o of fleet) {
    if (o === eq) continue;
    const p = o.motion ? sampleMotion(o.motion, now) : o;
    const s = along(p.x, p.y);
    if (s !== null && s > sA + EPS && s <= T.length + EPS) others.push({ eq: o, s });
  }
  others.sort((a, b) => a.s - b.s);
  const first = others[0];
  if (!first || first.eq.id !== blockers[0] || first.s - sA > BLOCKER_GAP_M) return false;
  const targetAisles = aislesOnDrive(net, drive);
  if (!standing(first.eq, now, targetAisles)) return false;
  const passed = [first];
  for (const o of others.slice(1)) {
    if (passed.length >= MAX_OVERTAKEN || o.s - passed[passed.length - 1].s > CHAIN_GAP_M) break;
    if (!standing(o.eq, now, targetAisles)) return false; // za nim nie ma gdzie wrócić
    passed.push(o);
  }
  const sLast = passed[passed.length - 1].s;

  // Miejsce powrotu: CLEAR_AHEAD_M przed ostatnim omijanym, za odcinkami, które omijani
  // trzymają. Odcinki własnego pasa od pierwszego wolnego do miejsca powrotu – wolne –
  // należą do manewru. Powrót w kratce albo w strefie dojazdu do niej: manewr bierze też
  // kratki i odcinek toru za nimi, żeby postój przed skrzyżowaniem nie wypadł w trakcie powrotu.
  const passedIds = new Set(passed.map((p) => p.eq.id));
  const segs = net.segs[T.id];
  let j = segs.findIndex((seg) => sLast < seg.to - 1e-9);
  if (j < 0) return false;
  while (j < segs.length && passedIds.has(st.holder[segs[j].cell])) j++;
  if (j >= segs.length) return false;
  const sR = Math.max(sLast + CLEAR_AHEAD_M, segs[j].from + 0.3);
  if (sR - sLast > MAX_RETURN_M || sR > T.length - 0.3) return false;
  const kind = (n: number) => net.cells.get(segs[n]?.cell ?? '')?.kind;
  const back: CellId[] = [];
  let r = j;
  while (r < segs.length && segs[r].to <= sR + 1e-9) r++;
  if (r >= segs.length) return false;
  let last = r;
  const inApproach = kind(r) === 'lane' && kind(r + 1) === 'junction' && sR >= segs[r].to - JUNCTION_APPROACH_M - 0.3;
  if (kind(r) === 'junction' || inApproach) {
    last = r + 1;
    while (kind(last) === 'junction') last++;
    if (kind(last) !== 'lane') return false;
  }
  for (let n = j; n <= last; n++) {
    if (kind(n) === 'end') return false;
    const h = st.holder[segs[n].cell];
    if (h !== undefined && h !== eq.id) return false;
    back.push(segs[n].cell);
  }
  const sOut = sA + LANE_CHANGE_M;
  const sIn = sR - LANE_CHANGE_M;
  if (sIn < sOut + 0.5) return false;
  // Lewy pas istnieje na całym odcinku manewru (droga dwukierunkowa, bez ślepego końca po drodze).
  for (let s = sOut; s <= sIn + EPS; s += 0.25) if (!onLeft(Math.min(s, sIn))) return false;

  // Dotychczasowa trasa musi iść prosto własnym torem co najmniej do miejsca powrotu.
  let k = 0;
  while (k < drive.points.length) {
    const q = drive.points[k];
    const s = along(q.x, q.y);
    if (s === null) return false;
    if (s > sR + 0.01) break;
    k++;
  }
  if (k >= drive.points.length) return false;
  const rest: number[] = [];
  for (const q of drive.points.slice(k)) {
    const n = nodeAtPoint(graph, q.x, q.y);
    if (n === undefined) return false;
    if (rest[rest.length - 1] !== n) rest.push(n);
  }
  const restPath = rest;

  // Manewr: zjazd na lewy pas, jazda nim prosto, powrót.
  const spec = specFor(eq.type);
  const speed = OVERTAKE_SPEED_MPS * (drive.loaded ? spec.loadedSpeedFactor : 1);
  const start = now + COMMIT_S;
  const route = [pos(sA, false), pos(sOut, true), pos(sIn, true), pos(sR, false)];
  const points: MotionPoint[] = [{ ...route[0], t: start }];
  let t = start;
  for (let n = 1; n < route.length; n++) {
    t += Math.hypot(route[n].x - route[n - 1].x, route[n].y - route[n - 1].y) / speed;
    points.push({ ...route[n], t });
  }
  const ov: MotionPhase = {
    kind: 'drive',
    start,
    end: t,
    x: route[0].x,
    y: route[0].y,
    heading: Math.atan2(route[1].y - route[0].y, route[1].x - route[0].x),
    forkFrom: drive.forkFrom,
    forkTo: drive.forkFrom,
    loaded: drive.loaded,
    points,
    overtakeCells: back,
  };
  const cont = buildDrive(graph, restPath, t, drive.loaded, drive.forkFrom, route[3], spec, Math.atan2(dy, dx));
  if (!cont) return false;
  cont.event = drive.event;
  cont.locationId = drive.locationId;
  // Manewr przez cudzy odcinek (np. stojący na lewym pasie) – nie zaczynamy.
  if (cellsOnPhase(net, ov).some((v) => st.holder[v.cell] !== undefined && st.holder[v.cell] !== eq.id)) return false;

  const shift = cont.end - drive.end;
  const next: MotionPhase[] = [...phases.slice(0, i), { ...cur, end: start }, ov, cont, ...phases.slice(d + 1).map((p) => shiftPhase(p, shift))];
  const old = eq.motion;
  eq.motion = { phases: next };
  // Zajmujemy od razu grupę manewru i grupę za nią (jak przy zwykłej jeździe: zawsze wolny
  // odcinek przed sobą) – w całości albo wcale; inaczej zostaje stary plan.
  const { route: groups } = planGroups(net, eq, now);
  const g = groups.findIndex((x) => x.cells.some((c) => back.includes(c)));
  const cells = g < 0 ? [] : [...groups[g].cells, ...(groups[g + 1] && !groups[g + 1].crossing ? groups[g + 1].cells : [])];
  if (g < 0 || !seize(st, eq.id, cells)) {
    eq.motion = old;
    return false;
  }
  return true;
}

/** Aleje robocze, do których prowadzi jazda (omijający nie omija czekającego na tę samą aleję). */
function aislesOnDrive(net: CellNet, drive: MotionPhase): Set<string> {
  const out = new Set<string>();
  for (const q of drive.points ?? []) {
    for (const c of cellsAt(net, q.x, q.y, 0)) {
      const key = net.cells.get(c)?.aisleKey;
      if (key) out.add(key);
    }
  }
  return out;
}

/**
 * Wózek, którego można ominąć: stoi i postoi dłużej – pracuje (reach truck nie na
 * wysokości) albo czeka na wjazd do alei, do której omijający nie jedzie. Jadącego ani
 * czekającego w zwykłej kolejce się nie omija.
 */
function standing(o: Equipment, now: number, targetAisles: Set<string>): boolean {
  if (!o.motion) return true;
  const phases = o.motion.phases;
  let idx = o.motionIndex;
  while (phases[idx] && phases[idx].end <= now) idx++;
  const p = phases[idx];
  if (!p) return true;
  if (p.kind === 'drive' || isHighWork(o, p)) return false;
  if (p.kind === 'wait') return !!p.aisleKey && !targetAisles.has(p.aisleKey);
  // Praca: ile jeszcze postoi (kolejne fazy w miejscu).
  let end = p.end;
  for (let n = idx + 1; phases[n] && phases[n].kind !== 'drive'; n++) {
    if (isHighWork(o, phases[n])) return false;
    end = phases[n].end;
  }
  return end - now >= MIN_STANDING_S;
}
