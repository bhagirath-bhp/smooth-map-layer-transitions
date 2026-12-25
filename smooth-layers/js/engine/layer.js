// Layer adapter: setTime / setVisible / destroy and owns
//   Source (cache + prefetch) → Resolver (availability) → Renderer (canvas | webgl, swappable while running).
// All renderers of all layers read the same clock, so every layer shows the same displayed time.
//
// Renderer interface:
//   static resolution(settings, dpr) → canvas px per css px
//   constructor(host, { stats, src, layer })   may throw (e.g. no WebGL2) → the adapter falls back to canvas
//   animated: bool       true = draw every rAF (particles, worker-fed contours); false = only when the picture changes
//   draw(view, mix, { now, dt, st })   mix = { A, B, f, mode } after the resolver
//   destroy()            must free its context objects; the canvas element is owned by the host

import { CanvasHost, gid, viewSig } from './host.js';
import { Source } from './source.js';
import { Resolver } from './resolve.js';
import { clock } from './time.js';
import { settings, setSettings, onSettings } from './settings.js';
import { perf } from './perf.js';

export const registry = new Set();

export class SmoothLayer {
  /**
   * @param ctx { map, api, stats, player, config }
   * @param o { id, fetch(api, frame, opts), z, detail = true, renderers: { canvas, webgl? }, key(settings) }
   */
  constructor(ctx, o) {
    const { map, api, stats, player, config } = ctx;
    clock.attach(player, config);
    this.o = o;
    this.id = o.id;
    this.map = map;
    this.stats = stats;
    this.visible = true;
    this.t = 0;
    this.mode = 'empty';
    this.lastMix = null;
    this.sig = '';
    this.detail = o.detail !== false;

    this.src = new Source({ name: o.id, ctx: { player, config, stats }, fetch: (fr, opts) => o.fetch(api, fr, opts), detail: this.detail });
    this.host = new CanvasHost(map, { z: o.z, resolution: 1 });
    this.resolver = new Resolver();
    this.renderer = null;
    this.rendererName = '';
    this.rendererKey = '';
    this.buildRenderer();
    this.unsub = onSettings((changed) => {
      if (this.keyOf() !== this.rendererKey) this.buildRenderer();
      if (changed.includes('detail') || changed.includes('pad')) this.src.resetDetail(map.view());
      if (changed.includes('cache')) this.src.evict();
      if (changed.some((k) => k === 'inflight' || k === 'ahead' || k === 'detail')) this.src.pump();
      this.sig = '';
    });

    this.listeners = this.detail ? [map.onIdle(() => this.visible && this.src.viewChanged(map.view()))] : [];
    if (this.detail) this.src.viewChanged(map.view());
    this._last = performance.now();
    this._loop = this._loop.bind(this);
    this._raf = requestAnimationFrame(this._loop);
    registry.add(this);
  }

  /** Renderer identity: the layer's own key plus the pixel ratio cap (a change rebuilds the canvas). */
  keyOf() {
    return `${this.o.key(settings)}|${Math.min(settings.dpr, window.devicePixelRatio || 1)}`;
  }

  buildRenderer() {
    this.dpr = Math.min(settings.dpr, window.devicePixelRatio || 1);
    let name = settings[this.id];
    if (!this.o.renderers[name]) name = 'canvas';
    if (this.renderer) { this.renderer.destroy(); this.renderer = null; }
    const make = (n) => {
      const R = this.o.renderers[n];
      this.host.resetCanvas(R.resolution(settings, this.dpr));
      return new R(this.host, { stats: this.stats, src: this.src, layer: this });
    };
    try {
      this.renderer = make(name);
    } catch (err) {
      if (name === 'canvas') throw err;
      console.warn(`[layers:${this.id}] ${name} renderer failed, using canvas:`, err.message);
      name = 'canvas';
      this.renderer = make(name);
      setSettings({ [this.id]: 'canvas' });
    }
    this.rendererName = name;
    this.rendererKey = this.keyOf();
    this.sig = '';
    this.stats.inc(`${this.id}.rendererSwaps`);
  }

  has(fr) {
    const g = this.src.get(fr);
    return !!(g.detail || g.world);
  }

  setTime(t) {
    this.t = t;
    clock.setTarget(t);
    if (this.visible) this.src.want(t);
  }

  setVisible(v) {
    this.visible = v;
    this.host.setVisible(v);
    this.src.setActive(v);
    if (v) {
      if (this.detail) this.src.viewChanged(this.map.view());
      this.src.want(this.t);
      this.sig = '';
      this._last = performance.now();
    }
  }

  setOpacity(o) { this.host.setOpacity(o); }

  _loop(now) {
    this._raf = requestAnimationFrame(this._loop);
    if (settings.fps && now - this._last < 1000 / settings.fps - 2) return; // draw rate cap (2 ms slack for rAF jitter)
    const dt = Math.min(3, Math.max(0, (now - this._last) / 16.67));
    this._last = now;
    if (!this.visible || !this.host.ready || !this.renderer) return;
    const view = this.host.currentView();
    if (!view) return;
    if (clock.sweeping) this.src.want(clock.target); // pumps the frames the sweep passes through

    const st = clock.state(now);
    let mix = this.resolver.resolve(st, (fr) => this.has(fr), now);
    const prevMode = this.mode;
    if (mix) { this.mode = mix.mode; this.lastMix = mix; }
    else { mix = this.lastMix; this.mode = mix ? 'last' : 'empty'; }
    if (!mix) return;
    if (this.mode !== prevMode && (this.mode === 'holdA' || this.mode === 'onlyB')) this.stats.inc(`${this.id}.hold`);

    const R = this.renderer;
    if (!R.animated) {
      const a = this.src.get(mix.A), b = this.src.get(mix.B);
      const sig = `${viewSig(view)}|${gid(a.detail)},${gid(a.world)},${gid(b.detail)},${gid(b.world)}|${mix.f}|${R.sigExtra ? R.sigExtra(st) : ''}`;
      if (sig === this.sig) return;
      this.sig = sig;
    }
    const t0 = performance.now();
    R.draw(view, mix, { now, dt, st });
    const ms = performance.now() - t0;
    perf.add(`${this.id}.${this.rendererName}`, ms);
    this.stats.sample(`${this.id}.${this.rendererName}Ms`, ms);
  }

  debugState() {
    return {
      shown: clock.shown(), target: clock.target, mode: this.mode, mix: this.lastMix, renderer: this.rendererName,
      inFlight: this.src.inFlight, cached: this.src.cachedCount(), ...(this.renderer?.debug?.() || {}),
    };
  }

  destroy() {
    cancelAnimationFrame(this._raf);
    this.unsub();
    this.listeners.forEach((l) => l());
    this.src.destroy();
    this.renderer?.destroy();
    this.renderer = null;
    this.host.destroy();
    registry.delete(this);
  }
}
