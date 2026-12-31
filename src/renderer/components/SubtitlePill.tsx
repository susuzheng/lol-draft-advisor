import React, { useEffect, useRef, useState } from 'react';
import type { PillDisplayEvent } from '../../shared/coachTypes';
import '../coach.css';

const FADE_MS = 400;

type PillAlign = 'right' | 'center';

function readAlign(): PillAlign {
  try {
    const hash = window.location.hash || '';
    const q = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '';
    const pos = new URLSearchParams(q).get('pos');
    return pos === 'top-center' || pos === 'center' ? 'center' : 'right';
  } catch {
    return 'right';
  }
}

/**
 * `#/pill` route root, rendered inside the click-through overlay window.
 * One pill max; invisible when idle. Main decides position; we only align inside the window.
 */
export function SubtitlePill() {
  const [event, setEvent] = useState<PillDisplayEvent | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [align, setAlign] = useState<PillAlign>(() => readAlign());
  const lingerRef = useRef<number | null>(null);
  const fadeRef = useRef<number | null>(null);

  // Transparent document while this route is mounted.
  useEffect(() => {
    const html = document.documentElement;
    html.classList.add('is-pill');
    const onHash = () => setAlign(readAlign());
    window.addEventListener('hashchange', onHash);
    return () => {
      html.classList.remove('is-pill');
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  useEffect(() => {
    const clearTimers = () => {
      if (lingerRef.current !== null) window.clearTimeout(lingerRef.current);
      if (fadeRef.current !== null) window.clearTimeout(fadeRef.current);
      lingerRef.current = null;
      fadeRef.current = null;
    };
    const unsub = window.advisorApi?.onPillDisplay?.((ev) => {
      if (!ev || !(ev.primary || '').trim()) return;
      clearTimers();
      setLeaving(false);
      setEvent(ev);
      const linger = Math.max(800, Number.isFinite(ev.lingerMs) ? ev.lingerMs : 6000);
      lingerRef.current = window.setTimeout(() => {
        setLeaving(true);
        fadeRef.current = window.setTimeout(() => {
          setEvent(null);
          setLeaving(false);
        }, FADE_MS);
      }, linger);
    });
    return () => {
      clearTimers();
      unsub?.();
    };
  }, []);

  return (
    <div className={`co-pill-stage is-${align}`} aria-live="polite">
      {event && (
        <div
          key={event.id}
          className={`co-pill is-${event.tone} ${event.isUserRequested ? 'is-asked' : ''} ${leaving ? 'is-leaving' : ''}`}
        >
          <span className="co-pill-dot" aria-hidden />
          <span className="co-pill-text">
            <span className="co-pill-main">{event.primary}</span>
            {event.secondary && <span className="co-pill-sub">{event.secondary}</span>}
          </span>
        </div>
      )}
    </div>
  );
}

export default SubtitlePill;
