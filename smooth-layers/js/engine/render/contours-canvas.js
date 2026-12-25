// Pressure isobars, Canvas 2D.
// Blend the pressure GRID of A and B index by index, re-contour with isolines() in a worker, stroke on a 2D canvas.
// f is rounded to 1/settings.isteps (16); a job is posted only when that step changes and no job is running (contours.isoMs: 6–18 ms).
// The last result stays on screen, re-projected on every view change, until the next one arrives. Has isobar labels.

import { gid, viewSig, forEachCopy } from '../host.js';
import { settings } from '../settings.js';

const CACHE = 12;      // must equal CACHE in contour-worker.js
const LABEL_GAP = 320; // px between label slots along x, per level

export class ContoursCanvas {
  static resolution(_s, dpr) { return dpr; }

  constructor(host, { src, stats }) {
    this.host = host;
    this.src = src;
    this.stats = stats;
    this.animated = true; // polls the worker result
    this.dpr = host.res;
    this.ctx = host.canvas.getContext('2d');
    this.result = null;
    this.jobKey = '';
    this.busy = false;
    this.sent = new Set();
    this.sig = '';
    this.worker = new Worker(new URL('./contour-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => {
      this.busy = false;
      if (e.data.miss) { this.sent.clear(); this.jobKey = ''; return; }
      this.result = e.data;
      this.stats.sample('contours.isoMs', e.data.isoMs);
    };
    this.worker.onerror = (e) => { this.busy = false; console.error('[layers:contours] worker', e.message); };
  }

  draw(view, mix) {
    const p = this.src.pair(mix.A, mix.B);
    if (p) {
      const steps = settings.isteps;
      const fq = p.mode === 'blend' ? Math.round(mix.f * steps) / steps : 0;
      const key = `${gid(p.a)}:${gid(p.b)}:${fq}:${settings.iso}`;
      if (key !== this.jobKey && !this.busy) this.post(p.a, p.b, fq, key);
    }
    if (!this.result) return;
    const sig = `${viewSig(view)}|${this.result.key}|${settings.labels}`;
    if (sig === this.sig) return;
    this.sig = sig;
    this.paint(view);
  }

  post(a, b, f, key) {
    const aId = gid(a), bId = gid(b);
    const msg = { key, aId, bId, width: a.width, height: a.height, f, iso: settings.iso, geom: { w: a.bbox[0], n: a.bbox[3], dx: a.dx, dy: a.dy } };
    if (!this.sent.has(aId)) { msg.a = a.values; this.remember(aId); }
    if (!this.sent.has(bId)) { msg.b = b.values; this.remember(bId); }
    this.jobKey = key;
    this.busy = true;
    this.worker.postMessage(msg); // arrays are copied, the cache keeps its own
  }

  remember(id) {
    this.sent.add(id);
    while (this.sent.size > CACHE) this.sent.delete(this.sent.values().next().value);
  }

  paint(view) {
    this.host.begin(view);
    const ctx = this.ctx, d = this.dpr;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, view.width, view.height);
    const { xs, ys, starts, major, levels } = this.result;
    const s = view.scale;

    // 1. project every visible copy of every line to screen space once
    const lines = []; // { o: offset into px/py, n, lvl, major }
    let used = 0;
    for (let L = 0; L < starts.length - 1; L++) {
      const i0 = starts[L], i1 = starts[L + 1];
      let minX = Infinity, maxX = -Infinity;
      for (let i = i0; i < i1; i++) { const x = xs[i] * s; if (x < minX) minX = x; if (x > maxX) maxX = x; }
      forEachCopy(minX - view.left, maxX - view.left, 2, view, (shift) => {
        const n = i1 - i0;
        this.grow(used + n);
        const ox = shift - view.left, oy = -view.top;
        for (let i = 0; i < n; i++) { this.px[used + i] = xs[i0 + i] * s + ox; this.py[used + i] = ys[i0 + i] * s + oy; }
        lines.push({ o: used, n, lvl: levels[L], major: major[L], wx: shift }); // wx: copy shift, for world-anchored label slots
        used += n;
      });
    }

    // 2. place labels, then cut gaps in the lines under them
    const labels = settings.labels ? this.placeLabels(view, lines) : [];
    ctx.save();
    if (labels.length) {
      ctx.beginPath();
      ctx.rect(0, 0, view.width, view.height);
      for (const lb of labels) { // rotated box, wound the other way for evenodd
        const c = Math.cos(lb.a), si = Math.sin(lb.a), hw = lb.w / 2 + 3, hh = 7;
        const pts = [[-hw, -hh], [-hw, hh], [hw, hh], [hw, -hh]];
        pts.forEach(([u, v], k) => { const X = lb.x + u * c - v * si, Y = lb.y + u * si + v * c; k ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); });
        ctx.closePath();
      }
      ctx.clip('evenodd');
    }
    const { px, py } = this;
    for (const pass of [0, 1]) {
      ctx.strokeStyle = pass ? 'rgba(0,0,0,0.85)' : 'rgba(0,0,0,0.45)';
      ctx.lineWidth = pass ? 1.8 : 1;
      ctx.beginPath();
      for (const ln of lines) {
        if (ln.major !== pass) continue;
        ctx.moveTo(px[ln.o], py[ln.o]);
        for (let i = 1; i < ln.n; i++) ctx.lineTo(px[ln.o + i], py[ln.o + i]);
      }
      ctx.stroke();
    }
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const lb of labels) {
      ctx.setTransform(d, 0, 0, d, lb.x * d, lb.y * d);
      ctx.rotate(lb.a);
      ctx.font = lb.major ? '600 11px ui-monospace, Menlo, Consolas, monospace' : '10px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillStyle = lb.major ? 'rgba(0,0,0,0.95)' : 'rgba(0,0,0,0.7)';
      ctx.fillText(lb.text, 0, 0);
    }
    ctx.setTransform(d, 0, 0, d, 0, 0);
  }

  grow(n) {
    if (this.px && this.px.length >= n) return;
    const px = new Float32Array(Math.max(n, 4096) * 2), py = new Float32Array(px.length);
    if (this.px) { px.set(this.px); py.set(this.py); }
    this.px = px; this.py = py;
  }

  /**
   * Label slots are where a line crosses fixed vertical lines of the WORLD (every LABEL_GAP px,
   * offset per level so labels of neighbouring isobars do not stack in one column).
   * Anchoring to the world keeps labels still on pan and lets them glide as the isobar morphs,
   * instead of jumping every re-contour (an arc-length rule would depend on where the line starts).
   */
  placeLabels(view, lines) {
    const ctx = this.ctx;
    const { px, py } = this;
    const placed = [];
    ctx.font = '600 11px ui-monospace, Menlo, Consolas, monospace';
    const widths = new Map();
    const order = lines.map((_, i) => i).sort((i, j) => lines[j].major - lines[i].major); // majors first
    for (const li of order) {
      const ln = lines[li];
      const text = String(Math.round(ln.lvl));
      let w = widths.get(text);
      if (w === undefined) { w = ctx.measureText(text).width; widths.set(text, w); }
      const off = ((((Math.round((ln.lvl - 1000) / this.result.iso)) % 3) + 3) % 3) * (LABEL_GAP / 3);
      const base = view.left - ln.wx - off; // screen x → world-slot coordinate
      const cands = [];
      for (let i = 1; i < ln.n; i++) {
        const x0 = px[ln.o + i - 1], x1 = px[ln.o + i];
        const g0 = (x0 + base) / LABEL_GAP, g1 = (x1 + base) / LABEL_GAP;
        if (Math.floor(g0) === Math.floor(g1)) continue;
        const k = Math.max(Math.floor(g0), Math.floor(g1));
        const t = (k - g0) / (g1 - g0);
        cands.push([i, x0 + (x1 - x0) * t, py[ln.o + i - 1] + (py[ln.o + i] - py[ln.o + i - 1]) * t]);
      }
      if (!cands.length && ln.n > 8) { // small closed loop that misses every slot: label its middle point
        const m = ln.o + (ln.n >> 1);
        cands.push([(ln.n >> 1) || 1, px[m], py[m]]);
      }
      for (const [i, x, y] of cands) {
        if (x < 20 || y < 12 || x > view.width - 20 || y > view.height - 12) continue;
        const a = this.tangent(ln, i, w + 14);
        if (a === null) continue;
        const rad = w / 2 + 6;
        if (placed.some((p) => (p.x - x) ** 2 + (p.y - y) ** 2 < (p.rad + rad) ** 2)) continue;
        placed.push({ x, y, a, w, rad, text, major: ln.major });
      }
    }
    return placed;
  }

  /** Text angle at segment i: chord across ±len/2 of arc length, kept upright; null if too curved. */
  tangent(ln, i, len) {
    const { px, py } = this;
    const at = (j) => [px[ln.o + j], py[ln.o + j]];
    let j0 = i - 1, j1 = i, d0 = 0, d1 = 0;
    while (j0 > 0 && d0 < len / 2) { const [ax, ay] = at(j0), [bx, by] = at(j0 - 1); d0 += Math.hypot(ax - bx, ay - by); j0--; }
    while (j1 < ln.n - 1 && d1 < len / 2) { const [ax, ay] = at(j1), [bx, by] = at(j1 + 1); d1 += Math.hypot(ax - bx, ay - by); j1++; }
    if (d0 + d1 < len * 0.8) return null;           // line too short here
    const [ax, ay] = at(j0), [bx, by] = at(j1);
    if (Math.hypot(bx - ax, by - ay) < (d0 + d1) * 0.85) return null; // too curved for straight text
    let a = Math.atan2(by - ay, bx - ax);
    if (a > Math.PI / 2) a -= Math.PI; else if (a < -Math.PI / 2) a += Math.PI;
    return a;
  }

  debug() { return { lines: this.result ? this.result.starts.length - 1 : 0, job: this.jobKey }; }

  destroy() { this.worker.terminate(); this.result = null; }
}
