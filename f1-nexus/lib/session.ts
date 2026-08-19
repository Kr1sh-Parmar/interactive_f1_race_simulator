import { unpack, NO_DATA, NO_GAP } from './format.mjs';

export interface Driver {
  n: number;
  acr: string;
  name: string;
  team: string;
  colour: string;
}

export interface Lap {
  d: number;
  l: number;
  f: number;
  s1: number | null;
  s2: number | null;
  s3: number | null;
  dur: number | null;
  pitOut?: boolean;
}

export interface Stint {
  d: number;
  from: number;
  to: number;
  compound: string;
  age: number;
}

export interface RaceEvent {
  f: number;
  cat: string;
  flag: string | null;
  scope: string | null;
  sector: number | null;
  d: number | null;
  msg: string;
}

export interface Manifest {
  sessionKey: number;
  year: number;
  name: string;
  circuit: string;
  country: string;
  location: string;
  t0: number;
  step: number;
  frames: number;
  bbox: { minX: number; maxX: number; minY: number; maxY: number };
  totalLaps: number;
  drivers: Driver[];
  laps: Lap[];
  stints: Stint[];
  pits: { d: number; f: number; lap: number; dur: number | null }[];
  events: RaceEvent[];
  weather: { f: number; air: number; track: number; rain: number; windSpeed: number }[];
}

/** Best sector times across the session as of a given lap index. */
interface Bests {
  s1: number;
  s2: number;
  s3: number;
}

export type TrackState = 'green' | 'yellow' | 'red' | 'sc' | 'chequered';

export interface FlagSegment {
  from: number;
  to: number;
  state: TrackState;
}

export interface Session extends Manifest {
  ch: ReturnType<typeof unpack>;
  /** driver number -> row index in the packed channels */
  index: Map<number, number>;
  driverOf: Map<number, Driver>;
  /** driver number -> that driver's laps, ordered by frame */
  lapsByDriver: Map<number, Lap[]>;
  /** every lap ordered by frame, with the running session best after each */
  lapTimeline: { f: number; bests: Bests }[];
  /** the circuit outline, in world coordinates, traced from the fastest lap */
  outline: { x: number; y: number }[];
  flagSegments: FlagSegment[];
  /** first frame with any car on track — the window is padded, so frame 0 can be empty */
  firstActiveFrame: number;
  /** driver number -> frame from which they are out. Infinity if they were classified. */
  retirement: Map<number, number>;
}

const dq = (q: number, min: number, max: number) => min + ((q + 32767) / 65534) * (max - min);

export async function loadSession(key: number): Promise<Session> {
  const [manifest, buf] = await Promise.all([
    fetch(`/sessions/${key}.json`).then((r) => {
      if (!r.ok) throw new Error(`session ${key} manifest: ${r.status}`);
      return r.json() as Promise<Manifest>;
    }),
    fetch(`/sessions/${key}.bin`).then((r) => {
      if (!r.ok) throw new Error(`session ${key} telemetry: ${r.status}`);
      return r.arrayBuffer();
    }),
  ]);

  const ch = unpack(buf);
  // The .bin and .json are written together; disagreeing means one is stale.
  if (ch.frameCount !== manifest.frames || ch.driverCount !== manifest.drivers.length) {
    throw new Error(
      `session ${key}: telemetry has ${ch.driverCount}x${ch.frameCount}, ` +
        `manifest expects ${manifest.drivers.length}x${manifest.frames}`,
    );
  }

  const index = new Map(manifest.drivers.map((d, i) => [d.n, i]));
  const driverOf = new Map(manifest.drivers.map((d) => [d.n, d]));

  const lapsByDriver = new Map<number, Lap[]>();
  for (const lap of manifest.laps) {
    const list = lapsByDriver.get(lap.d) ?? [];
    list.push(lap);
    lapsByDriver.set(lap.d, list);
  }
  for (const list of lapsByDriver.values()) list.sort((a, b) => a.f - b.f);

  return {
    ...manifest,
    ch,
    index,
    driverOf,
    lapsByDriver,
    lapTimeline: buildLapTimeline(manifest.laps),
    outline: buildOutline(manifest, ch, index),
    flagSegments: buildFlagSegments(manifest),
    firstActiveFrame: findFirstActive(manifest, ch),
    retirement: buildRetirements(manifest, ch, index, lapsByDriver),
  };
}

/**
 * A retired car keeps transmitting from the garage, so both position and gap keep reporting
 * stale values — the timing tower would show a crashed driver running 7s behind the leader.
 *
 * Lap data can't date the retirement either: at Monaco 2024 the four lap-1 retirements are
 * all recorded with a lap 1 that starts at the *restart*, ~40 minutes after they crashed.
 * The only honest signal is the last frame the car was actually moving.
 */
function buildRetirements(
  manifest: Manifest,
  ch: ReturnType<typeof unpack>,
  index: Map<number, number>,
  lapsByDriver: Map<number, Lap[]>,
): Map<number, number> {
  const out = new Map<number, number>();
  for (const d of manifest.drivers) {
    const laps = lapsByDriver.get(d.n) ?? [];
    const maxLap = laps.length ? laps[laps.length - 1].l : 0;

    // Classified finishers are never "out" — the whole field sits still under a red flag.
    if (maxLap >= manifest.totalLaps - 2) {
      out.set(d.n, Infinity);
      continue;
    }

    const row = index.get(d.n);
    if (row === undefined) {
      out.set(d.n, Infinity);
      continue;
    }
    let lastMoving = 0;
    for (let f = manifest.frames - 1; f >= 0; f--) {
      if (ch.speed[row * manifest.frames + f] > 30) {
        lastMoving = f;
        break;
      }
    }
    out.set(d.n, lastMoving + 60); // 30s of grace so a car limping to the pits doesn't flicker
  }
  return out;
}

function findFirstActive(manifest: Manifest, ch: ReturnType<typeof unpack>): number {
  for (let f = 0; f < manifest.frames; f++) {
    for (let d = 0; d < ch.driverCount; d++) {
      if (ch.x[d * manifest.frames + f] !== NO_DATA) return f;
    }
  }
  return 0;
}

/** Running session-best sectors, so the timing tower can colour a lap as of any frame. */
function buildLapTimeline(laps: Lap[]): { f: number; bests: Bests }[] {
  const sorted = [...laps].sort((a, b) => a.f - b.f);
  const out: { f: number; bests: Bests }[] = [];
  const best: Bests = { s1: Infinity, s2: Infinity, s3: Infinity };
  for (const lap of sorted) {
    if (lap.s1 && lap.s1 < best.s1) best.s1 = lap.s1;
    if (lap.s2 && lap.s2 < best.s2) best.s2 = lap.s2;
    if (lap.s3 && lap.s3 < best.s3) best.s3 = lap.s3;
    out.push({ f: lap.f, bests: { ...best } });
  }
  return out;
}

export function bestsAt(session: Session, frame: number): Bests {
  const tl = session.lapTimeline;
  if (!tl.length) return { s1: Infinity, s2: Infinity, s3: Infinity };
  let lo = 0;
  let hi = tl.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (tl[mid].f <= frame) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found < 0 ? { s1: Infinity, s2: Infinity, s3: Infinity } : tl[found].bests;
}

/** The most recently completed lap for a driver at a given frame. */
export function lapAt(session: Session, driver: number, frame: number): Lap | null {
  const laps = session.lapsByDriver.get(driver);
  if (!laps?.length) return null;
  let lo = 0;
  let hi = laps.length - 1;
  let found: Lap | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (laps[mid].f <= frame) {
      found = laps[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

export function stintAt(session: Session, driver: number, lapNumber: number): Stint | null {
  for (const s of session.stints) {
    if (s.d === driver && lapNumber >= s.from && lapNumber <= s.to) return s;
  }
  return null;
}

/**
 * The circuit outline is free: one flying lap's position trace *is* the track.
 * Picks the fastest clean lap so the racing line is tight rather than a pit-lap detour.
 */
function buildOutline(
  manifest: Manifest,
  ch: ReturnType<typeof unpack>,
  index: Map<number, number>,
): { x: number; y: number }[] {
  const candidates = manifest.laps
    .filter((l) => l.dur && !l.pitOut && index.has(l.d))
    .sort((a, b) => (a.dur ?? Infinity) - (b.dur ?? Infinity));
  if (!candidates.length) return [];

  const { bbox, frames } = manifest;
  for (const lap of candidates) {
    const row = index.get(lap.d)!;
    const start = lap.f;
    const end = Math.min(frames - 1, start + Math.ceil((lap.dur ?? 90) * (1000 / manifest.step)));
    const pts: { x: number; y: number }[] = [];
    for (let f = start; f <= end; f++) {
      const i = row * frames + f;
      const qx = ch.x[i];
      const qy = ch.y[i];
      if (qx === NO_DATA || qy === NO_DATA) continue;
      pts.push({ x: dq(qx, bbox.minX, bbox.maxX), y: dq(qy, bbox.minY, bbox.maxY) });
    }
    // A usable outline needs most of the lap present, not a handful of stray samples.
    if (pts.length > (end - start) * 0.8) return pts;
  }
  return [];
}

/**
 * Collapse race control messages into contiguous track-state bands for the race spine.
 * Only track-wide flags move the state; sector-local yellows would otherwise make the
 * whole race look yellow.
 */
function buildFlagSegments(manifest: Manifest): FlagSegment[] {
  // Race control reports events outside the replay window too; those would otherwise
  // latch a state at frame 0 and paint the whole race.
  const events = manifest.events
    .filter((e) => e.f >= 0 && e.f < manifest.frames)
    .sort((a, b) => a.f - b.f);

  const segments: FlagSegment[] = [];
  let state: TrackState = 'green';
  let from = 0;

  const push = (to: number, next: TrackState) => {
    if (next === state) return;
    if (to > from) segments.push({ from, to, state });
    from = to;
    state = next;
  };

  for (const e of events) {
    const msg = (e.msg ?? '').toUpperCase();
    const flag = (e.flag ?? '').toUpperCase();

    // Only an explicit deployment latches the safety car. Matching bare "SAFETY CAR" also
    // catches "ALL CARS MAY OVERTAKE THE SAFETY CAR" — a release — and never clears.
    if (msg.includes('SAFETY CAR')) {
      if (msg.includes('DEPLOYED')) push(e.f, 'sc');
      else if (msg.includes('IN THIS LAP') || msg.includes('ENDING') || msg.includes('MAY OVERTAKE')) {
        push(e.f, 'green');
      }
      continue;
    }
    // Sector-local yellows are constant at Monaco; only track-wide flags move the state.
    if (e.scope !== 'Track') continue;
    if (flag === 'RED') push(e.f, 'red');
    else if (flag === 'GREEN' || flag === 'CLEAR') push(e.f, 'green');
    else if (flag.includes('YELLOW')) push(e.f, 'yellow');
    else if (flag === 'CHEQUERED') push(e.f, 'chequered');
  }
  if (manifest.frames > from) segments.push({ from, to: manifest.frames, state });
  return segments.filter((s) => s.state !== 'green');
}

/** Read one driver's full state at a frame. Returns null when the car isn't on track. */
export function carAt(session: Session, driver: number, frame: number) {
  const row = session.index.get(driver);
  if (row === undefined) return null;
  const f = Math.max(0, Math.min(session.frames - 1, Math.round(frame)));
  const i = row * session.frames + f;
  const { ch, bbox } = session;
  if (ch.x[i] === NO_DATA) return null;
  return {
    x: dq(ch.x[i], bbox.minX, bbox.maxX),
    y: dq(ch.y[i], bbox.minY, bbox.maxY),
    speed: ch.speed[i],
    rpm: ch.rpm[i],
    throttle: ch.throttle[i],
    brake: ch.brake[i],
    gear: ch.gear[i],
    drs: ch.drs[i],
    pos: ch.pos[i],
    gap: ch.gap[i] === NO_GAP ? null : ch.gap[i] / 100,
  };
}

export const frameToClock = (session: Manifest, frame: number) => {
  const secs = Math.max(0, frame * session.step) / 1000;
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

export const fmtLapTime = (secs: number | null | undefined) => {
  if (!secs || !Number.isFinite(secs)) return '—';
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? `${m}:${s.toFixed(3).padStart(6, '0')}` : s.toFixed(3);
};
