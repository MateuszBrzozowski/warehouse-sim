// Biuro wysyłek: jedna osoba robi dokumenty (plomba, WZ na sklep, CMR, podpis) tras po kolei.
// „Pilne” przerywa bieżące dokumenty (zachowują resztę czasu), „Następna” staje zaraz za bieżącą.

import { describe, expect, it } from 'vitest';
import type { Route, WorldState } from '../model/types';
import { createInitialWorld } from '../worldgen/world';
import { addRoute, setupOutbound } from '../testing/outboundFixtures';
import { enqueuePaperwork, movePaperwork, paperworkEta, paperworkSeconds, prioritizePaperwork, tickPaperwork } from './paperwork';

function routes(n: number, stores = 1) {
  const { world } = setupOutbound();
  const rs: Route[] = [];
  for (let i = 0; i < n; i++) {
    const { route } = addRoute(world, world.time + 3600, []);
    route.stopOrder = Array.from({ length: stores }, (_, k) => `Sklep ${k}`);
    rs.push(route);
  }
  return { world, rs };
}

describe('dokumenty wysyłki', () => {
  it('czas: 6 min + 1,5 min na sklep', () => {
    const { rs } = routes(1, 4);
    expect(paperworkSeconds(rs[0])).toBe((6 + 1.5 * 4) * 60);
  });

  it('jedna osoba: trasy po kolei, bez priorytetu na koniec kolejki', () => {
    const { world, rs } = routes(2);
    const [a, b] = rs;
    enqueuePaperwork(world, a.id, paperworkSeconds(a));
    enqueuePaperwork(world, b.id, paperworkSeconds(b));
    expect(world.paperworkQueue).toEqual([a.id, b.id]);
    const t = paperworkSeconds(a);
    expect(tickPaperwork(world, t - 1)).toEqual([]);
    expect(b.paperwork!.remaining).toBe(paperworkSeconds(b)); // b czeka
    expect(tickPaperwork(world, 1)).toEqual([a.id]);
    expect(world.paperworkQueue).toEqual([b.id]);
    expect(tickPaperwork(world, paperworkSeconds(b))).toEqual([b.id]);
    expect(world.paperworkQueue).toEqual([]);
  });

  it('„Pilne” przerywa bieżące dokumenty; przerwane wracają od miejsca, w którym stanęły', () => {
    const { world, rs } = routes(3);
    const [a, b, c] = rs;
    for (const r of rs) enqueuePaperwork(world, r.id, paperworkSeconds(r));
    tickPaperwork(world, 200);
    const left = a.paperwork!.remaining;
    expect(prioritizePaperwork(world, c.id, 'urgent')).toEqual({ ok: true });
    expect(world.paperworkQueue).toEqual([c.id, a.id, b.id]);
    tickPaperwork(world, 100);
    expect(a.paperwork!.remaining).toBe(left); // stoi
    expect(tickPaperwork(world, paperworkSeconds(c) - 100)).toEqual([c.id]);
    expect(tickPaperwork(world, left)).toEqual([a.id]);
    expect(world.paperworkQueue).toEqual([b.id]);
  });

  it('„Następna”: zaraz za bieżącą i za wcześniej oznaczonymi jako „Następna”', () => {
    const { world, rs } = routes(4);
    const [a, b, c, d] = rs;
    for (const r of rs) enqueuePaperwork(world, r.id, paperworkSeconds(r));
    expect(prioritizePaperwork(world, c.id, 'next')).toEqual({ ok: true });
    expect(prioritizePaperwork(world, d.id, 'next')).toEqual({ ok: true });
    expect(world.paperworkQueue).toEqual([a.id, c.id, d.id, b.id]);
    tickPaperwork(world, 60);
    expect(a.paperwork!.remaining).toBe(paperworkSeconds(a) - 60); // bieżące idą dalej
  });

  it('odmowy: trasa poza kolejką, dokumenty już robione', () => {
    const { world, rs } = routes(2);
    const [a, b] = rs;
    expect(prioritizePaperwork(world, b.id, 'urgent').ok).toBe(false);
    enqueuePaperwork(world, a.id, paperworkSeconds(a));
    expect(prioritizePaperwork(world, a.id, 'urgent').ok).toBe(false);
    expect(prioritizePaperwork(world, a.id, 'next').ok).toBe(false);
  });

  it('godzina odjazdu: czas tras przed nią plus własne dokumenty', () => {
    const { world, rs } = routes(2);
    const [a, b] = rs;
    enqueuePaperwork(world, a.id, paperworkSeconds(a));
    enqueuePaperwork(world, b.id, paperworkSeconds(b));
    tickPaperwork(world, 100);
    expect(paperworkEta(world, a.id)).toBe(world.time + a.paperwork!.remaining);
    expect(paperworkEta(world, b.id)).toBe(world.time + a.paperwork!.remaining + b.paperwork!.remaining);
    expect(paperworkEta(world, 'TR-9999')).toBeNull();
  });
  it('dwie osoby: dwie pierwsze trasy naraz, trzecia czeka', () => {
    const { world, rs } = routes(3);
    const [a, b, c] = rs;
    for (const r of rs) enqueuePaperwork(world, r.id, paperworkSeconds(r));
    tickPaperwork(world, 100, 2);
    expect(a.paperwork!.remaining).toBe(paperworkSeconds(a) - 100);
    expect(b.paperwork!.remaining).toBe(paperworkSeconds(b) - 100);
    expect(c.paperwork!.remaining).toBe(paperworkSeconds(c));
    // a kończy, zwolnione biurko od razu bierze c (reszta kroku przechodzi na c).
    expect(tickPaperwork(world, paperworkSeconds(a) - 100 + 30, 2)).toEqual([a.id, b.id]);
    expect(c.paperwork!.remaining).toBe(paperworkSeconds(c) - 30);
  });

  it('dwie osoby: „Pilne” przerywa drugą z obsługiwanych, pierwsza idzie dalej', () => {
    const { world, rs } = routes(3);
    const [a, b, c] = rs;
    for (const r of rs) enqueuePaperwork(world, r.id, paperworkSeconds(r));
    tickPaperwork(world, 200, 2);
    expect(prioritizePaperwork(world, c.id, 'urgent', 2)).toEqual({ ok: true });
    expect(world.paperworkQueue).toEqual([c.id, a.id, b.id]);
    const leftB = b.paperwork!.remaining;
    tickPaperwork(world, 50, 2);
    expect(a.paperwork!.remaining).toBe(paperworkSeconds(a) - 250);
    expect(b.paperwork!.remaining).toBe(leftB); // przerwana stoi
    expect(prioritizePaperwork(world, a.id, 'next', 2).ok).toBe(false); // a jest w obsłudze
  });

  it('nikogo w biurze: dokumenty stoją', () => {
    const { world, rs } = routes(1);
    enqueuePaperwork(world, rs[0].id, paperworkSeconds(rs[0]));
    expect(tickPaperwork(world, 600, 0)).toEqual([]);
    expect(rs[0].paperwork!.remaining).toBe(paperworkSeconds(rs[0]));
    expect(paperworkEta(world, rs[0].id, 0)).toBeNull();
  });

  it('godzina odjazdu przy dwóch osobach', () => {
    const { world, rs } = routes(3);
    const [a, b, c] = rs;
    for (const r of rs) enqueuePaperwork(world, r.id, paperworkSeconds(r));
    const first = Math.min(paperworkSeconds(a), paperworkSeconds(b));
    expect(paperworkEta(world, a.id, 2)).toBe(world.time + paperworkSeconds(a));
    expect(paperworkEta(world, b.id, 2)).toBe(world.time + paperworkSeconds(b));
    expect(paperworkEta(world, c.id, 2)).toBe(world.time + first + paperworkSeconds(c));
  });
});

describe('kolejka biura ustawiana ręcznie', () => {
  it('strzałki przesuwają dokumenty; wskoczenie na górę przerywa robione, które zachowują pozostały czas', () => {
    const world = createInitialWorld(3);
    for (const id of ['AW-A', 'AW-B', 'AW-C']) {
      world.appointments[id] = { id, paperwork: { remaining: 600, total: 600 } } as unknown as WorldState['appointments'][string];
    }
    world.paperworkQueue = ['AW-A', 'AW-B', 'AW-C'];
    expect(tickPaperwork(world, 200, 1)).toEqual([]); // AW-A: zostało 400
    expect(movePaperwork(world, 'AW-C', 0)).toEqual({ ok: true });
    expect(world.paperworkQueue).toEqual(['AW-C', 'AW-A', 'AW-B']);
    expect(movePaperwork(world, 'AW-B', 1)).toEqual({ ok: true });
    expect(world.paperworkQueue).toEqual(['AW-C', 'AW-B', 'AW-A']);
    expect(tickPaperwork(world, 600, 1)).toEqual(['AW-C']);
    expect(world.appointments['AW-A'].paperwork?.remaining).toBe(400); // przerwane – czas zachowany
    expect(movePaperwork(world, 'AW-X', 0).ok).toBe(false);
  });
});
