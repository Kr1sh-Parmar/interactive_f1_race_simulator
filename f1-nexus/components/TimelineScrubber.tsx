'use client';

import { useMemo } from 'react';
import type { Session, TrackState } from '@/lib/session';

const STATE_COLOUR: Record<TrackState, string> = {
  green: 'transparent',
  yellow: 'var(--yellow)',
  red: 'var(--red)',
  sc: 'var(--yellow)',
  chequered: 'var(--muted)',
};

const STATE_LABEL: Record<TrackState, string> = {
  green: 'Green flag',
  yellow: 'Yellow flag',
  red: 'Red flag',
  sc: 'Safety car',
  chequered: 'Chequered flag',
};

interface Props {
  session: Session;
  frame: number;
  onSeek: (frame: number) => void;
}

/**
 * The race spine: the whole session engraved into one strip. Flag and safety-car periods
 * are bands, pit stops are ticks, laps are the ruler. You can see the shape of the race
 * and scrub straight into any incident.
 *
 * A transparent native range input sits on top, so dragging, clicking, arrow keys,
 * Home/End and screen-reader support all come from the platform.
 */
export default function TimelineScrubber({ session, frame, onSeek }: Props) {
  const { frames, flagSegments, pits } = session;
  const pct = (f: number) => `${(f / Math.max(1, frames - 1)) * 100}%`;

  // The ruler follows whichever car completed the most laps — effectively the leader.
  const leaderLaps = useMemo(() => {
    let best: typeof session.laps = [];
    for (const laps of session.lapsByDriver.values()) {
      if (laps.length > best.length) best = laps;
    }
    return best;
  }, [session]);

  const lapMarks = useMemo(() => {
    const every = leaderLaps.length > 60 ? 10 : 5;
    return leaderLaps.filter((l) => l.l % every === 0);
  }, [leaderLaps]);

  const currentLap = useMemo(() => {
    let lap = 0;
    for (const l of leaderLaps) {
      if (l.f > frame) break;
      lap = l.l;
    }
    return lap;
  }, [frame, leaderLaps]);

  return (
    <div className="select-none px-4 py-3">
      <div className="mb-2 flex items-baseline justify-between font-mono text-[11px] tracking-wide text-[var(--muted)]">
        <span className="uppercase">Race spine</span>
        <span className="text-[var(--text)]">
          LAP <span className="text-base font-semibold">{currentLap || 1}</span>
          <span className="text-[var(--muted)]">/{session.totalLaps}</span>
        </span>
      </div>

      <div className="group relative h-12">
        {/* track bed */}
        <div className="absolute inset-x-0 top-3 h-6 bg-[var(--panel)] ring-1 ring-inset ring-[var(--line)]" />

        {/* flag + safety car periods */}
        {flagSegments.map((s, i) => (
          <div
            key={i}
            className="absolute top-3 h-6 opacity-70"
            style={{
              left: pct(s.from),
              width: pct(Math.max(s.to - s.from, frames * 0.002)),
              background: STATE_COLOUR[s.state],
            }}
            title={`${STATE_LABEL[s.state]} — lap band`}
          />
        ))}

        {/* pit stops */}
        {pits.map((p, i) => (
          <div
            key={i}
            className="absolute top-[34px] h-2 w-px bg-[var(--muted)]"
            style={{ left: pct(p.f) }}
          />
        ))}

        {/* lap ruler */}
        {lapMarks.map((m) => (
          <div key={`${m.d}-${m.l}`} className="absolute top-0" style={{ left: pct(m.f) }}>
            <div className="h-2 w-px bg-[var(--line)]" />
            <span className="absolute -left-2 top-[-2px] font-mono text-[9px] text-[var(--muted)]">
              {m.l}
            </span>
          </div>
        ))}

        {/* playhead */}
        <div
          className="pointer-events-none absolute top-1 h-10 w-[2px] bg-[var(--text)]"
          style={{ left: pct(frame) }}
        >
          <div className="absolute -left-[3px] top-0 h-2 w-2 bg-[var(--text)]" />
        </div>

        <input
          type="range"
          min={0}
          max={Math.max(0, frames - 1)}
          step={1}
          value={Math.round(frame)}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="Scrub race timeline"
          aria-valuetext={`Lap ${currentLap || 1} of ${session.totalLaps}`}
          className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
        {/* opacity-0 hides the native focus ring, so put a visible one back */}
        <div className="pointer-events-none absolute inset-x-0 top-3 h-6 opacity-0 ring-2 ring-[var(--text)] peer-focus-visible:opacity-100" />
      </div>
    </div>
  );
}
