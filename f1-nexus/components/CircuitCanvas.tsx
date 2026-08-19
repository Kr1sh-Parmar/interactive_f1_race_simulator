'use client';

import { useEffect, useRef } from 'react';
import { NO_DATA } from '@/lib/format.mjs';
import type { Session } from '@/lib/session';

// Canvas can't read CSS custom properties, so the chrome tokens are mirrored here.
const TRACK_BED = '#1E252E';
const TRACK_EDGE = '#2C3542';
const NODE_OUTLINE = '#0B0E12';

interface Props {
  session: Session;
  frameRef: React.RefObject<number>;
  selected: number | null;
  onSelect: (driver: number | null) => void;
  reducedMotion: boolean;
}

export default function CircuitCanvas({
  session,
  frameRef,
  selected,
  onSelect,
  reducedMotion,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  // Screen positions from the last painted frame, so a click can hit-test what's visible.
  const hitsRef = useRef<{ n: number; sx: number; sy: number }[]>([]);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { bbox, frames, drivers, ch, outline, retirement } = session;
    const spanX = bbox.maxX - bbox.minX || 1;
    const spanY = bbox.maxY - bbox.minY || 1;

    let scale = 1;
    let ox = 0;
    let oy = 0;
    let width = 0;
    let height = 0;
    let trackPath: Path2D | null = null;

    // Uniform scale — quantisation normalises x and y independently, so the aspect ratio
    // has to be restored from the real bbox or the circuit comes out stretched.
    const layout = () => {
      const rect = wrap.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width;
      height = rect.height;
      if (width < 2 || height < 2) return;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const pad = 28;
      scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
      ox = (width - spanX * scale) / 2;
      oy = (height - spanY * scale) / 2;

      trackPath = null;
      if (outline.length > 1) {
        const p = new Path2D();
        outline.forEach((pt, i) => {
          const sx = (pt.x - bbox.minX) * scale + ox;
          const sy = height - ((pt.y - bbox.minY) * scale + oy);
          if (i === 0) p.moveTo(sx, sy);
          else p.lineTo(sx, sy);
        });
        p.closePath();
        trackPath = p;
      }
    };

    const readCar = (row: number, frame: number) => {
      const lo = Math.floor(frame);
      const i = row * frames + lo;
      if (ch.x[i] === NO_DATA) return null;

      let qx = ch.x[i];
      let qy = ch.y[i];
      if (!reducedMotion && lo + 1 < frames) {
        const j = i + 1;
        if (ch.x[j] !== NO_DATA) {
          const u = frame - lo;
          qx += (ch.x[j] - qx) * u;
          qy += (ch.y[j] - qy) * u;
        }
      }
      return {
        x: bbox.minX + ((qx + 32767) / 65534) * spanX,
        y: bbox.minY + ((qy + 32767) / 65534) * spanY,
      };
    };

    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      if (width < 2 || height < 2) return;

      ctx.clearRect(0, 0, width, height);

      if (trackPath) {
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = TRACK_BED;
        ctx.lineWidth = 11;
        ctx.stroke(trackPath);
        ctx.strokeStyle = TRACK_EDGE;
        ctx.lineWidth = 1;
        ctx.stroke(trackPath);
      }

      const frame = Math.max(0, Math.min(frames - 1, frameRef.current ?? 0));
      const hits: { n: number; sx: number; sy: number }[] = [];
      const sel = selectedRef.current;

      for (let row = 0; row < drivers.length; row++) {
        const d = drivers[row];
        // A retired car keeps transmitting from the garage; don't leave it parked on track.
        if (frame >= (retirement.get(d.n) ?? Infinity)) continue;
        const pos = readCar(row, frame);
        if (!pos) continue; // in the garage or no signal

        const sx = (pos.x - bbox.minX) * scale + ox;
        const sy = height - ((pos.y - bbox.minY) * scale + oy);
        hits.push({ n: d.n, sx, sy });

        const isSel = sel === d.n;
        const r = isSel ? 7 : 5;

        ctx.beginPath();
        ctx.arc(sx, sy, r + 1.5, 0, Math.PI * 2);
        ctx.fillStyle = NODE_OUTLINE;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fillStyle = d.colour;
        ctx.fill();

        if (isSel) {
          ctx.beginPath();
          ctx.arc(sx, sy, r + 5, 0, Math.PI * 2);
          ctx.strokeStyle = '#E6EAEF';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.font = '600 11px var(--font-mono), monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillStyle = '#E6EAEF';
          ctx.fillText(d.acr, sx, sy - r - 9);
        }
      }
      hitsRef.current = hits;
    };

    layout();
    raf = requestAnimationFrame(draw);

    const ro = new ResizeObserver(layout);
    ro.observe(wrap);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [session, frameRef, reducedMotion]);

  const pick = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;

    let best: { n: number; dist: number } | null = null;
    for (const h of hitsRef.current) {
      const dist = Math.hypot(h.sx - px, h.sy - py);
      if (dist < 16 && (!best || dist < best.dist)) best = { n: h.n, dist };
    }
    onSelect(best ? best.n : null);
  };

  return (
    <div ref={wrapRef} className="relative h-full w-full">
      <canvas
        ref={canvasRef}
        className="h-full w-full cursor-crosshair"
        onPointerDown={(e) => pick(e.clientX, e.clientY)}
        role="img"
        aria-label={`${session.circuit} circuit map with ${session.drivers.length} cars`}
      />
    </div>
  );
}
