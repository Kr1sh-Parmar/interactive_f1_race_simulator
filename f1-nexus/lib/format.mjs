// Binary session format. Shared by scripts/prep.mjs (writer) and lib/session.ts (reader)
// so the byte layout is defined exactly once.
//
// Structure-of-arrays, not array-of-structs: each channel is one contiguous block, so the
// browser gets real typed arrays and does zero parsing at load.
//
//   [16B header][x][y][speed][rpm][gap][throttle][brake][gear][drs][pos]
//
// Every block holds driverCount * frameCount elements, driver-major:
//   value for driver d at frame f  ->  block[d * frameCount + f]

export const MAGIC = 0x464e5831; // "1XNF" as LE u32 — sanity-checks .bin against .json
export const HEADER = 16;

// x/y sentinel: car is not on track (retired, in the garage, before the session started).
// Sits outside the quantised range on purpose so it can never collide with a real position.
export const NO_DATA = -32768;

// Gap to the race leader, in centiseconds. Lapped or unknown gets NO_GAP — the timing
// matrix renders that as "+1 LAP"/"--" rather than a bogus 655s.
export const NO_GAP = 65535;

// 16-bit channels first, so every Int16/Uint16 view lands on a 2-byte boundary.
export const CHANNELS = [
  ['x', Int16Array],
  ['y', Int16Array],
  ['speed', Uint16Array],
  ['rpm', Uint16Array],
  ['gap', Uint16Array],
  ['throttle', Uint8Array],
  ['brake', Uint8Array],
  ['gear', Uint8Array],
  ['drs', Uint8Array],
  ['pos', Uint8Array], // 0 = not classified / not running
];

/** Map a track coordinate into Int16, relative to the session bbox. ~8cm resolution. */
export function quantize(v, min, max) {
  if (v == null || !Number.isFinite(v)) return NO_DATA;
  const span = max - min;
  if (span <= 0) return 0;
  const t = (v - min) / span; // 0..1
  const q = Math.round(t * 65534) - 32767; // -32767..32767, leaves NO_DATA free
  return Math.max(-32767, Math.min(32767, q));
}

export function dequantize(q, min, max) {
  if (q === NO_DATA) return null;
  return min + ((q + 32767) / 65534) * (max - min);
}

export function byteLength(driverCount, frameCount) {
  const n = driverCount * frameCount;
  return HEADER + CHANNELS.reduce((sum, [, T]) => sum + n * T.BYTES_PER_ELEMENT, 0);
}

/**
 * @param {Record<string, ArrayLike<number>>} channels one entry per CHANNELS name
 * @returns {Uint8Array}
 */
export function pack(channels, driverCount, frameCount) {
  const n = driverCount * frameCount;
  const buf = new ArrayBuffer(byteLength(driverCount, frameCount));
  const head = new DataView(buf);
  head.setUint32(0, MAGIC, true);
  head.setUint16(4, 1, true); // format version
  head.setUint16(6, driverCount, true);
  head.setUint32(8, frameCount, true);

  let off = HEADER;
  for (const [name, T] of CHANNELS) {
    const src = channels[name];
    if (!src || src.length !== n) {
      throw new Error(`channel "${name}": expected ${n} values, got ${src ? src.length : 0}`);
    }
    new T(buf, off, n).set(src);
    off += n * T.BYTES_PER_ELEMENT;
  }
  return new Uint8Array(buf);
}

/**
 * @param {ArrayBuffer} arrayBuffer
 * @returns {{
 *   driverCount: number, frameCount: number,
 *   x: Int16Array, y: Int16Array,
 *   speed: Uint16Array, rpm: Uint16Array, gap: Uint16Array,
 *   throttle: Uint8Array, brake: Uint8Array, gear: Uint8Array,
 *   drs: Uint8Array, pos: Uint8Array,
 * }}
 */
export function unpack(arrayBuffer) {
  const head = new DataView(arrayBuffer);
  if (head.getUint32(0, true) !== MAGIC) throw new Error('not an F1 Nexus session file');
  const driverCount = head.getUint16(6, true);
  const frameCount = head.getUint32(8, true);
  const n = driverCount * frameCount;

  const expected = byteLength(driverCount, frameCount);
  if (arrayBuffer.byteLength !== expected) {
    throw new Error(`session file is ${arrayBuffer.byteLength}B, header implies ${expected}B`);
  }

  const out = { driverCount, frameCount };
  let off = HEADER;
  for (const [name, T] of CHANNELS) {
    out[name] = new T(arrayBuffer, off, n);
    off += n * T.BYTES_PER_ELEMENT;
  }
  return out;
}
