import { useEffect, useMemo, useRef, useState } from 'react';
import { pickFacesOf } from '../sim/wms/putaway';
import { formatBayId } from '../sim/worldgen/address';
import { HallRenderer, type AisleStatus, type ColorMode } from '../render/HallRenderer';
import { ZONE_COLORS, ZONE_NAMES } from '../render/palette';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { useTabletStore } from '../store/tabletStore';
import { useWorldIndex } from '../store/worldIndex';
import { aislesOf, groupAisles, PICK_AISLES } from '../sim/wms/pickZones';
import { handoverIds } from './handovers';
import { routeDockStages } from './routeDockStage';
import { showTruckInTablet } from './truckLinks';
import { VehicleCard } from './VehicleCard';
import './HallView.css';

const NO_BAYS: string[] = [];

export function HallView() {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<HallRenderer | null>(null);
  const [colorMode, setColorMode] = useState<ColorMode>('fill'); // start w „Zapełnieniu” (prośba użytkownika 30.11)
  const [showCells, setShowCells] = useState(false);
  const [showLanes, setShowLanes] = useState(false);
  const [showRoutes, setShowRoutes] = useState(false);
  const [showSubzones, setShowSubzones] = useState(true);
  const [showAisleStatus, setShowAisleStatus] = useState(false);

  const layout = useSimStore((s) => s.world?.layout ?? null);
  const vehicles = useSimStore((s) => s.vehicles);
  const snapshot = useSimStore((s) => s.snapshot);
  const receivedAt = useSimStore((s) => s.snapshotReceivedAt);
  const index = useWorldIndex();
  const selectedBayId = useSelectionStore((s) => s.selectedBayId);
  const selectedVehicleId = useSelectionStore((s) => s.selectedVehicleId);
  const selectedTruckId = useSelectionStore((s) => s.selectedTruckId);
  const focusRequest = useSelectionStore((s) => s.focusRequest);
  const cameraRequest = useSelectionStore((s) => s.cameraRequest);
  const tabletApp = useTabletStore((s) => s.app);
  const selectedSkuId = useSelectionStore((s) => s.selectedSkuId);
  const movePalletId = useSelectionStore((s) => s.moveSourcePalletId);
  const moving = movePalletId !== null;
  const world = useSimStore((s) => s.world);

  // Gniazda z wybranym towarem pokazujemy, gdy w tablecie jest „Towar”, a przy przenoszeniu palety –
  // gniazda z tym samym towarem, żeby łatwo dołożyć ją obok reszty.
  const moveSkuId = movePalletId ? (world?.pallets[movePalletId]?.skuId ?? null) : null;
  // W „Lokacji”: towar zaznaczonej lokacji (paleta na niej albo towar przypisany do miejsca kompletacyjnego).
  const selectedLocationId = useSelectionStore((s) => s.selectedLocationId);
  const selectedLoc = selectedLocationId ? world?.locations[selectedLocationId] : undefined;
  const locationSkuId = selectedLoc ? ((selectedLoc.palletIds[0] && world?.pallets[selectedLoc.palletIds[0]]?.skuId) || selectedLoc.pickSku?.skuId || null) : null;
  const shownSkuId = moveSkuId ?? (tabletApp === 'sku' ? selectedSkuId : tabletApp === 'location' ? locationSkuId : null);
  const skuBays = (shownSkuId && index?.bayIdsBySku.get(shownSkuId)) || NO_BAYS;
  // Gniazda z miejscami kompletacyjnymi towaru (fioletowe) – klucz tekstowy, żeby efekt nie ruszał co migawkę.
  const skuPickKey = shownSkuId && world ? [...new Set(pickFacesOf(world, shownSkuId).map((l) => formatBayId(l)))].join(',') : '';

  // Paleta z bufora czeka na rozlokowanie, a gracz wskazuje jej miejsce: gniazdo kompletacyjne
  // towaru i propozycja WMS dostają obwódki (etap 10b).
  const tasks = useSimStore((s) => s.tasks);
  const putawayTask = movePalletId ? tasks.find((t) => t.type === 'putaway' && t.status === 'open' && t.palletId === movePalletId) : undefined;
  const putawayPickKey = putawayTask && world && moveSkuId ? pickFacesOf(world, moveSkuId).map((l) => formatBayId(l)).join(',') : '';
  const proposalLoc = putawayTask?.toLocationId && world ? world.locations[putawayTask.toLocationId] : undefined;
  const proposalBayId = proposalLoc ? formatBayId(proposalLoc) : null;

  // Renderer żyje tyle co komponent. Kolejność efektów ma znaczenie:
  // ten musi być pierwszy, żeby kolejne miały już rendererRef.
  useEffect(() => {
    const renderer = new HallRenderer({
      onBayClick: (bayId) => {
        const sel = useSelectionStore.getState();
        // W trybie przenoszenia klik w puste miejsce nie gubi wybranej palety.
        if (bayId || !sel.moveSourcePalletId) sel.selectBay(bayId);
        sel.selectVehicle(null);
      },
      // Klik w wózek na planie: zaznaczenie, przybliżenie i kamera za nim (widok się nie oddala).
      onVehicleClick: (id) => useSelectionStore.getState().followVehicle(id),
      onVehicleDoubleClick: (id) => useSelectionStore.getState().followVehicle(id),
      // TIR (dostawa albo trasa) – „Plac” w tablecie na jego karcie (pod dokiem: „Doki” na tym doku).
      onTruckClick: (id) => showTruckInTablet(id),
      onPickAreaClick: (hit) => useTabletStore.getState().showAisles('aisle' in hit ? [hit.aisle] : groupAisles(hit.group)),
      // Klik w dok: okienko z tym, co „Plac” ma dla tego doku (bez przełączania zakładki).
      onDockClick: (id) => useTabletStore.getState().showDock(id),
      // Klik w „Biuro i socjal”: okienko z kolejką dokumentów (to samo co zakładka „Biuro”).
      // Klik w „Biuro i socjal”: tablet na zakładce „Biuro” (4.12, bez okienka na mapie).
      onOfficeClick: () => useTabletStore.getState().openApp('office'),
    });
    rendererRef.current = renderer;
    void renderer.mount(containerRef.current!);
    return () => {
      renderer.destroy();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (layout) rendererRef.current?.setLayout(layout);
  }, [layout]);

  useEffect(() => {
    rendererRef.current?.setColorMode(colorMode, index?.bayFill ?? {});
  }, [colorMode, index]);

  useEffect(() => {
    rendererRef.current?.setSkuBays(skuBays, skuPickKey ? skuPickKey.split(',') : []);
  }, [skuBays, skuPickKey]);

  useEffect(() => {
    rendererRef.current?.setPutawayMarks(putawayPickKey ? [...new Set(putawayPickKey.split(','))] : [], proposalBayId);
  }, [putawayPickKey, proposalBayId, layout]);

  useEffect(() => {
    rendererRef.current?.setEmptyPickBays(index?.emptyPickBays ?? [], index?.lowPickBays ?? []);
  }, [index]);

  // Zapchane P&D (etap 10d): na stanowisku przed podstrefą stoi komplet palet, a żaden kompletator
  // nie jedzie po paletę z niego – kompletacja przed nim stoi. Czerwona obwódka na planie.
  const jammedKey = useMemo(() => {
    if (!world) return '';
    // Stanowiska P&D liczone raz na halę (przeglądanie wszystkich lokacji co migawkę zacinało grę).
    const pickingUp = new Set(tasks.flatMap((t) => (t.type === 'pick' && t.status === 'inProgress' && t.fromLocationId ? [t.fromLocationId] : [])));
    const bays = new Set<string>();
    for (const ids of handoverIds(world.layout, world.locations).values()) {
      const locs = ids.map((id) => world.locations[id]).filter(Boolean);
      if (locs.length === 0 || !locs.every((l) => l.palletIds.length > 0) || locs.some((l) => pickingUp.has(l.id))) continue;
      for (const l of locs) bays.add(formatBayId(l));
    }
    return [...bays].sort().join(',');
  }, [world, tasks]);
  useEffect(() => {
    rendererRef.current?.setJammedHandovers(jammedKey ? jammedKey.split(',') : []);
  }, [jammedKey, layout]);

  // Plac: TIR-y, ładunek na naczepach, zamknięte doki, zaznaczony TIR.
  const appointments = useSimStore((s) => s.appointments);
  const routes = useSimStore((s) => s.routes);
  const orders = useSimStore((s) => s.orders);
  const closedDocks = useSimStore((s) => s.snapshot?.closedDocks);
  const seed = useSimStore((s) => s.snapshot?.seed ?? 0);
  const selectedAppointmentId = useSelectionStore((s) => s.selectedAppointmentId);
  // Palety w pasach bufora przyjęć (2.12): fiolet – czeka na kontrolę, zieleń – sprawdzona, czeka na
  // rozlokowanie, szara – reach truck już po nią jedzie. Liczone z palet dostaw, nie z całej hali.
  const bufferKey = useMemo(() => {
    if (!world) return '||';
    const going = new Set(tasks.flatMap((t) => (t.type === 'putaway' && t.status === 'inProgress' && t.palletId ? [t.palletId] : [])));
    const check = new Set<string>();
    const put = new Set<string>();
    const taken = new Set<string>();
    for (const a of appointments) {
      if (a.status === 'planned' || a.status === 'yard') continue;
      for (const id of a.palletIds) {
        const p = world.pallets[id];
        const loc = p?.locationId ? world.locations[p.locationId] : undefined;
        if (!p || !loc || loc.type !== 'buffer') continue;
        if (p.status === 'inbound') check.add(loc.id);
        else if (p.status === 'checked') (going.has(id) ? taken : put).add(loc.id);
      }
    }
    return [check, put, taken].map((s) => [...s].sort().join(',')).join('|');
  }, [world, tasks, appointments]);
  useEffect(() => {
    if (!world) return;
    // Prostokąt jednego miejsca na palety: gniazdo podzielone na pozycje, środek z lokacji.
    const rects = (ids: string) =>
      (ids ? ids.split(',') : []).flatMap((id) => {
        const loc = world.locations[id];
        const bay = loc ? world.layout.bays[formatBayId(loc)] : undefined;
        if (!loc || !bay) return [];
        const w = bay.w / Math.max(1, bay.locationIds.length);
        return [{ x: loc.x - w / 2, y: bay.y, w, h: bay.h }];
      });
    const [check, put, taken] = bufferKey.split('|');
    rendererRef.current?.setBufferMarks(rects(check), rects(put), rects(taken));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lokacje bufora się nie przesuwają; przeliczamy na zmianę stanu palet
  }, [bufferKey, layout]);
  // Doki migają, gdy TIR czeka na decyzję gracza o dokumentach: dostawa sprawdzona bez zleconych PZ,
  // trasa załadowana bez zleconych WZ (biuro ręcznie, etap 10a).
  const manualPaperwork = useSimStore((s) => !!s.snapshot?.manual.paperwork);
  const dockAlertKey = manualPaperwork
    ? [
        ...appointments.filter((a) => a.dockId && a.status === 'checked' && a.departAt === null && !a.paperwork).map((a) => a.dockId!),
        ...routes.filter((r) => r.dockId && r.status === 'released' && r.loadDone && !r.paperwork).map((r) => r.dockId!),
      ]
        .sort()
        .join(',')
    : '';
  useEffect(() => {
    rendererRef.current?.setDockAlerts(dockAlertKey ? dockAlertKey.split(',') : []);
  }, [dockAlertKey]);

  useEffect(() => {
    const trailerPallets: Record<string, number> = {};
    for (const a of appointments) if (a.dockId) trailerPallets[a.dockId] = world?.locations[a.dockId]?.palletIds.length ?? 0;
    for (const r of routes) if (r.dockId && r.status === 'released') trailerPallets[r.dockId] = world?.locations[r.dockId]?.palletIds.length ?? 0;
    const stages = routeDockStages(routes, orders, tasks, vehicles);
    rendererRef.current?.setYardState({ appointments, routes, trailerPallets, closedDocks: closedDocks ?? [], selectedAppointmentId, seed, routeDockStages: stages });
  }, [appointments, routes, world, closedDocks, selectedAppointmentId, seed, orders, tasks, vehicles]);

  useEffect(() => {
    rendererRef.current?.setSelection(selectedBayId);
  }, [selectedBayId]);

  useEffect(() => {
    rendererRef.current?.setSelectedVehicle(selectedVehicleId);
  }, [selectedVehicleId]);

  useEffect(() => {
    rendererRef.current?.setSelectedTruck(selectedTruckId);
  }, [selectedTruckId]);

  useEffect(() => {
    if (!snapshot) return;
    rendererRef.current?.setVehicles(vehicles, {
      displayTime: snapshot.displayTime,
      receivedAt,
      speed: snapshot.speed,
      paused: snapshot.paused,
    });
  }, [vehicles, snapshot, receivedAt]);

  useEffect(() => {
    rendererRef.current?.setShowCells(showCells);
  }, [showCells, layout]);

  useEffect(() => {
    rendererRef.current?.setShowLanes(showLanes);
  }, [showLanes]);

  useEffect(() => {
    rendererRef.current?.setShowRoutes(showRoutes);
  }, [showRoutes]);

  useEffect(() => {
    rendererRef.current?.setShowSubzones(showSubzones);
  }, [showSubzones, layout]);

  useEffect(() => {
    rendererRef.current?.setShowAisleStatus(showAisleStatus);
  }, [showAisleStatus, layout]);

  // Statusy alej (4.12): praca bez przypisanego KP – czerwona, ktoś przypisany – zielona.
  // Liczone tylko przy włączonym przełączniku.
  useEffect(() => {
    if (!showAisleStatus) return;
    const staffed = new Set<string>();
    for (const v of vehicles) if (v.type === 'orderPicker' && v.operatorId) for (const a of aislesOf(v)) staffed.add(a);
    const work = new Set<string>();
    for (const t of tasks) {
      if (t.type !== 'pick' || t.status === 'done' || t.status === 'cancelled') continue;
      if (t.aisle) work.add(t.aisle);
      for (const l of t.legs ?? []) work.add(l.aisle);
    }
    const status = new Map<string, AisleStatus>(PICK_AISLES.map((a) => [a, staffed.has(a) ? 'staffed' : work.has(a) ? 'nobody' : 'idle']));
    rendererRef.current?.setAisleStatus(status);
  }, [showAisleStatus, vehicles, tasks, layout]);

  useEffect(() => {
    rendererRef.current?.setTraffic(snapshot?.traffic ?? null);
  }, [snapshot]);

  useEffect(() => {
    if (focusRequest) rendererRef.current?.focus(focusRequest);
  }, [focusRequest]);

  // Esc przy przenoszeniu palety (tablet schowany): rezygnacja. Otwarty tablet zamyka się pierwszy
  // (preventDefault w Tablet.tsx), więc jedno Esc nie robi dwóch rzeczy naraz.
  useEffect(() => {
    if (!moving) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape' || e.defaultPrevented || useTabletStore.getState().open) return;
      useSelectionStore.getState().cancelMove();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moving]);

  useEffect(() => {
    if (!cameraRequest) return;
    if (cameraRequest.kind === 'fit') rendererRef.current?.fitToHall();
    else rendererRef.current?.followVehicle(cameraRequest.vehicleId);
  }, [cameraRequest]);

  return (
    <div className="hall-view">
      <div ref={containerRef} className="hall-canvas" />
      {!layout && <div className="hall-loading">Generowanie magazynu…</div>}

      <div className="hall-toolbar">
        <button type="button" onClick={() => useSelectionStore.getState().fitHall()} title="Wyśrodkuj widok i pokaż całą halę (kamera przestaje jechać za wózkiem)">
          Pokaż całą halę
        </button>
        <div className="segmented" role="group" aria-label="Kolory planu">
          <button type="button" className={colorMode === 'zones' ? 'is-active' : undefined} onClick={() => setColorMode('zones')}>
            Strefy
          </button>
          <button type="button" className={colorMode === 'fill' ? 'is-active' : undefined} onClick={() => setColorMode('fill')}>
            Zapełnienie
          </button>
        </div>
        <button type="button" className={showLanes ? 'is-active' : undefined} onClick={() => setShowLanes((v) => !v)} title="Szare linie pasów jazdy">
          Drogi
        </button>
        <button type="button" className={showRoutes ? 'is-active' : undefined} onClick={() => setShowRoutes((v) => !v)} title="Trasy wózków – to, co zostało im do przejechania">
          Trasy
        </button>
        <button type="button" className={showCells ? 'is-active' : undefined} onClick={() => setShowCells((v) => !v)} title="Odcinki ruchu wózków: kto je zajmuje i na które ktoś czeka">
          Odcinki
        </button>
        <button type="button" className={showSubzones ? 'is-active' : undefined} onClick={() => setShowSubzones((v) => !v)} title="Przerywane ramki i nazwy podstref (grup alej) kompletacji">
          Podstrefy
        </button>
        <button type="button" className={showAisleStatus ? 'is-active' : undefined} onClick={() => setShowAisleStatus((v) => !v)} title="Statusy alej kompletacji: czerwona – jest praca, nikt nie przypisany; zielona – ktoś przypisany">
          Statusy alej
        </button>
        {moving && (
          <span className="toolbar-hint">
            Przenosisz paletę: kliknij gniazdo, potem lokację docelową w tablecie ·{' '}
            <button type="button" onClick={() => useSelectionStore.getState().cancelMove()}>
              Anuluj (Esc)
            </button>
          </span>
        )}
      </div>

      <ul className="hall-legend">
        {Object.entries(ZONE_COLORS).filter(([zone]) => ZONE_NAMES[zone]).map(([zone, color]) => (
          <li key={zone}>
            <span className="swatch" style={{ background: color }} />
            {ZONE_NAMES[zone]}
          </li>
        ))}
        {showCells && (
          <>
            <li>
              <span className="swatch" style={{ background: '#2fbf71' }} />
              Odcinek zajęty
            </li>
            <li>
              <span className="swatch" style={{ background: '#e5484d' }} />
              Zajęty, ktoś na niego czeka
            </li>
            <li>
              <span className="swatch" style={{ background: '#8a94a6' }} />
              Odcinek wolny (kwadrat = kratka skrzyżowania)
            </li>
          </>
        )}
        {colorMode === 'fill' && <li className="hint">Im mocniejszy kolor, tym więcej palet w gnieździe</li>}
        {skuBays.length > 0 && (
          <li>
            <span className="swatch" style={{ background: '#2fbf71' }} />
            {moving ? 'Gniazda z tym samym towarem' : 'Rezerwa wybranego towaru'}
          </li>
        )}
        {skuPickKey && (
          <li>
            <span className="swatch" style={{ background: '#c13cff' }} />
            Miejsce kompletacyjne towaru
          </li>
        )}
        <li className="hint">Kółko: zoom · przytrzymaj kółko: przesuń · klik: zaznacz · klik w wózek: kamera za nim</li>
      </ul>

      <VehicleCard />
    </div>
  );
}
