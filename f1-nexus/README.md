# F1 Nexus

Interactive Formula 1 race replay, live timing and telemetry — built from real session data.

Phase 1 implements the SRS hero feature end to end on Monaco 2024: a Canvas race replay with
playback and scrubbing, a live timing tower, and per-car telemetry.

## Running it

```bash
npm install
npm run prep 9523   # build the session data (first run pulls ~170 MB from OpenF1, several minutes)
npm run dev
```

`npm run prep` writes `public/sessions/9523.{bin,json}`, which are committed — deploys need
no prep step.

Raw upstream responses (~170 MB) are cached in the OS temp directory, **not** in the project:
this repo lives under OneDrive, where that much churn gets synced to the cloud and exhausts
the storage quota (which surfaces confusingly as `ENOSPC`). Set `F1_NEXUS_CACHE` to move it.
The cache makes re-running prep after a code change effectively free.

```bash
npm test        # resampler + binary format self-checks
npm run typecheck
```

## How it works

One race is roughly **140 MB of raw JSON** across ~600 OpenF1 requests — far too much to fetch
per scrub or ship to a browser. `scripts/prep.mjs` pulls it once, resamples every channel onto
a shared 2 Hz timebase, quantises it, and packs it into a **~5 MB binary**. The browser loads
that in a single request and scrubbing becomes an array index.

```
OpenF1  ──prep.mjs──>  public/sessions/9523.bin   ──>  typed arrays  ──>  Canvas @ 60fps
 (140MB)                (~5MB, one request)             (zero parsing)
```

- `lib/format.mjs` — the binary layout, imported by both the prep script and the app so the
  byte offsets are defined exactly once.
- `lib/session.ts` — loads and decodes a session; derives the circuit outline, flag periods,
  and lap/sector lookups.
- `lib/clock.ts` — playback clock. The current frame lives in a ref so the canvas can run at
  60 fps without re-rendering the timing tower on every animation frame.

### Things the data will surprise you with

These are all handled in `prep.mjs`, and each one was a real bug first:

- **The declared session window is wrong.** Monaco 2024 advertises 13:00–15:00; the race ran
  13:04–15:26. The timebase is derived from lap data, not `date_start`.
- **A red-flagged race restarts, and lap 1 is dated from the restart.** At Monaco that put the
  original start, the first-lap crash and the stoppage ~40 minutes *before* the first lap
  timestamp. The timebase reaches back to include them.
- **Position and interval are step functions**, reported only when they change. A driver who
  leads every lap emits one row, before the race starts. Expiring them erases the leader.
- **The circuit outline is free** — one flying lap's position trace *is* the track. No map
  asset is needed or used.

## Design

An instrument, not a dashboard. One rule governs the visual system: **colour is data, never
decoration**. All chrome is achromatic; the only saturated colour on screen is colour that
means something in the sport — FIA timing purple/green/yellow, flag red, Pirelli compound
colours, team identity. The page reads near-monochrome until something happens in the race.

## Not built yet

AI Race Engineer, strategy simulator, telemetry explorer charts, circuit/driver/weather
modules, historical browsing, live sessions. Each plugs into the data spine above.
