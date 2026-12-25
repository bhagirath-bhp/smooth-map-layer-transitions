// Heatmap, Canvas 2D. Same picture as heatmap-gl.js, computed on the CPU into ImageData.
// The map has no rotation, so a pixel's lng depends only on its column and its lat only on its row:
// per grid we precompute (cell, weight) per column and per row (O(W + H)), then per pixel do two bilinear lookups,
// mix(vA, vB, f) and the colour table. Canvas size = view × settings.res (0.25 / 0.5 / 1), upscaled by CSS.

import { makeLUT, PM25_STOPS } from '../../colors.js';

/** Column/row lookup of one grid for one view. ix = -1 where the grid does not cover. */
function axes(grid, view, res, W, H) {
  const [w, , e, n] = grid.bbox;
  const cx = new Int32Array(W), tx = new Float32Array(W), ry = new Int32Array(H), ty = new Float32Array(H);
  for (let x = 0; x < W; x++) {
    let lng = view.lngAt((x + 0.5) / res);
    if (grid.wrapX) lng = w + ((((lng - w) % 360) + 360) % 360);
    else if (lng < w) lng += 360;
    else if (lng > e) lng -= 360;
    const fx = (lng - w) / grid.dx;
    if (!(fx >= 0 && fx <= grid.width - 1)) { cx[x] = -1; continue; }
    const x0 = Math.min(fx | 0, grid.width - 2);
    cx[x] = x0; tx[x] = fx - x0;
  }
  for (let y = 0; y < H; y++) {
    const fy = (n - view.latAt((y + 0.5) / res)) / grid.dy;
    if (!(fy >= 0 && fy <= grid.height - 1)) { ry[y] = -1; continue; }
    const y0 = Math.min(fy | 0, grid.height - 2);
    ry[y] = y0 * grid.width; ty[y] = fy - y0;
  }
  return { cx, tx, ry, ty, v: grid.values, gw: grid.width };
}

export class HeatmapCanvas {
  static resolution(settings) { return settings.res; }

  constructor(host, { src }) {
    this.host = host;
    this.src = src;
    this.animated = false;
    this.ctx = host.canvas.getContext('2d');
    this.lut = makeLUT(PM25_STOPS, 512);
    this.img = null;
    this.axesKey = '';
    this.axes = new Map(); // grid → axes for the current view
  }

  draw(view, mix) {
    const host = this.host;
    host.begin(view);
    const W = host.canvas.width, H = host.canvas.height, res = host.res;
    if (!this.img || this.img.width !== W || this.img.height !== H) this.img = this.ctx.createImageData(W, H);
    const vk = `${view.left}|${view.top}|${view.scale}|${W}|${H}`;
    if (vk !== this.axesKey) { this.axes.clear(); this.axesKey = vk; }
    const a = this.src.get(mix.A), b = this.src.get(mix.B);
    const grids = [a.detail, a.world, b.detail, b.world];
    const ax = grids.map((g) => {
      if (!g) return null;
      let m = this.axes.get(g);
      if (!m) { m = axes(g, view, res, W, H); this.axes.set(g, m); }
      return m;
    });
    for (const g of [...this.axes.keys()]) if (!grids.includes(g)) this.axes.delete(g);

    const d = this.img.data;
    const { rgba, index } = this.lut;
    const f = mix.f;
    // sample one frame (detail first, else world) at column x, row y → value or NaN
    const at = (D, Wd, x, y) => {
      let m = D;
      if (m) { const c = m.cx[x], r = m.ry[y]; if (c >= 0 && r >= 0) return bil(m, c, r, x, y); }
      m = Wd;
      if (m) { const c = m.cx[x], r = m.ry[y]; if (c >= 0 && r >= 0) return bil(m, c, r, x, y); }
      return NaN;
    };
    let p = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++, p += 4) {
        const va = at(ax[0], ax[1], x, y);
        const vb = f > 0 ? at(ax[2], ax[3], x, y) : va;
        let v;
        if (va === va && vb === vb) v = va + (vb - va) * f;
        else if (va === va) v = va;
        else if (vb === vb) v = vb;
        else { d[p + 3] = 0; continue; }
        const c = index(v) * 4;
        d[p] = rgba[c]; d[p + 1] = rgba[c + 1]; d[p + 2] = rgba[c + 2]; d[p + 3] = 255;
      }
    }
    this.ctx.putImageData(this.img, 0, 0);
  }

  debug() { return { axes: this.axes.size, res: this.host.res }; }

  destroy() { this.axes.clear(); this.img = null; }
}

function bil(m, c, r, x, y) {
  const v = m.v, i = r + c, gw = m.gw, t = m.tx[x], u = m.ty[y];
  const top = v[i] + (v[i + 1] - v[i]) * t;
  const bot = v[i + gw] + (v[i + gw + 1] - v[i + gw]) * t;
  return top + (bot - top) * u;
}
