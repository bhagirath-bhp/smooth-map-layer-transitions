// Colour tables. PM2.5 is the only layer in colour: clean air is paper white. Wind is ink: faster is darker.
export const PM25_STOPS = [[0, '#ffffff'], [15, '#fffbe6'], [35, '#fee79b'], [60, '#fdc65a'], [90, '#f8923c'], [130, '#e4572e'], [180, '#b3203a'], [250, '#6a1145']];
export const WIND_STOPS = [[0, '#b4b4b4'], [5, '#858585'], [10, '#4c4c4c'], [18, '#1c1c1c'], [30, '#000000']];

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

export function makeLUT(stops, size = 256) {
  const min = stops[0][0], max = stops.at(-1)[0];
  const rgba = new Uint8ClampedArray(size * 4);
  for (let i = 0; i < size; i++) {
    const v = min + ((max - min) * i) / (size - 1);
    const k = Math.max(1, stops.findIndex(([s]) => s >= v));
    const [v0, c0] = stops[k - 1], [v1, c1] = stops[k];
    const a = channels(c0), b = channels(c1), t = (v - v0) / (v1 - v0);
    rgba.set([...a.map((c, j) => c + (b[j] - c) * t), 255], i * 4);
  }
  const index = (v) => Math.min(size - 1, Math.max(0, Math.trunc(((v - min) / (max - min)) * (size - 1))));
  return { min, max, size, rgba, index, css(v) { const i = index(v) * 4; return `rgb(${rgba[i]} ${rgba[i + 1]} ${rgba[i + 2]})`; } };
}

export const cssGradient = (stops) =>
  `linear-gradient(to right, ${stops.map(([v, c]) => `${c} ${(100 * (v - stops[0][0])) / (stops.at(-1)[0] - stops[0][0])}%`).join(', ')})`;
