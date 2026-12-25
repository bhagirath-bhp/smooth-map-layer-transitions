// Time model. Knows nothing about layers or data.
//
//   player t (target) ──► clock: displayed time s (sweeps on jumps) ──► transition(s) ──► { a, b, f, frames, weights }
//
// transition() is a pure function of the displayed time.
// The clock is the only stateful part: when the target jumps (seek, step, scrubber, 1 → 10), the displayed time
// travels from where it was to the target over 150 ms to settings.sweep (600 ms) with ease-in-out, passing through every frame in between.
// Each instant is still an ordinary two-frame mix, so renderers never see a jump.
// Exception: the loop wrap 71 → 0 while playing is a hard cut (the last frame is not the first one).

import { settings } from './settings.js';

export const LAST = 71; // api.timeline.count - 1
export const N = LAST + 1;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** a = floor(t) capped at 70, so b never asks for frame 72. */
export function bracket(t) {
  const a = clamp(Math.floor(t), 0, LAST - 1);
  return { A: a, B: a + 1, f: clamp(t - a, 0, 1) };
}

/** Frames to prefetch ahead for a playback rate in frames per second (default 2 s covers a 450 ms + 1500 ms spike). */
export function lookahead(rate) {
  return Math.ceil(rate * settings.ahead) + 1;
}

/**
 * TransitionState for a displayed time s.
 * frames/weights is the general form (Σ wᵢ·valueᵢ); the curves we ship use two frames, so a/b/f is the same thing.
 */
export function transition(s, curve = settings.curve) {
  const { A: a, B: b, f: raw } = bracket(s);
  let f = raw;
  if (curve === 'step') f = s >= LAST ? 1 : 0;
  else if (curve === 'smooth') f = raw * raw * (3 - 2 * raw);
  return { s, a, b, f, frames: [a, b], weights: [1 - f, f] };
}

const ease = (p) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2); // easeInOutQuad

export const SWEEP_MIN_MS = 150;
export const SWEEP_MS_PER_FRAME = 50;

class Clock {
  constructor() {
    this.target = 0;
    this.prevTarget = 0;
    this.tween = null; // { from, start, dur }
    this.player = null;
    this.rate = 1;
    this.cacheNow = -1;
    this.cacheS = 0;
    this.sweeps = 0;
    this.cuts = 0;
  }

  attach(player, config) {
    if (this.player) return;
    this.player = player;
    this.fps = config.playback.framesPerSecond;
  }

  /** Called from every layer's setTime(t); idempotent for the same t. */
  setTarget(t, now = performance.now()) {
    if (t === this.target) return;
    const prev = this.target;
    const from = this.shown(now);
    this.target = t;
    const p = this.player;
    const playing = !!p?.playing;
    const rate = (this.fps || 1) * (p?.speed || 1);
    // playback advance (incl. a 0.25 s stall, the player's dt cap) is not a jump
    const normal = playing ? t > prev && t - prev <= rate * 0.26 + 1e-6 : Math.abs(t - prev) < 0.02;
    if (playing && prev >= LAST - 1 && t < 1) { this.tween = null; this.cuts++; return; } // loop wrap: hard cut
    if (normal) return; // no sweep, or a running sweep keeps going and ends at the live target
    if (settings.jump !== 'sweep') { this.tween = null; return; }
    const dist = Math.abs(t - from);
    this.tween = { from, start: now, dur: clamp(SWEEP_MIN_MS + SWEEP_MS_PER_FRAME * dist, SWEEP_MIN_MS, Math.max(SWEEP_MIN_MS, settings.sweep)) };
    this.sweeps++;
  }

  /** Displayed time at `now` (rAF timestamp or performance.now()). */
  shown(now = performance.now()) {
    const tw = this.tween;
    if (!tw) return this.target;
    const p = (now - tw.start) / tw.dur;
    if (p >= 1) { this.tween = null; return this.target; }
    if (p <= 0) return tw.from;
    return tw.from + (this.target - tw.from) * ease(p);
  }

  get sweeping() { return !!this.tween; }

  /** TransitionState for now. */
  state(now = performance.now()) {
    return transition(this.shown(now));
  }
}

export const clock = new Clock();
