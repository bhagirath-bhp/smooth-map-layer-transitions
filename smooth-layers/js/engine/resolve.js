// Availability resolver: TransitionState (time only) + what this layer has loaded → the mix to draw.
//   both frames loaded → blend, but a frame that arrived late ramps its weight in over settings.arrival ms
//   one frame loaded   → hold it (weight 1)
//   none               → null (the layer keeps drawing its last mix)
// Wall-clock memory lives only here (arrival ramps), never in the time model.

import { settings } from './settings.js';

export class Resolver {
  constructor() {
    this.missing = new Set();  // frames we wanted but did not have
    this.arrived = new Map();  // frame → time it turned up after being missing
    this.ramping = false;
  }

  ramp(fr, now) {
    const t0 = this.arrived.get(fr);
    if (t0 === undefined) return 1;
    const ms = settings.arrival;
    const r = ms > 0 ? (now - t0) / ms : 1;
    if (r >= 1) { this.arrived.delete(fr); return 1; }
    this.ramping = true;
    return Math.max(0, r);
  }

  /** has(frame) → bool. Returns { A, B, f, mode } or null. */
  resolve(st, has, now) {
    const { a, b, f } = st;
    const ha = has(a), hb = has(b);
    for (const [fr, h] of [[a, ha], [b, hb]]) {
      if (!h) { this.missing.add(fr); this.arrived.delete(fr); }
      else if (this.missing.has(fr)) { this.missing.delete(fr); this.arrived.set(fr, now); }
    }
    this.ramping = false;
    if (ha && hb) {
      const ra = this.ramp(a, now), rb = this.ramp(b, now);
      let fe = f;
      if (rb < 1) fe = f * rb;                 // late B: start from A, glide to the true mix
      else if (ra < 1) fe = 1 - (1 - f) * ra;  // late A: start from B
      return { A: a, B: b, f: fe, mode: fe === f ? 'blend' : 'ramp' };
    }
    if (ha) return { A: a, B: a, f: 0, mode: 'holdA' };
    if (hb) return { A: b, B: b, f: 0, mode: 'onlyB' };
    return null;
  }
}
