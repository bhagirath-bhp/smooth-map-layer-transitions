// Storms and fires. Features are matched by id between frame A and frame B: position and strength are mixed,
// and something that exists in only one of the two frames fades.
import { forEachCopy, project } from '../host.js';

const FONT = '12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const lerp = (a, b, f) => a + (b - a) * f;

function pairs(a, b) {
  const m = new Map();
  for (const x of a) m.set(x.id, [x, null]);
  for (const x of b) m.set(x.id, [m.get(x.id)?.[0] ?? null, x]);
  return m.values();
}
const alphaOf = (a, b, f) => (a && b ? 1 : a ? 1 - f : f);
/** b's longitude on the copy of the world nearest to a, so nothing travels the long way round. */
const near = (a, b) => b - 360 * Math.round((b - a) / 360);

export class EventsCanvas {
  static resolution(_s, dpr) { return dpr; }
  constructor(host, { src }) {
    this.host = host;
    this.src = src;
    this.animated = false;
    this.g = host.canvas.getContext('2d');
  }

  draw(view, mix) {
    const A = this.src.get(mix.A).world ?? this.src.get(mix.B).world;
    const B = this.src.get(mix.B).world ?? A;
    if (!A) return;
    this.host.begin(view);
    const g = this.g, d = this.host.res, f = mix.f;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, view.width, view.height);

    for (const [a, b] of pairs(A.fires, B.fires)) {
      const at = a ?? b, power = lerp(a?.power ?? 0, b?.power ?? 0, f);
      const [x, y] = project(at.lng, at.lat, view), r = 2 + Math.sqrt(power) * 0.3;
      g.globalAlpha = alphaOf(a, b, f);
      forEachCopy(x, x, r, view, (dx) => {
        g.beginPath();
        g.moveTo(x + dx, y - r); g.lineTo(x + dx + r * 0.87, y + r / 2); g.lineTo(x + dx - r * 0.87, y + r / 2);
        g.closePath();
        g.fillStyle = '#fff'; g.fill();
        g.lineWidth = 1; g.strokeStyle = '#000'; g.stroke();
      });
    }
    this.storms = [];
    for (const [a, b] of pairs(A.storms, B.storms)) {
      const p = a ?? b, q = b ?? a;
      const s = {
        id: p.id, name: p.name, alpha: alphaOf(a, b, f), track: p.track,
        lng: lerp(p.lng, near(p.lng, q.lng), f), lat: lerp(p.lat, q.lat, f),
        wind: lerp(p.wind, q.wind, f), pressure: lerp(p.pressure, q.pressure, f),
      };
      this.storms.push(s);
      this.storm(view, s, mix.A + f);
    }
    g.globalAlpha = 1;
  }

  storm(view, s, time) {
    const g = this.g, [x, y] = project(s.lng, s.lat, view);
    const r = 5 + s.wind * 0.09, spin = -Math.sign(s.lat) * time * 1.2; // anticlockwise in the north
    const path = [...s.track, [s.lng, s.lat]].map(([lng, lat]) => project(near(s.lng, lng), lat, view));
    const xs = path.map((p) => p[0]);
    g.globalAlpha = s.alpha;
    g.strokeStyle = '#000';
    forEachCopy(Math.min(...xs), Math.max(...xs), 260, view, (dx) => {
      g.lineWidth = 1.5;
      g.setLineDash([2, 4]);
      g.beginPath();
      path.forEach(([px, py], i) => (i ? g.lineTo(px + dx, py) : g.moveTo(px + dx, py)));
      g.stroke();
      g.setLineDash([]);
      // the chart symbol for a tropical cyclone: a disc with two arms
      g.lineWidth = 2.5;
      for (const arm of [0, Math.PI]) {
        g.beginPath();
        for (let i = 0; i <= 12; i++) {
          const turn = spin + arm + Math.sign(s.lat) * (i / 12) * 1.7, rr = r * (1 + i / 11);
          g.lineTo(x + dx + rr * Math.cos(turn), y + rr * Math.sin(turn));
        }
        g.stroke();
      }
      g.beginPath(); g.arc(x + dx, y, r, 0, 7); g.fillStyle = '#000'; g.fill();
      g.beginPath(); g.arc(x + dx, y, r * 0.38, 0, 7); g.fillStyle = '#fff'; g.fill();

      const text = [s.name, `${Math.round(s.wind)} m/s`, `${Math.round(s.pressure)} hPa`];
      g.font = FONT;
      const w = Math.max(...text.map((t) => g.measureText(t).width)) + 12, h = 52;
      const left = x + dx + r * 2 + 8 + w > view.width ? x + dx - r * 2 - 8 - w : x + dx + r * 2 + 8;
      const bx = Math.round(left) + 0.5, by = Math.round(y - h / 2) + 0.5;
      g.fillStyle = '#fff'; g.fillRect(bx, by, w, h);
      g.lineWidth = 1; g.strokeRect(bx, by, w, h);
      g.fillStyle = '#000'; g.textBaseline = 'middle';
      text.forEach((t, i) => g.fillText(t, bx + 6, by + 11 + i * 15));
    });
  }

  debug() { return { storms: this.storms }; }
  destroy() {}
}
