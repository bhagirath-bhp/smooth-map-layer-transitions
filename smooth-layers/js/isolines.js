// Isolines of a regular grid. Every cell is split into two triangles, so there are no ambiguous saddles,
// and segments are joined through the grid edge they share.
// Returns polylines in grid coordinates: [[x, y], ...]

export function isolines(v, W, H, level) {
  const links = new Map();  // edge → edges it connects to (1 or 2)
  const points = new Map(); // edge → crossing point
  const n = W * H;

  // edge id: lower vertex × 3 + direction (0 right, 1 down, 2 diagonal)
  const cross = (a, b) => {
    const d = b - a;
    const id = a * 3 + (d === 1 ? 0 : d === W ? 1 : 2);
    if (!points.has(id)) {
      const t = (level - v[a]) / (v[b] - v[a]);
      const ax = a % W, ay = (a / W) | 0, bx = b % W, by = (b / W) | 0;
      points.set(id, [ax + (bx - ax) * t, ay + (by - ay) * t]);
    }
    return id;
  };
  const join = (p, q) => {
    if (links.has(p)) links.get(p).push(q); else links.set(p, [q]);
    if (links.has(q)) links.get(q).push(p); else links.set(q, [p]);
  };
  // a < b < c by index
  const triangle = (a, b, c) => {
    const A = v[a] >= level, B = v[b] >= level, C = v[c] >= level;
    if (A === B && B === C) return;
    if (A === B) join(cross(a, c), cross(b, c));
    else if (A === C) join(cross(a, b), cross(b, c));
    else join(cross(a, b), cross(a, c));
  };
  for (let i = 0; i < n - W; i++) {
    if (i % W === W - 1) continue;
    triangle(i, i + 1, i + W + 1);
    triangle(i, i + W, i + W + 1);
  }

  const lines = [];
  const seen = new Set();
  const walk = (start) => {
    const line = [points.get(start)];
    seen.add(start);
    let at = start;
    for (;;) {
      const next = links.get(at).find((e) => !seen.has(e));
      if (next === undefined) break;
      seen.add(next);
      line.push(points.get(next));
      at = next;
    }
    if (line.length > 2 && links.get(at).length === 2 && links.get(at).includes(start)) line.push(line[0]);
    lines.push(line);
  };
  for (const [e, to] of links) if (to.length === 1 && !seen.has(e)) walk(e); // open lines from their ends
  for (const e of links.keys()) if (!seen.has(e)) walk(e);                   // what is left are loops
  return lines;
}
