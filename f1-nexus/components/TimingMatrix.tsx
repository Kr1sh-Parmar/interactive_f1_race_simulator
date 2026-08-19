'use client';

import { useMemo } from 'react';
import { bestsAt, carAt, lapAt, stintAt, type Session } from '@/lib/session';

// Pirelli compound colours — semantic, like everything else with saturation on this page.
const COMPOUND: Record<string, string> = {
  SOFT: '#F42C2C',
  MEDIUM: '#FFD012',
  HARD: '#EDEDED',
  INTERMEDIATE: '#43B02A',
  WET: '#0067AD',
};

interface Props {
  session: Session;
  frame: number;
  selected: number | null;
  onSelect: (driver: number | null) => void;
}

/** Sector colouring follows F1 broadcast convention: session best, personal best, slower. */
function sectorClass(time: number | null, sessionBest: number, personalBest: number) {
  if (!time) return 'text-[var(--muted)]';
  if (time <= sessionBest) return 'text-[var(--purple)]';
  if (time <= personalBest) return 'text-[var(--green)]';
  return 'text-[var(--yellow)]';
}

export default function TimingMatrix({ session, frame, selected, onSelect }: Props) {
  const rows = useMemo(() => {
    const bests = bestsAt(session, frame);

    const list = session.drivers.map((d) => {
      const car = carAt(session, d.n, frame);
      const lap = lapAt(session, d.n, frame);
      const stint = lap ? stintAt(session, d.n, lap.l) : null;

      // Personal bests up to this point in the race, not the whole session.
      const pb = { s1: Infinity, s2: Infinity, s3: Infinity };
      for (const l of session.lapsByDriver.get(d.n) ?? []) {
        if (l.f > frame) break;
        if (l.s1 && l.s1 < pb.s1) pb.s1 = l.s1;
        if (l.s2 && l.s2 < pb.s2) pb.s2 = l.s2;
        if (l.s3 && l.s3 < pb.s3) pb.s3 = l.s3;
      }

      const retiredAt = session.retirement.get(d.n) ?? Infinity;
      return { d, car, lap, stint, pb, running: car !== null && frame < retiredAt, retiredAt };
    });

    // Running cars in race order; retirements behind them, latest retirement first.
    list.sort((a, b) => {
      if (a.running !== b.running) return a.running ? -1 : 1;
      if (!a.running) return b.retiredAt - a.retiredAt;
      const pa = a.car?.pos || 99;
      const pb2 = b.car?.pos || 99;
      if (pa !== pb2) return pa - pb2;
      return a.d.n - b.d.n;
    });

    return { list, bests };
  }, [session, frame]);

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-baseline justify-between border-b border-[var(--line)] px-3 py-2">
        <h2 className="font-mono text-[11px] uppercase tracking-widest text-[var(--muted)]">
          Live timing
        </h2>
        <span className="font-mono text-[10px] text-[var(--muted)]">
          {rows.list.filter((r) => r.running).length}/{session.drivers.length} running
        </span>
      </header>

      <div className="grid grid-cols-[1.6rem_3.3rem_1fr_2.6rem_2.6rem_2.6rem] gap-x-1 border-b border-[var(--line)] px-3 py-1.5 font-mono text-[9px] uppercase tracking-wider text-[var(--muted)]">
        <span>Pos</span>
        <span>Driver</span>
        <span className="text-right">Gap</span>
        <span className="text-right">S1</span>
        <span className="text-right">S2</span>
        <span className="text-right">S3</span>
      </div>

      <ol className="flex-1 overflow-y-auto">
        {rows.list.map(({ d, car, lap, stint, pb, running }) => {
          const isSel = selected === d.n;
          return (
            <li key={d.n}>
              <button
                type="button"
                onClick={() => onSelect(isSel ? null : d.n)}
                aria-pressed={isSel}
                className={`grid w-full grid-cols-[1.6rem_3.3rem_1fr_2.6rem_2.6rem_2.6rem] items-center gap-x-1 px-3 py-[5px] text-left font-mono text-[11px] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--text)] ${
                  isSel ? 'bg-[var(--line)]' : 'hover:bg-[var(--panel-2)]'
                } ${running ? '' : 'opacity-40'}`}
              >
                <span className="tabular-nums text-[var(--muted)]">
                  {running && car?.pos ? String(car.pos).padStart(2, '0') : '--'}
                </span>

                <span className="flex items-center gap-1.5">
                  <span className="h-3 w-[3px]" style={{ background: d.colour }} aria-hidden />
                  <span className="font-semibold text-[var(--text)]">{d.acr}</span>
                </span>

                <span className="flex items-center justify-end gap-1.5">
                  {running && stint && (
                    <span
                      className="h-2.5 w-2.5 rounded-full ring-1 ring-inset ring-black/40"
                      style={{ background: COMPOUND[stint.compound] ?? 'var(--muted)' }}
                      title={`${stint.compound}, ${stint.age + Math.max(0, (lap?.l ?? 0) - stint.from)} laps old`}
                    />
                  )}
                  <span className="tabular-nums text-[var(--text)]">
                    {!running ? 'OUT' : car?.pos === 1 ? 'LEADER' : car?.gap != null ? `+${car.gap.toFixed(1)}` : '--'}
                  </span>
                </span>

                {([
                  ['s1', lap?.s1 ?? null, rows.bests.s1, pb.s1],
                  ['s2', lap?.s2 ?? null, rows.bests.s2, pb.s2],
                  ['s3', lap?.s3 ?? null, rows.bests.s3, pb.s3],
                ] as const).map(([key, time, best, personal]) => (
                  <span
                    key={key}
                    className={`text-right tabular-nums ${
                      running ? sectorClass(time, best, personal) : 'text-[var(--muted)]'
                    }`}
                  >
                    {running && time ? time.toFixed(1) : '—'}
                  </span>
                ))}
              </button>
            </li>
          );
        })}
      </ol>

      <footer className="border-t border-[var(--line)] px-3 py-1.5 font-mono text-[9px] uppercase tracking-wider text-[var(--muted)]">
        <span className="text-[var(--purple)]">■</span> session best{' '}
        <span className="ml-2 text-[var(--green)]">■</span> personal best{' '}
        <span className="ml-2 text-[var(--yellow)]">■</span> slower
      </footer>
    </div>
  );
}
