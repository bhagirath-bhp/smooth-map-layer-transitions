// Per-layer CPU time accumulators for the bench (the HUD's stats.sample is an EMA, not a sum).
// WebGL numbers are CPU submit time only; GPU time shows up in fps and frame times, not here.

export const perf = {
  acc: new Map(), // name → { n, sum, max }
  add(name, ms) {
    let a = this.acc.get(name);
    if (!a) this.acc.set(name, (a = { n: 0, sum: 0, max: 0 }));
    a.n++; a.sum += ms; if (ms > a.max) a.max = ms;
  },
  reset() { this.acc.clear(); },
  snapshot() {
    const o = {};
    for (const [k, a] of this.acc) o[k] = { n: a.n, avg: a.n ? a.sum / a.n : 0, max: a.max };
    return o;
  },
};
