// Liczba w kolumnie tabeli alej (Kompletacja, Wózki RT): zero jako blade „–”, reszta w pigułce.

export function Count({ n, urgent = false, quiet = false, title }: { n: number; urgent?: boolean; quiet?: boolean; title?: string }) {
  if (!n) return <span className="rt-count is-zero">–</span>;
  return (
    <span className="rt-count" title={title}>
      <b className={urgent ? 'is-urgent' : quiet ? 'is-quiet' : undefined}>{n}</b>
    </span>
  );
}
