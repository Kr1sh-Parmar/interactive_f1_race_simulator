'use client';

import { carAt, fmtLapTime, lapAt, stintAt, type Session } from '@/lib/session';

const COMPOUND: Record<string, string> = {
  SOFT: '#F42C2C',
  MEDIUM: '#FFD012',
  HARD: '#EDEDED',
  INTERMEDIATE: '#43B02A',
  WET: '#0067AD',
};

// OpenF1 DRS codes: 10/12/14 open, 8 means the car is within a second and eligible.
const drsState = (code: number) =>
  code >= 10 ? 'ACTIVE' : code === 8 ? 'ELIGIBLE' : 'OFF';

function Bar({ label, value, max, unit, colour }: {
  label: string;
  value: number;
  max: number;
  unit?: string;
  colour: string;
}) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div className="flex items-center gap-2">
      <span className="w-14 shrink-0 font-mono text-[9px] uppercase tracking-wider text-[var(--muted)]">
        {label}
      </span>
      <div className="h-2 flex-1 bg-[var(--panel-2)]">
        <div className="h-full transition-[width] duration-100" style={{ width: `${pct}%`, background: colour }} />
      </div>
      <span className="w-16 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--text)]">
        {Math.round(value)}
        {unit && <span className="text-[var(--muted)]"> {unit}</span>}
      </span>
    </div>
  );
}

export default function CarTelemetry({
  session,
  frame,
  selected,
}: {
  session: Session;
  frame: number;
  selected: number | null;
}) {
  const driver = selected != null ? session.driverOf.get(selected) : null;
  const car = selected != null ? carAt(session, selected, frame) : null;
  const lap = selected != null ? lapAt(session, selected, frame) : null;
  const stint = driver && lap ? stintAt(session, driver.n, lap.l) : null;

  if (!driver) {
    return (
      <div className="px-4 py-6 font-mono text-[11px] text-[var(--muted)]">
        Select a car on the circuit map or in the timing tower to read its telemetry.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 px-4 py-2.5">
      <div className="flex items-center gap-3">
        <span className="h-5 w-1" style={{ background: driver.colour }} aria-hidden />
        <span className="font-mono text-sm font-semibold tracking-wide text-[var(--text)]">
          {driver.acr}
        </span>
        <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
          {driver.team}
        </span>
        {stint && (
          <span className="ml-auto flex items-center gap-1.5 font-mono text-[10px] text-[var(--muted)]">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ background: COMPOUND[stint.compound] ?? 'var(--muted)' }}
            />
            {stint.compound}
            <span className="text-[var(--text)]">
              {stint.age + Math.max(0, (lap?.l ?? stint.from) - stint.from)}L
            </span>
          </span>
        )}
      </div>

      {!car ? (
        <div className="py-3 font-mono text-[11px] text-[var(--muted)]">
          No signal — car is not on track at this point in the race.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-x-8 gap-y-1.5 md:grid-cols-2">
          <Bar label="Speed" value={car.speed} max={360} unit="km/h" colour="var(--text)" />
          <Bar label="RPM" value={car.rpm} max={15000} colour="var(--muted)" />
          <Bar label="Throttle" value={car.throttle} max={100} unit="%" colour="var(--green)" />
          <Bar label="Brake" value={car.brake} max={100} unit="%" colour="var(--red)" />

          <div className="col-span-full flex flex-wrap items-center gap-x-6 gap-y-1 pt-1 font-mono text-[10px] uppercase tracking-wider text-[var(--muted)]">
            <span>
              Gear <span className="ml-1 text-sm font-semibold tabular-nums text-[var(--text)]">{car.gear || '—'}</span>
            </span>
            <span>
              DRS{' '}
              <span
                className={`ml-1 font-semibold ${
                  drsState(car.drs) === 'ACTIVE' ? 'text-[var(--green)]' : 'text-[var(--text)]'
                }`}
              >
                {drsState(car.drs)}
              </span>
            </span>
            <span>
              Last lap <span className="ml-1 tabular-nums text-[var(--text)]">{fmtLapTime(lap?.dur)}</span>
            </span>
            <span>
              Lap <span className="ml-1 tabular-nums text-[var(--text)]">{lap?.l ?? '—'}</span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
