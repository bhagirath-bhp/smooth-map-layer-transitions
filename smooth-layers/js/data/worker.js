// Answers requests the way a tile or grid server would: a regular grid cut to the requested box.
import { createWorld } from './world.js';

const world = createWorld(7);

function plan({ west, south, east, north }, zoom, pixels, most) {
  if (east - west >= 359.99) { west = -180; east = 180; }
  south = Math.max(-85, south); north = Math.min(85, north);
  const want = Math.min(3, (pixels * 360) / (256 * 2 ** zoom)); // degrees per cell
  const size = (span) => Math.min(most, Math.max(2, Math.ceil(span / want) + 1));
  const width = size(east - west), height = size(north - south);
  return { bbox: [west, south, east, north], wrapX: east - west === 360, width, height, dx: (east - west) / (width - 1), dy: (north - south) / (height - 1) };
}

function fill(g, visit) {
  for (let j = 0, k = 0; j < g.height; j++) for (let i = 0; i < g.width; i++, k++) visit(g.bbox[0] + i * g.dx, g.bbox[3] - j * g.dy, k);
}

const answer = {
  pm25: (r) => scalar(r, world.pm25),
  pressure: (r) => scalar(r, world.pressure),
  wind(r) {
    const g = plan(r.bbox, r.zoom, 8, 260), n = g.width * g.height, out = [0, 0];
    g.u = new Float32Array(n); g.v = new Float32Array(n);
    fill(g, (lng, lat, k) => { world.wind(lng, lat, r.hour, out); g.u[k] = out[0]; g.v[k] = out[1]; });
    return [g, [g.u.buffer, g.v.buffer]];
  },
  events: (r) => [world.events(r.hour), []],
};
function scalar(r, fn) {
  const g = plan(r.bbox, r.zoom, 6, 320);
  g.values = new Float32Array(g.width * g.height);
  fill(g, (lng, lat, k) => { g.values[k] = fn(lng, lat, r.hour); });
  return [g, [g.values.buffer]];
}

onmessage = ({ data: { id, request } }) => {
  const [result, transfer] = answer[request.kind](request);
  postMessage({ id, result }, transfer);
};
