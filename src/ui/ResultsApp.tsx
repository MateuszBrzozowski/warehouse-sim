// „Wyniki” w tablecie (4.12, dawniej zakładka paska): saldo, wskaźniki dnia i rachunek dnia (przychód z umowy, kary, koszty).
// Dane liczy worker (economy/ledger.ts); tu tylko pokazujemy. Bieżący dzień – do tej chwili.

import { useState } from 'react';
import type { DayReport } from '../sim/protocol';
import { RATES } from '../sim/economy/rates';
import { dateAt, formatDateWithWeekday, SECONDS_PER_DAY } from '../sim/time';
import { useSimStore } from '../store/simStore';
import './ResultsTab.css';

const NO_DAYS: DayReport[] = [];

const zl = (n: number) => `${Math.round(n).toLocaleString('pl-PL')} zł`;
const zl2 = (n: number) => `${n.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`;
const num = (n: number) => Math.round(n).toLocaleString('pl-PL');
const pct = (x: number | null) => (x === null ? '–' : `${(x * 100).toLocaleString('pl-PL', { maximumFractionDigits: 1 })}%`);
const hours = (s: number) => (s / 3600).toLocaleString('pl-PL', { maximumFractionDigits: 0 });
const rate = (n: number) => `${n.toLocaleString('pl-PL')} zł`;
const dayLabel = (day: number) => formatDateWithWeekday(dateAt((day - 1) * SECONDS_PER_DAY));

export function ResultsApp() {
  const balance = useSimStore((s) => s.snapshot?.economy.balance ?? 0);
  const days = useSimStore((s) => s.snapshot?.economy.days ?? NO_DAYS);
  const [picked, setPicked] = useState<number | null>(null);

  const today = days.at(-1)?.book.day ?? null;
  const shown = days.find((d) => d.book.day === picked) ?? days.at(-1);

  return (
    <section className="inbound-tab results-tab results-app">
      <div className="results-side">
        <div className="balance">
          <span className="muted">Saldo od przejęcia magazynu</span>
          <strong className={balance < 0 ? 'late' : 'ok'}>{zl(balance)}</strong>
        </div>

        {days.length > 0 && (
          <table className="week">
            <thead>
              <tr>
                <th>Dzień</th>
                <th className="num">Wynik</th>
                <th className="num" title="Trasy na czas i kompletne">OTIF</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr
                  key={d.book.day}
                  className={d.book.day === shown?.book.day ? 'is-selected' : undefined}
                  onClick={() => setPicked(d.book.day === today ? null : d.book.day)}
                >
                  <td>
                    {dayLabel(d.book.day)}
                    {d.book.day === today && <span className="now-tag">dziś</span>}
                  </td>
                  <td className={`num ${d.money.result < 0 ? 'late' : ''}`}>{zl(d.money.result)}</td>
                  <td className="num">{pct(d.kpi.otif)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="results-main">
        {shown ? <DayDetails report={shown} isToday={shown.book.day === today} /> : <p className="hint muted">Pierwszy dzień jeszcze się nie zaczął.</p>}
      </div>
    </section>
  );
}

function Kpi({ label, value, title }: { label: string; value: string; title: string }) {
  return (
    <div className="kpi" title={title}>
      <span className="muted">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function Line({ label, detail, amount, minus }: { label: string; detail?: string; amount: number; minus?: boolean }) {
  return (
    <tr>
      <td>
        {label}
        {detail && <span className="muted"> · {detail}</span>}
      </td>
      <td className={`num ${minus && amount > 0 ? 'late' : ''}`}>{minus && amount > 0 ? `−${zl(amount)}` : zl(amount)}</td>
    </tr>
  );
}

function DayDetails({ report, isToday }: { report: DayReport; isToday: boolean }) {
  const { book: b, money: m, kpi: k } = report;
  const r = RATES;
  const fleetUnits = Object.values(b.fleet).reduce((n, f) => n + (f?.units ?? 0), 0);
  const lostPenalized = b.lost.shelf + b.lost.late;
  return (
    <div className="day">
      <h4>
        {dayLabel(b.day)}
        {isToday && <span className="muted"> – do tej chwili</span>}
      </h4>

      <div className="kpis">
        <Kpi label="Terminowość" value={pct(k.onTime)} title="Trasy, które odjechały w terminie (spóźnienie TIR-a przewoźnika się nie liczy)" />
        <Kpi label="OTIF" value={pct(k.otif)} title="On time, in full: trasy na czas i bez braków z winy magazynu" />
        <Kpi label="Kompletność" value={pct(k.fill)} title="Kartony, które pojechały, z zamówionych (bez braków w magazynie)" />
        <Kpi
          label="Kartony / h KP"
          value={k.cartonsPerPickHour === null ? '–' : num(k.cartonsPerPickHour)}
          title="Kartony, które pojechały, na godzinę pracy ludzi na wózkach kompletacyjnych"
        />
        <Kpi label="Koszt / paleta" value={k.costPerPallet === null ? '–' : zl2(k.costPerPallet)} title="Koszty dnia na paletę przyjętą i wydaną" />
      </div>

      <table className="bill">
        <tbody>
          <tr className="group">
            <td>Przychód z umowy</td>
            <td className="num">{zl(m.revenue.total)}</td>
          </tr>
          <Line label="Przyjęcie" detail={`${num(b.inPallets)} pal. × ${rate(r.revenue.inboundPallet)}`} amount={m.revenue.inbound} />
          <Line label="Składowanie" detail={`${num(b.storagePallets)} pal. × ${rate(r.revenue.storagePalletDay)}`} amount={m.revenue.storage} />
          <Line label="Kompletacja" detail={`${num(b.shippedCartons)} kart. × ${rate(r.revenue.shippedCarton)}`} amount={m.revenue.picking} />
          <Line label="Wydanie" detail={`${num(b.outPallets)} pal. × ${rate(r.revenue.outboundPallet)}`} amount={m.revenue.outbound} />

          <tr className="group">
            <td>Kary od klienta</td>
            <td className={`num ${m.penalties.total > 0 ? 'late' : ''}`}>{m.penalties.total > 0 ? `−${zl(m.penalties.total)}` : zl(0)}</td>
          </tr>
          <Line
            label="Spóźnione trasy"
            detail={b.routesLate > 0 ? `${b.routesLate} z ${b.routes}, razem ${b.lateMinutes} min` : `0 z ${b.routes}`}
            amount={m.penalties.late}
            minus
          />
          <Line
            label="Braki z winy magazynu"
            detail={`${num(lostPenalized)} kart. (półka ${num(b.lost.shelf)}, nie zdążyli ${num(b.lost.late)})`}
            amount={m.penalties.lost}
            minus
          />
          <Line
            label="Przestój TIR-ów"
            detail={b.demurrageTrucks > 0 ? `${b.demurrageTrucks} TIR-ów, ${b.demurrageHours} h ponad 2 h wolne` : 'brak'}
            amount={m.penalties.demurrage}
            minus
          />
          {(b.carrierLate > 0 || b.lost.noStock > 0) && (
            <tr className="note">
              <td colSpan={2}>
                Bez kary:{b.carrierLate > 0 && ` ${b.carrierLate} tras po cut-off przez spóźniony TIR przewoźnika;`}
                {b.lost.noStock > 0 && ` ${num(b.lost.noStock)} kart. braku w magazynie (sprawa dostawcy).`}
              </td>
            </tr>
          )}

          <tr className="group">
            <td>Koszty</td>
            <td className="num late">−{zl(m.costs.total)}</td>
          </tr>
          <Line
            label="Ludzie"
            detail={`${hours(b.labor.ownS)} h własnych${b.labor.agencyS > 0 ? `, ${hours(b.labor.agencyS)} h agencji` : ''}, w nocy ${hours(b.labor.nightS)} h`}
            amount={m.costs.labor}
            minus
          />
          <Line label="Leasing wózków" detail={`${fleetUnits} szt. za dobę`} amount={m.costs.fleet} minus />
          <Line label="Prąd" detail="wózki w pracy" amount={m.costs.energy} minus />
          <Line label="Folia i etykiety" detail={`${num(b.outPallets)} pal.`} amount={m.costs.materials} minus />

          <tr className="total">
            <td>Wynik dnia</td>
            <td className={`num ${m.result < 0 ? 'late' : 'ok'}`}>{zl(m.result)}</td>
          </tr>
        </tbody>
      </table>
      {isToday && <p className="hint muted">Składowanie i leasing są naliczone za całą dobę od jej początku, reszta – na bieżąco.</p>}
    </div>
  );
}
