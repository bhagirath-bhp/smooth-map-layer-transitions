// Cache + prefetch + abort for one data source.
//   world tier : bbox = whole world, zoom 2, all 72 frames, never evicted
//   detail tier: bbox = view key K (view padded 50%), zoom = K.zoom, LRU over all keys
// Every response is stored under the (tier, key, frame) of its REQUEST.

import { N, LAST, bracket, lookahead, clock } from './time.js';
import { settings } from './settings.js';

const WORLD_BBOX = { west: -180, south: -85, east: 180, north: 85 };
const RETRY_MS = 2000;
const MAX_TRIES = 3;
const FILL_WHEN_BELOW = 2; // world frames outside the window load when fewer than this are in flight

let keySeq = 0;

export class Source {
  /**
   * @param {{ name: string, fetch: (frame:number, opts:{bbox, zoom, signal}) => Promise<any>,
   *   ctx: {player, config, stats}, detail?: boolean }} o
   * Cache size, padding, lookahead and in-flight limit are read live from settings (cache, pad, ahead, inflight).
   */
  constructor({ name, fetch, ctx, detail = true }) {
    this.name = name;
    this.fetch = fetch;
    this.player = ctx.player;
    this.config = ctx.config;
    this.stats = ctx.stats;
    this.useDetail = detail;

    this.world = new Map(); // frame → entry
    this.keys = new Map();  // key id → { id, zoom, bbox, frames: Map(frame → entry) }; insertion order = age
    this.key = null;        // current detail key (null at zoom ≤ 2: the world grid is the same resolution)
    this.active = true;
    this.t = 0;
    this.inFlight = 0;
    this.version = 0;       // bumps on every loaded response
    this.timer = 0;
    this.win = new Set();
  }

  // ── inputs ────────────────────────────────────────────────────────────────

  want(t) {
    this.t = t;
    this.pump();
  }

  /** Called on idle (and on show). Keeps K while the view stays inside it at the same zoom. */
  viewChanged(view) {
    if (!this.useDetail || !settings.detail || !view) return;
    if (view.zoom <= 2) {
      if (this.key) { this.abortTier(this.key.frames); this.key = null; }
      this.pump();
      return;
    }
    const K = this.key;
    if (K && K.zoom === view.zoom && K.pad === settings.pad && inside(view.bbox(0), K.bbox)) return;
    if (K) this.abortTier(K.frames);
    const nk = { id: ++keySeq, zoom: view.zoom, bbox: view.bbox(settings.pad), pad: settings.pad, frames: new Map() };
    this.keys.set(nk.id, nk);
    this.key = nk;
    this.pump();
  }

  /** Settings detail/pad changed: drop every detail key (off) or start a new one (on / new padding). */
  resetDetail(view) {
    if (!this.useDetail) return;
    if (!settings.detail) {
      for (const k of this.keys.values()) this.abortTier(k.frames);
      this.keys.clear();
      this.key = null;
      this.pump();
    } else this.viewChanged(view);
  }

  setActive(v) {
    this.active = v;
    if (!v) {
      this.abortTier(this.world);
      for (const k of this.keys.values()) this.abortTier(k.frames);
    } else this.pump();
  }

  destroy() {
    this.setActive(false);
    clearTimeout(this.timer);
  }

  // ── lookups ───────────────────────────────────────────────────────────────

  /** { detail, world, detailKey } for one frame. detail = current key, else the newest older key. */
  get(frame) {
    const now = performance.now();
    const w = this.world.get(frame);
    let detail = null, detailKey = null;
    const cur = this.key && loaded(this.key.frames.get(frame));
    if (cur) { cur.used = now; detail = cur.grid; detailKey = this.key.id; } else {
      for (const k of [...this.keys.values()].reverse()) {
        const e = loaded(k.frames.get(frame));
        if (e) { e.used = now; detail = e.grid; detailKey = k.id; break; }
      }
    }
    return { detail, detailKey, world: loaded(w) ? w.grid : null };
  }

  /**
   * A and B on the SAME grid geometry, for index-by-index blending (contours).
   * → { a, b, mode, src } or null
   */
  pair(A, B) {
    const tiers = [];
    if (this.key) tiers.push([`detail:${this.key.id}`, this.key.frames]);
    for (const k of [...this.keys.values()].reverse()) if (k !== this.key) tiers.push([`detail:${k.id}`, k.frames]);
    tiers.push(['world', this.world]);
    for (const [src, m] of tiers) {
      const a = loaded(m.get(A)), b = loaded(m.get(B));
      if (a && b && sameGeometry(a.grid, b.grid)) return { a: a.grid, b: b.grid, mode: 'blend', src };
    }
    for (const [src, m] of tiers) {
      const a = loaded(m.get(A));
      if (a) return { a: a.grid, b: a.grid, mode: 'holdA', src };
    }
    for (const [src, m] of tiers) {
      const b = loaded(m.get(B));
      if (b) return { a: b.grid, b: b.grid, mode: 'onlyB', src };
    }
    return null;
  }

  cachedCount() {
    let n = 0;
    for (const e of this.world.values()) if (loaded(e)) n++;
    for (const k of this.keys.values()) for (const e of k.frames.values()) if (loaded(e)) n++;
    return n;
  }

  // ── scheduling ────────────────────────────────────────────────────────────

  windowFrames() {
    const { A } = bracket(this.t); // t = player target; the shown time is covered by the sweep block in pump()
    const rate = this.config.playback.framesPerSecond * this.player.speed;
    const la = lookahead(rate);
    const raw = [A, A + 1];
    for (let x = A + 2; x <= A + la; x++) raw.push(x);
    raw.push(A - 1);
    const out = [];
    for (const x of raw) {
      const fr = this.player.loop ? ((x % N) + N) % N : x;
      if (fr >= 0 && fr <= LAST && !out.includes(fr)) out.push(fr);
    }
    return out;
  }

  pump() {
    if (!this.active) return;
    const win = this.windowFrames();
    this.win = new Set(win);

    // abort window requests that fell out of the window (world fill-ins are kept: they are cheap and useful)
    for (const [fr, e] of this.world) if (e.state === 'requested' && !e.fill && !this.win.has(fr)) this.abort(this.world, fr);
    if (this.key) for (const [fr, e] of this.key.frames) if (e.state === 'requested' && !this.win.has(fr)) this.abort(this.key.frames, fr);

    // a running sweep (jump 1 → 10) needs the frames it passes through: world tier first, nearest the shown time first
    if (clock.sweeping) {
      const s = clock.shown(), T = clock.target;
      const dir = T >= s ? 1 : -1;
      for (let fr = Math.floor(s); dir > 0 ? fr <= Math.ceil(T) : fr >= Math.floor(T); fr += dir) {
        if (fr >= 0 && fr <= LAST) this.ensure(this.world, null, fr, true);
      }
    }
    for (const fr of win) {
      this.ensure(this.world, null, fr, false);
      if (this.key) this.ensure(this.key.frames, this.key, fr, false);
    }
    for (let fr = 0; fr <= LAST && this.inFlight < FILL_WHEN_BELOW; fr++) this.ensure(this.world, null, fr, true);
  }

  ensure(tier, key, frame, fill) {
    const e = tier.get(frame);
    if (e && (e.state === 'loaded' || e.state === 'requested')) return;
    if (e && e.state === 'failed' && (e.tries >= MAX_TRIES || performance.now() < e.retryAt)) return;
    if (this.inFlight >= settings.inflight) return;

    const ctrl = new AbortController();
    const entry = { state: 'requested', grid: null, ctrl, tries: e ? e.tries : 0, retryAt: 0, fill, used: performance.now() };
    tier.set(frame, entry);
    this.inFlight++;
    const opts = key ? { bbox: key.bbox, zoom: key.zoom, signal: ctrl.signal } : { bbox: WORLD_BBOX, zoom: 2, signal: ctrl.signal };
    this.fetch(frame, opts).then(
      (grid) => {
        if (tier.get(frame) !== entry) return; // aborted or replaced meanwhile
        entry.state = 'loaded';
        entry.grid = grid;
        entry.ctrl = null;
        entry.used = performance.now();
        this.version++;
        if (key) this.evict();
      },
      (err) => {
        if (tier.get(frame) !== entry) return;
        if (err.name === 'AbortError') { tier.delete(frame); return; }
        console.error(`[layers:${this.name}] frame ${frame}`, err);
        entry.state = 'failed';
        entry.ctrl = null;
        entry.tries++;
        entry.retryAt = performance.now() + RETRY_MS;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.pump(), RETRY_MS + 10);
      },
    ).finally(() => {
      this.inFlight--;
      this.pump();
    });
  }

  abort(tier, frame) {
    const e = tier.get(frame);
    if (!e || e.state !== 'requested') return;
    tier.delete(frame);
    e.ctrl.abort();
  }

  abortTier(tier) {
    for (const [fr, e] of [...tier]) if (e.state === 'requested') this.abort(tier, fr);
  }

  /** LRU over loaded detail entries of all keys. The current key's A and B are never evicted. */
  evict() {
    const all = [];
    for (const k of this.keys.values()) for (const [fr, e] of k.frames) if (e.state === 'loaded') all.push([k, fr, e]);
    let over = all.length - settings.cache;
    if (over <= 0) return;
    const { A, B } = bracket(this.t);
    const sh = bracket(clock.shown());
    all.sort((x, y) => x[2].used - y[2].used);
    for (const [k, fr] of all) {
      if (over <= 0) break;
      if (k === this.key && (fr === A || fr === B || fr === sh.A || fr === sh.B)) continue;
      k.frames.delete(fr);
      over--;
    }
    for (const [id, k] of [...this.keys]) if (k !== this.key && k.frames.size === 0) this.keys.delete(id);
  }
}

const loaded = (e) => (e && e.state === 'loaded' ? e : null);

function sameGeometry(a, b) {
  return a.width === b.width && a.height === b.height && a.bbox.join() === b.bbox.join();
}

/** Is bbox v inside bbox k? lng compared on the world copy nearest to k (both are unwrapped). */
function inside(v, k) {
  const shift = 360 * Math.round(((k.west + k.east) - (v.west + v.east)) / 720);
  return v.west + shift >= k.west && v.east + shift <= k.east && v.south >= k.south && v.north <= k.north;
}
