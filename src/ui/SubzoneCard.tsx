// Okienko podstrefy kompletacji (klik w alejkę albo podpis podstrefy na planie): ile pracy
// czeka, kto tu pracuje i przypinanie kompletatorów. Przypięty kompletator pracuje tylko tu,
// automat go nie przenosi; „automat” oddaje go z powrotem do rozdziału według pracy.

import { AISLE_PICKER_LIMIT, aislesOf, describeAisles, groupOfAisle, groupsOf, hasGroup, legWorkSeconds, PICK_SUBZONES } from '../sim/wms/pickZones';
import { useSelectionStore } from '../store/selectionStore';
import { useSimStore } from '../store/simStore';
import { handoverIds } from './handovers';
import './SubzoneCard.css';

const minutes = (s: number) => `${Math.round(s / 60)} min`;

export function SubzoneCard() {
  const subzone = useSelectionStore((s) => s.selectedSubzone);
  const selectSubzone = useSelectionStore((s) => s.selectSubzone);
  const vehicles = useSimStore((s) => s.vehicles);
  const tasks = useSimStore((s) => s.tasks);
  const world = useSimStore((s) => s.world);
  const setPickZone = useSimStore((s) => s.setPickZone);
  const forecast = useSimStore((s) => s.snapshot?.pickForecast.subzones[subzone ?? '']);
  // Kompletacja ręcznie (etap 10d): podstrefy daje tylko gracz – „tutaj” i „Odwołaj”, bez automatu.
  const manual = useSimStore((s) => !!s.snapshot?.manual.picking);
  if (!subzone) return null;
  const sub = PICK_SUBZONES.find((s) => s.id === subzone);
  if (!sub) return null;

  // Praca czekająca w podstrefie: części palet tej podstrefy (także dalsze części w łańcuchu).
  let work = 0;
  let pallets = 0;
  for (const t of tasks) {
    if (t.type !== 'pick') continue;
    if (t.aisle && groupOfAisle(t.aisle) === subzone) {
      work += legWorkSeconds(t.picks ?? [], t.status === 'inProgress');
      pallets++;
    }
    for (const leg of t.legs ?? []) {
      if (groupOfAisle(leg.aisle) !== subzone) continue;
      work += legWorkSeconds(leg.picks, false);
      pallets++;
    }
  }
  const pickers = vehicles.filter((v) => v.type === 'orderPicker').sort((a, b) => (a.id < b.id ? -1 : 1));
  const here = pickers.filter((v) => groupsOf(v).includes(subzone));
  const pinned = here.filter((v) => v.pickAislesManual).length;
  // Stanowiska P&D liczone raz na halę – przeglądanie wszystkich lokacji co migawkę zacinało grę.
  const handover = world ? (handoverIds(world.layout, world.locations).get(subzone) ?? []).map((id) => world.locations[id]).filter(Boolean) : [];
  const waiting = handover.reduce((s, l) => s + l.palletIds.length, 0);

  return (
    <section className="subzone-card">
      <header>
        <strong>Podstrefa {subzone}</strong>
        <span className="muted">
          aleje {sub.zone}-{String(sub.from).padStart(2, '0')}–{sub.zone}-{String(Math.min(sub.to, 20)).padStart(2, '0')}
        </span>
        <button type="button" className="close" onClick={() => selectSubzone(null)} title="Zamknij">
          ×
        </button>
      </header>
      <p>
        Czeka: {pallets} {pallets === 1 ? 'część palety' : 'części palet'} · około {minutes(work)} pracy jednego kompletatora
        {here.length > 0 && <> · z {here.length} – ok. {minutes(work / here.length)}</>}
      </p>
      {forecast && (
        <p className="muted" title="Tempo mierzone przy każdej skończonej części palety: czas rzeczywisty do szacunku (jazdy, czekanie w ruchu, P&D). 1,0 = zgodnie z szacunkiem.">
          Tempo: ×{forecast.pace.toFixed(2).replace('.', ',')} szacunku · z tempem ok. {minutes(forecast.work)} pracy
          {forecast.pickers > 0 && <> · prognoza zakłada {forecast.pickers} KP – ok. {minutes(forecast.work / forecast.pickers)}</>}
          {manual && forecast.work > 0 && <> · przydałoby się {forecast.suggested} KP</>}
        </p>
      )}
      {handover.length > 0 && (
        <p className="muted">
          Na P&D w alejach grupy: {waiting}/{handover.length} palet
        </p>
      )}
      <p className={manual && here.length === 0 && work > 0 ? 'warning-text' : 'muted'}>
        Pracuje tu {here.length}
        {manual ? '' : ` (przypiętych ${pinned}`}
        {manual ? '' : ')'}, najwyżej {AISLE_PICKER_LIMIT} KP na aleję.
        {manual && here.length === 0 && work > 0 && ' Nikt nie kompletuje – praca stoi.'}
      </p>
      <ul className="pickers">
        {pickers.map((v) => {
          const mine = hasGroup(v, subzone);
          return (
            <li key={v.id} className={mine ? 'is-here' : undefined}>
              <span className="id">{v.id}</span>
              <span className="muted where">
                {!v.operatorId && manual
                  ? 'bez człowieka'
                  : aislesOf(v).length
                    ? `${describeAisles(aislesOf(v))}${manual ? '' : v.pickAislesManual ? ' (przypięty)' : ' (automat)'}`
                    : 'bez alej'}
                {v.taskId ? ' · pracuje' : ''}
              </span>
              {manual ? (
                mine ? (
                  <button type="button" onClick={() => setPickZone(v.id, subzone)} title="Zabierz mu tę podstrefę (inne zostają); dokończy bieżącą część palety">
                    Odwołaj
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!v.operatorId}
                    onClick={() => setPickZone(v.id, subzone)}
                    title="Dodaj mu tę podstrefę (inne zostają) – paletę przez swoje podstrefy wiezie dalej bez P&D"
                  >
                    tutaj
                  </button>
                )
              ) : mine && v.pickAislesManual ? (
                <button type="button" onClick={() => setPickZone(v.id, null)} title="Odepnij – automat znów przydziela go według pracy">
                  automat
                </button>
              ) : (
                <button type="button" onClick={() => setPickZone(v.id, subzone)} title="Przypnij do tej podstrefy: pracuje tylko tu (kończy najpierw bieżącą paletę)">
                  {mine ? 'przypnij' : 'tutaj'}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
