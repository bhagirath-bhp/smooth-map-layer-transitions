// Wind particles, Canvas 2D.
// Particles live in lng/lat, so pan and zoom never reset them. The field is mix(A, B, f) of u and v,
// detail grid where it covers, else world. One particle respawns only when it ages out, leaves the view
// or has no wind value; never all of them. Count = settings.n (same for both renderers, for a fair bench).

import { makeLUT, WIND_STOPS } from '../../colors.js';
import { sampleVector } from '../../grid.js';
import { lngToWorldX, latToWorldY, worldXToLng, worldYToLat } from '../../mercator.js';
import { settings } from '../settings.js';

const SPEED = 0.13;
const FADE = 0.06;
const BUCKETS = 12;

export class ParticlesCanvas {
  static resolution(_s, dpr) { return dpr; }

  constructor(host, { src, stats }) {
    this.host = host;
    this.src = src;
    this.stats = stats;
    this.animated = true;
    this.dpr = host.res;
    this.ctx = host.canvas.getContext('2d');
    this.view = null;
    this.n = 0;
    this.spawned = false;
    const lut = makeLUT(WIND_STOPS, BUCKETS);
    this.colors = Array.from({ length: BUCKETS }, (_, i) => `rgba(${lut.rgba[i * 4]},${lut.rgba[i * 4 + 1]},${lut.rgba[i * 4 + 2]},0.9)`);
    this.maxSpeed = lut.max;
    this.alloc(settings.n);
  }

  alloc(max) {
    this.max = max;
    this.lng = new Float64Array(max);
    this.lat = new Float64Array(max);
    this.age = new Float32Array(max);
    this.maxAge = new Float32Array(max);
    this.seg = Array.from({ length: BUCKETS }, () => new Float32Array(max * 4));
    this.segN = new Int32Array(BUCKETS);
  }

  /** Pan / zoom / resize / antimeridian wrap of the map centre. Keeps every particle. */
  followView(view) {
    const pv = this.view;
    const ctx = this.ctx, d = this.dpr;
    const resized = this.host.begin(view);
    if (resized) ctx.setTransform(d, 0, 0, d, 0, 0); // resizing already cleared the trails
    if (pv && !resized) {
      const k = Math.round((view.center.lng - pv.center.lng) / 360); // the map wraps the centre into ±180
      if (k) for (let i = 0; i < this.n; i++) this.lng[i] += 360 * k;
      if (view.zoom !== pv.zoom) {
        ctx.clearRect(0, 0, view.width, view.height); // trails cleared, particles kept
        if (view.zoom < pv.zoom) {
          // zoom out: old particles cover 4^-dz of the new view; age that share out over ~0.5 s so the rest fills
          const p = 1 - 4 ** (view.zoom - pv.zoom);
          for (let i = 0; i < this.n; i++) if (Math.random() < p) this.age[i] = Math.max(this.age[i], this.maxAge[i] - Math.random() * 30);
        }
      } else {
        const dx = view.left - pv.left - k * view.scale, dy = view.top - pv.top;
        if (dx || dy) {
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalCompositeOperation = 'copy';
          ctx.drawImage(this.host.canvas, Math.round(-dx * d), Math.round(-dy * d));
          ctx.restore();
        }
      }
    }
    this.view = view;
    if (!this.spawned) {
      this.n = this.max;
      for (let i = 0; i < this.n; i++) this.respawn(i, true);
      this.spawned = true;
    }
  }

  respawn(i, randomAge = false) {
    const v = this.view;
    this.lng[i] = v.lngAt(Math.random() * v.width);
    this.lat[i] = v.latAt(Math.random() * v.height);
    this.maxAge[i] = 50 + Math.random() * 90;
    this.age[i] = randomAge ? Math.random() * this.maxAge[i] : 0;
  }

  draw(view, mix, { dt }) {
    this.followView(view);
    const a = this.src.get(mix.A), b = this.src.get(mix.B);
    const dA = a.detail, wA = a.world, dB = b.detail, wB = b.world, f = mix.f;
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = `rgba(0,0,0,${Math.min(1, FADE * dt)})`;
    ctx.fillRect(0, 0, view.width, view.height);
    ctx.globalCompositeOperation = 'source-over';

    const uvA = [0, 0], uvB = [0, 0];
    const { scale, left, top, width, height } = view;
    this.segN.fill(0);
    let respawns = 0;
    for (let i = 0; i < this.n; i++) {
      this.age[i] += dt;
      const lng = this.lng[i], lat = this.lat[i];
      const x = lngToWorldX(lng, scale) - left, y = latToWorldY(lat, scale) - top;
      const okA = (dA && sampleVector(dA, lng, lat, uvA)) || (wA && sampleVector(wA, lng, lat, uvA));
      const okB = (dB && sampleVector(dB, lng, lat, uvB)) || (wB && sampleVector(wB, lng, lat, uvB));
      if (this.age[i] > this.maxAge[i] || !(okA || okB) || x < 0 || y < 0 || x > width || y > height) { this.respawn(i); respawns++; continue; }
      let u, v;
      if (okA && okB) { u = uvA[0] + (uvB[0] - uvA[0]) * f; v = uvA[1] + (uvB[1] - uvA[1]) * f; }
      else if (okA) { u = uvA[0]; v = uvA[1]; }
      else { u = uvB[0]; v = uvB[1]; }
      const nx = x + u * SPEED * dt, ny = y - v * SPEED * dt;
      if (nx < 0 || ny < 0 || nx > width || ny > height) { this.respawn(i); respawns++; continue; }
      const sp = Math.hypot(u, v);
      const bk = Math.min(BUCKETS - 1, ((sp / this.maxSpeed) * BUCKETS) | 0);
      const s = this.seg[bk], k = this.segN[bk]++ * 4;
      s[k] = x; s[k + 1] = y; s[k + 2] = nx; s[k + 3] = ny;
      this.lng[i] = worldXToLng(left + nx, scale);
      this.lat[i] = worldYToLat(top + ny, scale);
    }
    this.lastRespawns = respawns;

    ctx.lineWidth = 1.3;
    ctx.lineCap = 'round';
    for (let bk = 0; bk < BUCKETS; bk++) {
      const cnt = this.segN[bk];
      if (!cnt) continue;
      const s = this.seg[bk];
      ctx.strokeStyle = this.colors[bk];
      ctx.beginPath();
      for (let k = 0; k < cnt * 4; k += 4) { ctx.moveTo(s[k], s[k + 1]); ctx.lineTo(s[k + 2], s[k + 3]); }
      ctx.stroke();
    }
  }

  debug() { return { n: this.n, respawnsLastTick: this.lastRespawns }; }

  destroy() { this.seg = null; }
}
