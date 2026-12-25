// What the engine reports about itself, and the frame rate shown in the corner.
const counts = new Map(), latest = new Map();
let ticks = [];
(function tick(now) {
  if (now) { ticks.push(now); while (ticks[0] < now - 1000) ticks.shift(); }
  requestAnimationFrame(tick);
})();

export const stats = {
  inc(name, by = 1) { counts.set(name, (counts.get(name) || 0) + by); },
  sample(name, value) { latest.set(name, value); },
  count: (name) => counts.get(name) || 0,
  last: (name) => latest.get(name),
  fps: () => (ticks.length < 2 ? 0 : ((ticks.length - 1) * 1000) / (ticks.at(-1) - ticks[0])),
};
