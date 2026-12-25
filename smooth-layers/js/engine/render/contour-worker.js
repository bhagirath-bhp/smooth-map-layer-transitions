// Blend two pressure grids index by index, then re-contour. Runs off the main thread.
// in : { aId, bId, a?, b?, width, height, f, iso (hPa), geom: { w, n, dx, dy } }   (a/b sent once per grid id)
// out: { key, iso, xs: Float32Array, ys: Float32Array (mercator 0..1), starts: Int32Array, major: Uint8Array, levels: Float32Array (hPa per line), isoMs }

import { isolines } from '../../isolines.js';
import { latToWorldY } from '../../mercator.js';

const CACHE = 12; // must equal CACHE in contours-canvas.js (same FIFO on both sides)
const grids = new Map();

self.onmessage = (e) => {
  const m = e.data;
  if (m.a) put(m.aId, m.a);
  if (m.b) put(m.bId, m.b);
  const a = grids.get(m.aId), b = grids.get(m.bId);
  if (!a || !b) { self.postMessage({ key: m.key, miss: true }); return; }

  const t0 = performance.now();
  const { width: W, height: H, f, geom } = m;
  const n = W * H;
  const v = new Float32Array(n);
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = a[i] + (b[i] - a[i]) * f;
    v[i] = x;
    if (x < min) min = x;
    if (x > max) max = x;
  }
  // levels: base 1000, interval m.iso, major every 20
  const iso = m.iso || 4;
  const xs = [], ys = [], starts = [], major = [], levels = [];
  for (let l = Math.ceil((min - 1000) / iso) * iso + 1000; l <= max; l += iso) {
    const isMajor = (((l - 1000) % 20) + 20) % 20 === 0;
    for (const line of isolines(v, W, H, l)) {
      if (line.length < 2) continue;
      starts.push(xs.length);
      major.push(isMajor ? 1 : 0);
      levels.push(l);
      for (const [gx, gy] of line) {
        xs.push((geom.w + gx * geom.dx + 180) / 360);   // unwrapped lng → mercator x (0..1, may exceed)
        ys.push(latToWorldY(geom.n - gy * geom.dy, 1));
      }
    }
  }
  starts.push(xs.length);
  const out = {
    key: m.key, iso, xs: new Float32Array(xs), ys: new Float32Array(ys),
    starts: new Int32Array(starts), major: new Uint8Array(major), levels: new Float32Array(levels), isoMs: performance.now() - t0,
  };
  self.postMessage(out, [out.xs.buffer, out.ys.buffer, out.starts.buffer, out.major.buffer, out.levels.buffer]);
};

function put(id, arr) {
  if (grids.has(id)) return;
  grids.set(id, arr);
  while (grids.size > CACHE) grids.delete(grids.keys().next().value);
}
