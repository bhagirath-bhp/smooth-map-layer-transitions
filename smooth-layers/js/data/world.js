// Invented weather. Everything is a closed formula of (longitude, latitude, hour), so any frame can be computed on
// its own and the same place and hour always give the same value. It looks plausible; it is not a forecast.
const RAD = Math.PI / 180;
const TAU = 2 * Math.PI;
const wrap = (d) => d - 360 * Math.round(d / 360);

function random(seed) { // mulberry32
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Tropical cyclones: [hour, lng, lat, wind m/s]
const STORMS = [
  { id: 's1', name: 'storm 1', path: [[6, 91, 9, 12], [48, 88.5, 12.5, 30], [96, 86, 16.5, 52], [126, 86.5, 20, 44], [150, 89, 23.5, 14]] },
  { id: 's2', name: 'storm 2', path: [[40, 151, 10, 12], [90, 141, 14, 38], [150, 130, 19, 58], [186, 128, 25, 45], [213, 133, 31, 26]] },
  { id: 's3', name: 'storm 3', path: [[0, 72, -12, 28], [60, 63, -15.5, 47], [120, 56, -20, 40], [168, 55, -27, 20]] },
];

/** Position and strength of a storm, or null outside its life. */
function stormAt({ path }, h) {
  if (h < path[0][0] || h > path.at(-1)[0]) return null;
  const i = Math.max(1, path.findIndex(([t]) => t >= h));
  const p = [path[Math.max(0, i - 2)], path[i - 1], path[i], path[Math.min(path.length - 1, i + 1)]];
  const t = (h - p[1][0]) / (p[2][0] - p[1][0]);
  const spline = (k) => 0.5 * (2 * p[1][k] + (p[2][k] - p[0][k]) * t + (2 * p[0][k] - 5 * p[1][k] + 4 * p[2][k] - p[3][k]) * t * t
    + (3 * p[1][k] - p[0][k] - 3 * p[2][k] + p[3][k]) * t ** 3);
  return { lng: spline(1), lat: spline(2), wind: Math.max(8, spline(3)) };
}

// Where particles in the air come from: [lng, lat, strength µg/m³, size in degrees, drift °/h east, north, day/night swing]
const SOURCES = [
  [78, 28.5, 150, 5, 0.10, -0.05, 0.35], [87, 25, 95, 4, 0.07, -0.08, 0.35], [72, 23, 55, 3.5, 0.06, -0.04, 0.3],
  [115, 36, 95, 5.5, 0.16, 0.02, 0.3], [105, 30, 60, 4, 0.10, 0.03, 0.3], [47, 27, 85, 6.5, 0.10, -0.05, 0.2],
  [4, 21, 120, 9, -0.17, -0.02, 0.15], [17, 17, 135, 6, -0.18, -0.03, 0.15], [7, 9, 65, 5, -0.10, -0.04, 0.25],
  [22, -8, 60, 7, -0.09, 0.0, 0.3], [-59, -10, 40, 7, -0.08, -0.03, 0.3], [104, 14, 45, 4, 0.05, 0.03, 0.3],
  [20, 50, 34, 5, 0.13, 0.02, 0.25], [-99, 20, 34, 3, -0.03, 0.02, 0.3], [-118, 37, 32, 3.5, 0.12, 0.02, 0.3], [134, -25, 34, 6, 0.08, 0.02, 0.2],
];
const PUFFS = 5, PUFF_HOURS = 20; // each source is a chain of puffs that leave it, drift, spread and thin out

const FIRE_REGIONS = [[14, -14, 13, 6], [-58, -11, 10, 7], [101, 17, 5, 5], [133, -15, 8, 3], [25, 7, 12, 3], [-3, 9, 9, 3]];

export function createWorld(seed) {
  const rnd = random(seed);

  // travelling highs and lows of the middle latitudes
  const systems = [];
  for (const side of [1, -1]) {
    for (let i = 0; i < 11; i++) {
      const low = i % 2 === 0;
      systems.push({
        lng: (i / 11) * 360 + rnd() * 18, lat: side * (low ? 54 + rnd() * 10 : 33 + rnd() * 8), amp: low ? -(17 + rnd() * 17) : 9 + rnd() * 9,
        sx: 11 + rnd() * 7, sy: 7 + rnd() * 4, speed: 0.30 + rnd() * 0.28, sway: 2 + rnd() * 4, period: 90 + rnd() * 90, phase: rnd() * TAU,
      });
    }
  }
  const fires = Array.from({ length: 110 }, (_, i) => {
    const [lng, lat, w, h] = FIRE_REGIONS[i % FIRE_REGIONS.length];
    return { id: `f${i}`, lng: lng + (rnd() * 2 - 1) * w, lat: lat + (rnd() * 2 - 1) * h, power: 20 + rnd() ** 3 * 380, start: rnd() * 200 - 30, life: 24 + rnd() * 70 };
  });

  // everything that depends on the hour only is worked out once per hour
  let hour = NaN, blobs, storms, puffs;
  function at(h) {
    if (h === hour) return;
    hour = h;
    blobs = systems.map((s) => {
      const wave = Math.sin((h / s.period) * TAU + s.phase);
      return { lng: s.lng + s.speed * h, lat: s.lat + s.sway * wave, amp: s.amp * (0.8 + 0.2 * Math.cos((h / s.period) * TAU + s.phase)), sx: s.sx, sy: s.sy };
    });
    storms = STORMS.map((def) => {
      const s = stormAt(def, h);
      if (!s) return null;
      const life = Math.min(1, (h - def.path[0][0]) / 12, (def.path.at(-1)[0] - h) / 12); // fades in and out in the fields
      return { ...s, def, life, amp: -s.wind * 0.95 * life };
    }).filter(Boolean);
    puffs = [];
    SOURCES.forEach(([lng, lat, strength, size, de, dn, swing], k) => {
      const local = h + lng / 15;
      const day = 1 + swing * Math.cos(((local - 5) / 24) * TAU);
      for (let i = 0; i < PUFFS; i++) {
        const age = ((h + k * 7) % PUFF_HOURS) + i * PUFF_HOURS, all = PUFFS * PUFF_HOURS;
        const fade = Math.min(1, age / 14) * (1 - age / all) ** 1.3;
        const born = Math.floor((h + k * 7) / PUFF_HOURS) - i;
        const kick = Math.sin(born * 12.9 + k * 4.1) * 0.5;
        const grow = size * (0.8 + age / 85);
        puffs.push({ lng: lng + de * age, lat: lat + dn * age + kick * (age / 18), amp: strength * 0.55 * fade * day, sx: grow * 1.25, sy: grow * 0.75 });
      }
    });
  }

  /** Pressure in hPa and its gradient per degree: out = [p, dp/dlng, dp/dlat]. */
  function field(lng, lat, h, out) {
    at(h);
    const a = Math.abs(lat), south = lat < 0 ? -1 : 1;
    // zonal mean: weak equatorial trough, subtropical ridge near 32°, low near 62°
    const ridge = 9 * Math.exp(-(((a - 32) / 15) ** 2)), trough = -15 * Math.exp(-(((a - 63) / 13) ** 2));
    let p = 1010 + ridge + trough, px = 0, py = south * (ridge * (-2 * (a - 32) / 225) + trough * (-2 * (a - 63) / 169));
    for (const b of blobs) {
      const dx = wrap(lng - b.lng), dy = lat - b.lat, q = (dx / b.sx) ** 2 + (dy / b.sy) ** 2;
      if (q > 12) continue;
      const e = b.amp * Math.exp(-q);
      p += e; px -= (2 * dx * e) / b.sx ** 2; py -= (2 * dy * e) / b.sy ** 2;
    }
    for (const s of storms) {
      const dx = wrap(lng - s.lng) * Math.cos(s.lat * RAD), dy = lat - s.lat, q = (dx * dx + dy * dy) / 9;
      if (q < 12) p += s.amp * Math.exp(-q); // its wind is added separately, in wind()
    }
    out[0] = p; out[1] = px; out[2] = py;
  }

  const F = [0, 0, 0];
  function wind(lng, lat, h, out) {
    field(lng, lat, h, F);
    // geostrophic wind, held finite at the equator, turned about 20° towards low pressure by friction
    const f = 1.458e-4 * Math.sin(lat * RAD), soft = f / (f * f + 1.6e-9);
    const cos = Math.max(0.2, Math.cos(lat * RAD)), k = (100 / 111320 / 1.2) * soft * 0.62;
    const ug = -F[2] * k, vg = (F[1] / cos) * k, turn = 0.34 * Math.tanh(lat / 8);
    let u = ug * Math.cos(turn) - vg * Math.sin(turn), v = ug * Math.sin(turn) + vg * Math.cos(turn);
    const trade = Math.exp(-((lat / 17) ** 2)); // trades blow towards the equator and to the west
    u -= 4.5 * trade;
    v -= 2.6 * trade * Math.tanh(lat / 6);
    for (const s of storms) {
      const dx = wrap(lng - s.lng) * Math.cos(s.lat * RAD), dy = lat - s.lat, r = Math.hypot(dx, dy) / 1.4;
      if (r > 9) continue;
      const speed = s.wind * s.life * r * Math.exp((1 - r * r) / 2) * 0.75 + s.wind * s.life * 0.25 * (r / (1 + r * r)) * Math.exp(-r / 5);
      const n = Math.max(1e-6, Math.hypot(dx, dy)), side = Math.sign(s.lat);
      u += speed * ((-dy / n) * side - (dx / n) * 0.3);
      v += speed * ((dx / n) * side - (dy / n) * 0.3);
    }
    const speed = Math.hypot(u, v), cap = speed > 45 ? 45 / speed : 1;
    out[0] = u * cap; out[1] = v * cap;
  }

  function pm25(lng, lat, h) {
    at(h);
    // bend the coordinates a little so the plumes do not look like ellipses
    const x = lng + 2.2 * Math.sin(lat * 0.23 + h * 0.011) + 1.1 * Math.sin(lat * 0.61 - lng * 0.17);
    const y = lat + 1.6 * Math.sin(lng * 0.21 - h * 0.013) + 0.8 * Math.sin(lng * 0.53 + lat * 0.31);
    let v = 4 + 2 * Math.sin(lng * RAD * 3 + h * 0.02) * Math.cos(lat * RAD);
    for (const b of puffs) {
      const dx = wrap(x - b.lng), dy = y - b.lat, q = (dx / b.sx) ** 2 + (dy / b.sy) ** 2;
      if (q < 9) v += b.amp * Math.exp(-q);
    }
    return Math.max(0, v);
  }

  const pressure = (lng, lat, h) => { field(lng, lat, h, F); return F[0]; };

  function events(h) {
    at(h);
    return {
      storms: storms.map((s) => {
        const track = [];
        for (let t = s.def.path[0][0]; t < h; t += 6) { const p = stormAt(s.def, t); track.push([p.lng, p.lat]); }
        return { id: s.def.id, name: s.def.name, lng: s.lng, lat: s.lat, wind: s.wind, pressure: pressure(s.lng, s.lat, h), track };
      }),
      fires: fires.filter((f) => h >= f.start && h <= f.start + f.life)
        .map((f) => ({ id: f.id, lng: f.lng, lat: f.lat, power: f.power * Math.sin(((h - f.start) / f.life) * Math.PI) })),
    };
  }
  return { pm25, pressure, wind, events };
}
