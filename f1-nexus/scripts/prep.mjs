#!/usr/bin/env node
// Ingestion pipeline: pull one session from OpenF1, resample every channel onto a shared
// 2 Hz timebase, quantise, and pack it into public/sessions/<key>.{bin,json}.
//
//   node scripts/prep.mjs 9523      # Monaco 2024 Race
//
// Why offline: one race is ~140 MB of raw JSON across ~500 upstream requests. Prepped once,
// it becomes a ~4 MB binary the browser loads in a single request and scrubs by array index.
// Raw responses are cached under .cache/ so re-runs are free.

import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANNELS, NO_DATA, NO_GAP, quantize, pack } from '../lib/format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Deliberately outside the project: the raw pull is ~170 MB, and this repo lives in a
// OneDrive folder where that gets synced to the cloud and blows the storage quota.
// Override with F1_NEXUS_CACHE if you want it somewhere else.
const CACHE = process.env.F1_NEXUS_CACHE ?? path.join(os.tmpdir(), 'f1-nexus-cache');
const OUT = path.join(ROOT, 'public', 'sessions');
const API = 'https://api.openf1.org/v1/';

const STEP = 500; // ms per frame → 2 Hz
const WINDOW = 10 * 60_000; // upstream fetch chunk
const SAMPLE_GAP = 2_000; // telemetry older than this is treated as missing
// Position and interval are reported only when they *change*, so they are step functions:
// a driver who holds station all race emits one row. Expiring them loses the leader.
const HOLD = Infinity;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ms = (iso) => new Date(iso).getTime();
// OpenF1 wants a naive ISO timestamp — a trailing Z makes it return nothing.
const stamp = (t) => new Date(t).toISOString().slice(0, -1);

async function get(query) {
  const file = path.join(CACHE, createHash('sha1').update(query).digest('hex').slice(0, 16) + '.json');
  if (existsSync(file)) return JSON.parse(await readFile(file, 'utf8'));

  // Everything network-facing retries, including the body read: on a long pull OpenF1 both
  // throttles (429) and drops connections mid-stream, and a terminated body throws from
  // res.json() rather than from fetch().
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(API + query);
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`${res.status} from upstream`);
      }
      if (!res.ok) throw new Error(`${res.status} ${query}`);

      const json = await res.json();
      // A miss comes back as {"detail":"No results found."} rather than an empty array.
      const rows = Array.isArray(json) ? json : [];
      await writeFile(file, JSON.stringify(rows));
      // Throttle only real network calls, so a fully cached re-run stays instant.
      await sleep(250);
      return rows;
    } catch (err) {
      if (attempt >= 8) throw new Error(`${err.message} after ${attempt} retries: ${query}`);
      await sleep(Math.min(60_000, 2000 * 2 ** attempt));
    }
  }
}

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  let done = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
      done++;
      if (done % 5 === 0 || done === items.length) {
        process.stdout.write(`\r    ${done}/${items.length} requests`);
      }
    }
  });
  await Promise.all(workers);
  process.stdout.write('\n');
  return out;
}

/**
 * Resample irregular samples onto the frame grid.
 * Linear interpolation for continuous channels (position), zero-order hold for the rest.
 * Anything staler than maxAge stays NaN so it packs as a sentinel rather than a stale lie.
 */
function resample(samples, t0, frames, keys, { lerp = false, maxAge = SAMPLE_GAP } = {}) {
  const out = {};
  for (const k of keys) out[k] = new Float64Array(frames).fill(NaN);
  if (!samples.length) return out;

  let i = 0;
  for (let f = 0; f < frames; f++) {
    const t = t0 + f * STEP;
    while (i + 1 < samples.length && samples[i + 1].t <= t) i++;
    const a = samples[i];
    if (a.t > t) continue; // frame precedes the first sample

    const b = samples[i + 1];
    if (lerp && b && b.t - a.t <= maxAge) {
      const u = (t - a.t) / (b.t - a.t);
      for (const k of keys) {
        if (a[k] == null || b[k] == null) continue;
        out[k][f] = a[k] + (b[k] - a[k]) * u;
      }
    } else if (t - a.t <= maxAge) {
      for (const k of keys) if (a[k] != null) out[k][f] = a[k];
    }
  }
  return out;
}

// gap_to_leader is a number, or a string like "+1 LAP" once a car is lapped.
function parseGap(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const n = Number.parseFloat(v);
    if (Number.isFinite(n) && !v.toUpperCase().includes('LAP')) return n;
  }
  return null;
}

async function main() {
  const sessionKey = Number(process.argv[2] ?? 9523);
  await mkdir(CACHE, { recursive: true });
  await mkdir(OUT, { recursive: true });

  console.log(`\nF1 Nexus — preparing session ${sessionKey}`);

  const [session] = await get(`sessions?session_key=${sessionKey}`);
  if (!session) throw new Error(`no session ${sessionKey}`);
  console.log(`  ${session.country_name} ${session.year} — ${session.session_name}`);

  // Dedupe: /drivers can repeat a driver across a session.
  const drivers = [...new Map(
    (await get(`drivers?session_key=${sessionKey}`)).map((d) => [d.driver_number, d]),
  ).values()].sort((a, b) => a.driver_number - b.driver_number);

  const laps = await get(`laps?session_key=${sessionKey}`);

  // --- session-wide context (small, one request each, no date filter) ----------------
  const [stints, pits, raceControl, positions, intervals, weather] = await Promise.all([
    get(`stints?session_key=${sessionKey}`),
    get(`pit?session_key=${sessionKey}`),
    get(`race_control?session_key=${sessionKey}`),
    get(`position?session_key=${sessionKey}`),
    get(`intervals?session_key=${sessionKey}`),
    get(`weather?session_key=${sessionKey}`),
  ]);

  // The declared session window is unreliable — Monaco 2024 advertises 13:00–15:00 but the
  // race ran 13:04–15:26. Derive the timebase from when cars were actually lapping.
  const lapStarts = laps.map((l) => l.date_start).filter(Boolean).map(ms);
  const firstLap = lapStarts.length ? Math.min(...lapStarts) : ms(session.date_start);

  // A red-flagged race restarts, and OpenF1 dates lap 1 from the *restart*. At Monaco 2024
  // that put the original start, the first-lap crash and the stoppage ~40 min before the
  // first lap timestamp — i.e. outside the replay entirely. Reach back to cover them.
  const redFlag = raceControl
    .filter((r) => r.scope === 'Track' && (r.flag ?? '').toUpperCase() === 'RED')
    .map((r) => ms(r.date))
    .filter((t) => t < firstLap && t > firstLap - 2 * 60 * 60_000);

  const t0 = (redFlag.length ? Math.min(...redFlag) : firstLap) - 120_000;
  const tEnd = (lapStarts.length ? Math.max(...lapStarts) : ms(session.date_end)) + 240_000;
  const frames = Math.ceil((tEnd - t0) / STEP);
  console.log(`  ${stamp(t0)} → ${stamp(tEnd)}  (${frames} frames @ ${1000 / STEP} Hz)`);
  if (redFlag.length) console.log(`  red flag before lap 1 — timebase extended to cover the original start`);

  // --- per-driver telemetry (the bulk) ----------------------------------------------
  const windows = [];
  for (let s = t0; s < tEnd; s += WINDOW) windows.push([s, Math.min(s + WINDOW, tEnd)]);

  const jobs = [];
  for (const d of drivers) {
    for (const [s, e] of windows) {
      for (const ep of ['location', 'car_data']) {
        jobs.push({ n: d.driver_number, ep, s, e });
      }
    }
  }
  console.log(`  fetching telemetry: ${drivers.length} drivers x ${windows.length} windows`);
  const fetched = await pool(jobs, 2, (j) =>
    get(`${j.ep}?session_key=${sessionKey}&driver_number=${j.n}&date>=${stamp(j.s)}&date<${stamp(j.e)}`),
  );

  const byDriver = new Map(drivers.map((d) => [d.driver_number, { location: [], car_data: [] }]));
  fetched.forEach((rows, i) => {
    const bucket = byDriver.get(jobs[i].n);
    for (const r of rows) bucket[jobs[i].ep].push(r);
  });

  // --- resample everything onto the shared grid --------------------------------------
  const byNumber = (rows) => {
    const m = new Map();
    for (const r of rows) {
      if (!m.has(r.driver_number)) m.set(r.driver_number, []);
      m.get(r.driver_number).push(r);
    }
    for (const list of m.values()) list.sort((a, b) => ms(a.date) - ms(b.date));
    return m;
  };
  const posByDriver = byNumber(positions);
  const itvByDriver = byNumber(intervals);

  const perDriver = [];
  for (const d of drivers) {
    const raw = byDriver.get(d.driver_number);
    const loc = raw.location
      .map((r) => ({ t: ms(r.date), x: r.x, y: r.y }))
      .sort((a, b) => a.t - b.t);
    const car = raw.car_data
      .map((r) => ({
        t: ms(r.date),
        speed: r.speed, rpm: r.rpm, throttle: r.throttle,
        brake: r.brake, gear: r.n_gear, drs: r.drs,
      }))
      .sort((a, b) => a.t - b.t);

    perDriver.push({
      driver: d,
      ...resample(loc, t0, frames, ['x', 'y'], { lerp: true }),
      ...resample(car, t0, frames, ['speed', 'rpm', 'throttle', 'brake', 'gear', 'drs']),
      ...resample(
        (posByDriver.get(d.driver_number) ?? []).map((r) => ({ t: ms(r.date), pos: r.position })),
        t0, frames, ['pos'], { maxAge: HOLD },
      ),
      ...resample(
        (itvByDriver.get(d.driver_number) ?? []).map((r) => ({ t: ms(r.date), gap: parseGap(r.gap_to_leader) })),
        t0, frames, ['gap'], { maxAge: HOLD },
      ),
    });
  }

  // Track bbox drives quantisation, so it must span every point we intend to keep.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of perDriver) {
    for (let f = 0; f < frames; f++) {
      const x = p.x[f], y = p.y[f];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) throw new Error('no position data — cannot build a replay');

  // --- pack -------------------------------------------------------------------------
  const n = drivers.length * frames;
  const ch = Object.fromEntries(CHANNELS.map(([name, T]) => [name, new T(n)]));
  ch.x.fill(NO_DATA);
  ch.y.fill(NO_DATA);
  ch.gap.fill(NO_GAP);

  const clamp = (v, max) => (Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v))) : 0);

  perDriver.forEach((p, di) => {
    const base = di * frames;
    for (let f = 0; f < frames; f++) {
      const i = base + f;
      if (Number.isFinite(p.x[f]) && Number.isFinite(p.y[f])) {
        ch.x[i] = quantize(p.x[f], minX, maxX);
        ch.y[i] = quantize(p.y[f], minY, maxY);
      }
      ch.speed[i] = clamp(p.speed[f], 65534);
      ch.rpm[i] = clamp(p.rpm[f], 65534);
      ch.throttle[i] = clamp(p.throttle[f], 255);
      ch.brake[i] = clamp(p.brake[f], 255);
      ch.gear[i] = clamp(p.gear[f], 255);
      ch.drs[i] = clamp(p.drs[f], 255);
      ch.pos[i] = clamp(p.pos[f], 255);
      if (Number.isFinite(p.gap[f])) {
        ch.gap[i] = Math.max(0, Math.min(NO_GAP - 1, Math.round(p.gap[f] * 100)));
      }
    }
  });

  const bin = pack(ch, drivers.length, frames);
  const frameOf = (iso) => Math.round((ms(iso) - t0) / STEP);

  const manifest = {
    sessionKey,
    year: session.year,
    name: session.session_name,
    circuit: session.circuit_short_name,
    country: session.country_name,
    location: session.location,
    t0,
    step: STEP,
    frames,
    bbox: { minX, maxX, minY, maxY },
    totalLaps: laps.reduce((m, l) => Math.max(m, l.lap_number ?? 0), 0),
    drivers: drivers.map((d) => ({
      n: d.driver_number,
      acr: d.name_acronym,
      name: d.full_name,
      team: d.team_name,
      colour: `#${d.team_colour ?? '888888'}`,
    })),
    laps: laps
      .filter((l) => l.date_start)
      .map((l) => ({
        d: l.driver_number,
        l: l.lap_number,
        f: frameOf(l.date_start),
        s1: l.duration_sector_1 ?? null,
        s2: l.duration_sector_2 ?? null,
        s3: l.duration_sector_3 ?? null,
        dur: l.lap_duration ?? null,
        pitOut: l.is_pit_out_lap || undefined,
      })),
    stints: stints.map((s) => ({
      d: s.driver_number,
      from: s.lap_start,
      to: s.lap_end,
      compound: s.compound,
      age: s.tyre_age_at_start ?? 0,
    })),
    pits: pits.map((p) => ({
      d: p.driver_number,
      f: frameOf(p.date),
      lap: p.lap_number,
      dur: p.pit_duration ?? null,
    })),
    events: raceControl.map((r) => ({
      f: frameOf(r.date),
      cat: r.category,
      flag: r.flag ?? null,
      scope: r.scope ?? null,
      sector: r.sector ?? null,
      d: r.driver_number ?? null,
      msg: r.message,
    })),
    weather: weather.map((w) => ({
      f: frameOf(w.date),
      air: w.air_temperature,
      track: w.track_temperature,
      humidity: w.humidity,
      rain: w.rainfall,
      windDir: w.wind_direction,
      windSpeed: w.wind_speed,
    })),
  };

  await writeFile(path.join(OUT, `${sessionKey}.bin`), bin);
  await writeFile(path.join(OUT, `${sessionKey}.json`), JSON.stringify(manifest));

  const mb = (b) => (b / 1e6).toFixed(2) + ' MB';
  console.log(`
  drivers   ${drivers.length}
  frames    ${frames}
  bbox      x [${minX}, ${maxX}]  y [${minY}, ${maxY}]
  laps      ${manifest.laps.length} rows, ${manifest.totalLaps} total
  events    ${manifest.events.length}
  bin       ${mb(bin.byteLength)}
  manifest  ${mb(JSON.stringify(manifest).length)}
  → public/sessions/${sessionKey}.{bin,json}
`);
}

main().catch((err) => {
  console.error('\nprep failed:', err.message);
  process.exit(1);
});
