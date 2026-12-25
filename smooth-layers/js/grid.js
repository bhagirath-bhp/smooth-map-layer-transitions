// Bilinear lookup in a regular lng/lat grid. Row 0 is the northern edge.
function cell(g, lng, lat) {
  const [west, , east, north] = g.bbox;
  if (g.wrapX) lng = west + ((((lng - west) % 360) + 360) % 360);
  else if (lng < west) lng += 360;
  else if (lng > east) lng -= 360;
  const x = (lng - west) / g.dx, y = (north - lat) / g.dy;
  if (!(x >= 0 && y >= 0 && x <= g.width - 1 && y <= g.height - 1)) return null;
  const col = Math.min(Math.floor(x), g.width - 2), row = Math.min(Math.floor(y), g.height - 2);
  return { i: row * g.width + col, s: x - col, t: y - row };
}

function lerp2(data, stride, { i, s, t }) {
  const top = data[i] * (1 - s) + data[i + 1] * s;
  const bottom = data[i + stride] * (1 - s) + data[i + stride + 1] * s;
  return top * (1 - t) + bottom * t;
}

export function sampleScalar(g, lng, lat) {
  const c = cell(g, lng, lat);
  return c ? lerp2(g.values, g.width, c) : NaN;
}

export function sampleVector(g, lng, lat, out) {
  const c = cell(g, lng, lat);
  if (!c) return false;
  out[0] = lerp2(g.u, g.width, c);
  out[1] = lerp2(g.v, g.width, c);
  return true;
}
