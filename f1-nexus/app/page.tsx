'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import CarTelemetry from '@/components/CarTelemetry';
import CircuitCanvas from '@/components/CircuitCanvas';
import TimelineScrubber from '@/components/TimelineScrubber';
import TimingMatrix from '@/components/TimingMatrix';
import { useReducedMotion, useReplay } from '@/lib/clock';
import { carAt, frameToClock, loadSession, type Session } from '@/lib/session';

const SESSION_KEY = 9523; // Monaco 2024 — Race

export default function Page() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadSession(SESSION_KEY)
      .then((s) => !cancelled && setSession(s))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) {
    return (
      <main className="flex h-dvh items-center justify-center p-8">
        <div className="max-w-md font-mono text-sm">
          <p className="mb-2 text-[var(--red)]">Session failed to load.</p>
          <p className="text-[var(--muted)]">{error}</p>
          <p className="mt-4 text-[var(--muted)]">
            Run <span className="text-[var(--text)]">node scripts/prep.mjs {SESSION_KEY}</span> to
            build the session data.
          </p>
        </div>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="flex h-dvh items-center justify-center">
        <p className="font-mono text-xs uppercase tracking-widest text-[var(--muted)]">
          Loading telemetry…
        </p>
      </main>
    );
  }

  return <RaceControl session={session} />;
}

function RaceControl({ session }: { session: Session }) {
  // ?f=<frame>&d=<car number> deep-links straight to a moment — the point of the whole
  // incident-investigation flow is being able to hand someone the lap where it happened.
  const start = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const f = Number(params.get('f'));
    const frame =
      params.get('f') && Number.isFinite(f)
        ? Math.max(0, Math.min(session.frames - 1, f))
        : session.firstActiveFrame;

    const d = Number(params.get('d'));
    const asked = session.driverOf.has(d) ? d : null;
    // Otherwise open on the leader, so the telemetry panel is never a dead zone.
    const leader = session.drivers.find((x) => carAt(session, x.n, frame)?.pos === 1);
    return { frame, driver: asked ?? leader?.n ?? session.drivers[0]?.n ?? null };
  }, [session]);

  const { frameRef, displayFrame, playing, setPlaying, speed, setSpeed, seek } = useReplay(
    session.frames,
    session.step,
    start.frame,
  );
  const reducedMotion = useReducedMotion();
  const [selected, setSelected] = useState<number | null>(start.driver);

  // Space is the transport control everywhere else in video; keep it here too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'BUTTON') return;
      e.preventDefault();
      setPlaying((p) => !p);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPlaying]);

  const jump = useCallback(
    (dir: 1 | -1) => {
      const events = session.events.filter(
        (e) => (e.flag || e.cat === 'SafetyCar') && e.f >= 0 && e.f < session.frames,
      );
      const next =
        dir === 1
          ? events.find((e) => e.f > displayFrame + 2)
          : [...events].reverse().find((e) => e.f < displayFrame - 2);
      if (next) seek(next.f);
    },
    [session.events, displayFrame, seek],
  );

  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-[var(--bg)]">
      <header className="flex shrink-0 items-center justify-between border-b border-[var(--line)] px-4 py-2">
        <h1 className="flex items-baseline gap-2 font-mono text-[11px] uppercase tracking-[0.2em]">
          <span className="font-semibold text-[var(--text)]">F1 Nexus</span>
          <span className="text-[var(--muted)]">// Race Control</span>
        </h1>
        <div className="flex items-baseline gap-4 font-mono text-[11px]">
          <span className="text-[var(--text)]">
            {session.location} {session.year}
          </span>
          <span className="hidden text-[var(--muted)] sm:inline">{session.name}</span>
          <span className="tabular-nums text-[var(--muted)]">
            {frameToClock(session, displayFrame)}
          </span>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <section className="relative min-h-[280px] flex-1 lg:min-h-0">
          <CircuitCanvas
            session={session}
            frameRef={frameRef}
            selected={selected}
            onSelect={setSelected}
            reducedMotion={reducedMotion}
          />
        </section>

        <aside className="h-[38vh] shrink-0 border-t border-[var(--line)] bg-[var(--panel)] lg:h-auto lg:w-[21rem] lg:border-l lg:border-t-0">
          <TimingMatrix
            session={session}
            frame={displayFrame}
            selected={selected}
            onSelect={setSelected}
          />
        </aside>
      </div>

      <section className="shrink-0 border-t border-[var(--line)] bg-[var(--panel)]">
        <TimelineScrubber session={session} frame={displayFrame} onSeek={seek} />

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] px-4 py-2">
          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            className="w-20 border border-[var(--line)] px-3 py-1 font-mono text-[11px] uppercase tracking-wider text-[var(--text)] hover:bg-[var(--panel-2)]"
            aria-label={playing ? 'Pause replay' : 'Play replay'}
          >
            {playing ? 'Pause' : 'Play'}
          </button>

          <div className="flex" role="group" aria-label="Playback speed">
            {[1, 2, 4, 8].map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSpeed(s)}
                aria-pressed={speed === s}
                className={`border border-[var(--line)] px-2.5 py-1 font-mono text-[11px] ${
                  speed === s
                    ? 'bg-[var(--line)] text-[var(--text)]'
                    : 'text-[var(--muted)] hover:bg-[var(--panel-2)]'
                } ${s === 1 ? '' : '-ml-px'}`}
              >
                {s}x
              </button>
            ))}
          </div>

          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => jump(-1)}
              className="border border-[var(--line)] px-2.5 py-1 font-mono text-[11px] text-[var(--muted)] hover:bg-[var(--panel-2)] hover:text-[var(--text)]"
            >
              ← Prev flag
            </button>
            <button
              type="button"
              onClick={() => jump(1)}
              className="border border-[var(--line)] px-2.5 py-1 font-mono text-[11px] text-[var(--muted)] hover:bg-[var(--panel-2)] hover:text-[var(--text)]"
            >
              Next flag →
            </button>
          </div>

          <span className="ml-auto hidden font-mono text-[10px] text-[var(--muted)] sm:inline">
            Space to play · ← → to scrub
          </span>
        </div>
      </section>

      {/* sizes to its content — a fixed height clipped the gear/DRS row */}
      <section className="shrink-0 border-t border-[var(--line)] bg-[var(--panel)]">
        <CarTelemetry session={session} frame={displayFrame} selected={selected} />
      </section>
    </main>
  );
}
