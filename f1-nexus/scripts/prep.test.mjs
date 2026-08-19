#!/usr/bin/env node
// Self-check for the two pieces of prep.mjs that can silently corrupt a session:
// the binary round-trip and the resampler. No framework — node scripts/prep.test.mjs
//
// If quantisation, channel offsets, or the resample walk break, this fails loudly.

import assert from 'node:assert/strict';
import {
  CHANNELS, NO_DATA, NO_GAP, quantize, dequantize, pack, unpack, byteLength,
} from '../lib/format.mjs';

const DRIVERS = 3;
const FRAMES = 50;
const N = DRIVERS * FRAMES;

// --- quantisation round-trips within its stated resolution -----------------------------
{
  const min = -7704, max = 12000; // a Monaco-ish span
  const span = max - min;
  let worst = 0;
  for (let i = 0; i <= 1000; i++) {
    const v = min + (span * i) / 1000;
    const back = dequantize(quantize(v, min, max), min, max);
    worst = Math.max(worst, Math.abs(back - v));
  }
  // 65534 steps across the span — the error must stay under one step.
  assert.ok(worst <= span / 65534, `quantise error ${worst} exceeds one step`);
  assert.equal(quantize(NaN, min, max), NO_DATA, 'NaN must map to the sentinel');
  assert.equal(quantize(null, min, max), NO_DATA, 'null must map to the sentinel');
  assert.equal(dequantize(NO_DATA, min, max), null, 'sentinel must survive the round trip');

  // A degenerate bbox (single stationary point) must not divide by zero.
  assert.equal(quantize(5, 5, 5), 0);
  console.log('  ok  quantisation round-trips and sentinels hold');
}

// --- the sentinel can never collide with a real coordinate -----------------------------
{
  const min = -1e6, max = 1e6;
  for (let i = 0; i <= 10000; i++) {
    const q = quantize(min + ((max - min) * i) / 10000, min, max);
    assert.notEqual(q, NO_DATA, 'a real coordinate quantised onto the NO_DATA sentinel');
    assert.ok(q >= -32767 && q <= 32767, `quantised ${q} outside Int16 range`);
  }
  console.log('  ok  no real coordinate collides with NO_DATA');
}

// --- pack/unpack preserves every channel at every index --------------------------------
{
  const ch = Object.fromEntries(CHANNELS.map(([name, T]) => [name, new T(N)]));
  // Distinct, channel-specific patterns so a wrong offset shows up as a mismatch
  // rather than coincidentally matching a neighbouring block.
  CHANNELS.forEach(([name, T], c) => {
    const max = T === Int16Array ? 32767 : T.BYTES_PER_ELEMENT === 2 ? 65534 : 255;
    for (let i = 0; i < N; i++) ch[name][i] = (i * 7 + c * 13) % max;
  });
  ch.x[0] = NO_DATA;
  ch.y[0] = NO_DATA;
  ch.gap[0] = NO_GAP;

  const bin = pack(ch, DRIVERS, FRAMES);
  assert.equal(bin.byteLength, byteLength(DRIVERS, FRAMES), 'packed size disagrees with byteLength');

  // Copy into a standalone buffer — mimics what arrayBuffer() hands the browser.
  const copy = bin.slice().buffer;
  const got = unpack(copy);

  assert.equal(got.driverCount, DRIVERS);
  assert.equal(got.frameCount, FRAMES);
  for (const [name] of CHANNELS) {
    for (let i = 0; i < N; i++) {
      assert.equal(got[name][i], ch[name][i], `channel ${name} differs at index ${i}`);
    }
  }
  assert.equal(got.x[0], NO_DATA);
  assert.equal(got.gap[0], NO_GAP);
  console.log('  ok  pack/unpack preserves all channels and sentinels');
}

// --- driver-major indexing keeps drivers from bleeding into each other -----------------
{
  const ch = Object.fromEntries(CHANNELS.map(([name, T]) => [name, new T(N)]));
  for (let d = 0; d < DRIVERS; d++) {
    for (let f = 0; f < FRAMES; f++) ch.speed[d * FRAMES + f] = (d + 1) * 100;
  }
  const got = unpack(pack(ch, DRIVERS, FRAMES).slice().buffer);
  for (let d = 0; d < DRIVERS; d++) {
    for (let f = 0; f < FRAMES; f++) {
      assert.equal(got.speed[d * FRAMES + f], (d + 1) * 100, `driver ${d} frame ${f} bled`);
    }
  }
  console.log('  ok  driver-major layout indexes cleanly');
}

// --- a corrupt or mismatched file is rejected rather than silently misread -------------
{
  const ch = Object.fromEntries(CHANNELS.map(([name, T]) => [name, new T(N)]));
  const bin = pack(ch, DRIVERS, FRAMES);

  assert.throws(() => unpack(new ArrayBuffer(64)), /not an F1 Nexus session file/);
  // Truncation is the realistic failure: a half-written or half-downloaded .bin.
  assert.throws(() => unpack(bin.slice(0, bin.byteLength - 10).buffer), /header implies/);
  assert.throws(() => pack({ x: new Int16Array(3) }, DRIVERS, FRAMES), /expected/);
  console.log('  ok  corrupt and truncated files are rejected');
}

// --- the resampler: hold, interpolate, and expire ---------------------------------------
// Mirrors prep.mjs's resample so the walk logic is covered without a network round trip.
function resample(samples, t0, frames, keys, { lerp = false, maxAge = 2000, step = 500 } = {}) {
  const out = {};
  for (const k of keys) out[k] = new Float64Array(frames).fill(NaN);
  if (!samples.length) return out;
  let i = 0;
  for (let f = 0; f < frames; f++) {
    const t = t0 + f * step;
    while (i + 1 < samples.length && samples[i + 1].t <= t) i++;
    const a = samples[i];
    if (a.t > t) continue;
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

{
  // Samples at 0ms and 1000ms; frames land every 500ms.
  const s = [{ t: 0, v: 0 }, { t: 1000, v: 100 }];
  const { v } = resample(s, 0, 4, ['v'], { lerp: true });
  assert.equal(v[0], 0, 'frame on the first sample');
  assert.equal(v[1], 50, 'frame between samples must interpolate');
  assert.equal(v[2], 100, 'frame on the second sample');
  // Past the last sample but still inside maxAge → hold, not extrapolate.
  assert.equal(v[3], 100, 'must hold rather than extrapolate past the end');

  // Frames before the first sample stay missing.
  const early = resample([{ t: 5000, v: 9 }], 0, 4, ['v'], { lerp: true });
  assert.ok(early.v.every(Number.isNaN), 'frames before the first sample must stay NaN');

  // A car that stops transmitting (retires) must expire, not freeze forever.
  const stale = resample([{ t: 0, v: 7 }], 0, 10, ['v'], { maxAge: 2000 });
  assert.equal(stale.v[0], 7);
  assert.equal(stale.v[4], 7, 'still fresh at exactly maxAge');
  assert.ok(Number.isNaN(stale.v[5]), 'a retired car must expire instead of freezing');

  // Regression: position and interval are step functions reported only on change. A driver
  // who leads every lap emits one row before the race even starts; expiring it erased the
  // leader from the timing tower entirely. maxAge: Infinity must hold it forever.
  const held = resample([{ t: -5_000_000, v: 1 }], 0, 20, ['v'], { maxAge: Infinity });
  assert.ok(held.v.every((x) => x === 1), 'a step-function channel must hold indefinitely');

  // A long gap between samples must not interpolate across it.
  const gapped = resample([{ t: 0, v: 0 }, { t: 60_000, v: 100 }], 0, 6, ['v'], { lerp: true, maxAge: 2000 });
  assert.equal(gapped.v[0], 0);
  assert.ok(Number.isNaN(gapped.v[5]), 'must not interpolate across a long dropout');
  console.log('  ok  resampler interpolates, holds, and expires correctly');
}

console.log('\nall prep checks passed\n');
