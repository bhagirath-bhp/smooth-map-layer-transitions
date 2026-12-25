// A small map: Web Mercator, drag, wheel, pinch, keyboard. It draws coastlines and holds the layer canvases.
// Coastlines: Natural Earth 1:50m, public domain. No borders, no tiles, no key.
import { ViewState, TILE, lngToWorldX, latToWorldY, worldXToLng, worldYToLat } from './mercator.js';

const MAX_ZOOM = 6.5;
const wrap = (lng) => ((((lng + 180) % 360) + 360) % 360) - 180;

export class InkMap {
  constructor(el, { center, zoom }) {
    this.el = el;
    this.center = { ...center };
    this.zoom = zoom;
    this.idle = new Set();
    this.moved = new Set();
    this.lines = [];
    this.canvas = document.createElement('canvas');
    this.canvas.style.zIndex = 2;
    el.append(this.canvas);
    this.pointers = new Map();
    this.measure();
    new ResizeObserver(() => { this.measure(); this.change(); }).observe(el);
    this.listen();
  }

  measure() {
    this.width = this.el.clientWidth;
    this.height = this.el.clientHeight;
  }
  view() { return this.width && this.height ? new ViewState(this) : null; }
  onIdle(fn) { this.idle.add(fn); return () => this.idle.delete(fn); }
  onMove(fn) { this.moved.add(fn); }

  async load(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`coastlines: HTTP ${res.status}`);
    const d = new Int16Array(await res.arrayBuffer());
    for (let i = 0; i < d.length;) {
      const n = d[i++], x = new Float32Array(n), y = new Float32Array(n);
      let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
      for (let k = 0; k < n; k++, i += 2) {
        x[k] = lngToWorldX(d[i] / 100, 1); y[k] = latToWorldY(d[i + 1] / 100, 1);
        x0 = Math.min(x0, x[k]); x1 = Math.max(x1, x[k]); y0 = Math.min(y0, y[k]); y1 = Math.max(y1, y[k]);
      }
      this.lines.push({ n, x, y, x0, x1, y0, y1 });
    }
    this.draw();
  }

  /** Keep the world filling the frame vertically, then redraw. */
  change() {
    if (!this.width || !this.height) return;
    this.zoom = Math.min(MAX_ZOOM, Math.max(Math.log2(this.height / TILE), 1, this.zoom));
    const scale = TILE * 2 ** this.zoom, half = this.height / 2;
    const y = Math.min(scale - half, Math.max(half, latToWorldY(this.center.lat, scale)));
    this.center = { lat: worldYToLat(y, scale), lng: wrap(this.center.lng) };
    if (!this.queued) this.queued = requestAnimationFrame(() => { this.queued = 0; this.draw(); });
    for (const fn of this.moved) fn();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { for (const fn of this.idle) fn(); }, 160);
  }

  panBy(dx, dy) {
    const s = TILE * 2 ** this.zoom;
    this.center = {
      lng: worldXToLng(lngToWorldX(this.center.lng, s) + dx, s),
      lat: worldYToLat(Math.min(s, Math.max(0, latToWorldY(this.center.lat, s) + dy)), s),
    };
    this.change();
  }

  /** Zoom while the point under (x, y) stays put. */
  zoomBy(dz, x = this.width / 2, y = this.height / 2) {
    const v = this.view();
    if (!v) return;
    const lng = v.lngAt(x), lat = v.latAt(y);
    this.zoom = Math.min(MAX_ZOOM, Math.max(Math.log2(this.height / TILE), 1, this.zoom + dz));
    const s = TILE * 2 ** this.zoom;
    this.center = {
      lng: worldXToLng(lngToWorldX(lng, s) - x + this.width / 2, s),
      lat: worldYToLat(latToWorldY(lat, s) - y + this.height / 2, s),
    };
    this.change();
  }

  draw() {
    const v = this.view();
    if (!v) return;
    const d = Math.min(2, devicePixelRatio || 1), c = this.canvas, g = c.getContext('2d');
    const W = Math.round(v.width * d), H = Math.round(v.height * d);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, v.width, v.height);
    g.strokeStyle = '#000';
    g.lineWidth = 0.8;
    g.lineJoin = 'round';
    g.beginPath();
    const s = v.scale;
    for (const l of this.lines) {
      if ((l.x1 - l.x0) * s < 1.5 && (l.y1 - l.y0) * s < 1.5) continue; // smaller than a dot
      if (l.y1 * s < v.top || l.y0 * s > v.top + v.height) continue;
      const k0 = Math.ceil(v.left / s - l.x1), k1 = Math.floor((v.left + v.width) / s - l.x0);
      for (let k = k0; k <= k1; k++) {
        let px = Infinity, py = Infinity;
        for (let i = 0; i < l.n; i++) {
          const x = (l.x[i] + k) * s - v.left, y = l.y[i] * s - v.top;
          if (i === 0) g.moveTo(x, y);
          else if (i === l.n - 1 || Math.abs(x - px) + Math.abs(y - py) > 1) g.lineTo(x, y);
          else continue;
          px = x; py = y;
        }
      }
    }
    g.stroke();
  }

  listen() {
    const el = this.el, P = this.pointers;
    const local = (e) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left - el.clientLeft, e.clientY - r.top - el.clientTop]; };
    const spread = () => { const [a, b] = [...P.values()]; return [Math.hypot(a[0] - b[0], a[1] - b[1]), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; };
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, a')) return;
      el.setPointerCapture(e.pointerId);
      P.set(e.pointerId, local(e));
    });
    el.addEventListener('pointermove', (e) => {
      const was = P.get(e.pointerId);
      if (!was) return;
      const now = local(e);
      if (P.size === 1) {
        P.set(e.pointerId, now);
        this.panBy(was[0] - now[0], was[1] - now[1]);
      } else if (P.size === 2) {
        const [d0, x0, y0] = spread();
        P.set(e.pointerId, now);
        const [d1, x1, y1] = spread();
        this.panBy(x0 - x1, y0 - y1);
        if (d0 > 0 && d1 > 0) this.zoomBy(Math.log2(d1 / d0), x1, y1);
      }
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(type, (e) => P.delete(e.pointerId));
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const px = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      this.zoomBy(Math.max(-0.5, Math.min(0.5, -px * (e.ctrlKey ? 0.01 : 0.002))), ...local(e));
    }, { passive: false });
    el.addEventListener('dblclick', (e) => { if (!e.target.closest('button, a')) this.zoomBy(1, ...local(e)); });
    el.addEventListener('keydown', (e) => {
      if (e.target !== el || e.ctrlKey || e.metaKey || e.altKey) return;
      const pan = { ArrowLeft: [-80, 0], ArrowRight: [80, 0], ArrowUp: [0, -80], ArrowDown: [0, 80] }[e.key];
      if (pan) this.panBy(...pan);
      else if (e.key === '+' || e.key === '=') this.zoomBy(0.5);
      else if (e.key === '-') this.zoomBy(-0.5);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }
}
