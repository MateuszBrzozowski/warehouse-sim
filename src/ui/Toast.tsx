import { useEffect } from 'react';
import { useSimStore } from '../store/simStore';
import './Toast.css';

const HIDE_AFTER_MS = 5000;

/** Komunikat z symulacji, np. odrzucona komenda gracza. Znika sam po kilku sekundach. */
export function Toast() {
  const notice = useSimStore((s) => s.notice);
  const dismiss = useSimStore((s) => s.dismissNotice);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(dismiss, HIDE_AFTER_MS);
    return () => window.clearTimeout(t);
  }, [notice, dismiss]);

  if (!notice) return null;
  return (
    <div className={`toast toast-${notice.level}`} role="status" onClick={dismiss}>
      {notice.text}
    </div>
  );
}
