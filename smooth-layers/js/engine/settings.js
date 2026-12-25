// Control-panel settings, shared by every layer. Stored in the URL hash so a link reproduces a setup:
//   #heatmap=canvas&n=30000&dpr=1&fps=30   (only values that differ from DEFAULTS)

const DEFAULTS = {
  heatmap: 'webgl',   // canvas | webgl
  particles: 'webgl', // canvas | webgl
  contours: 'webgl',  // canvas | webgl
  events: 'canvas',   // canvas only (few shapes, cheap enough)
  curve: 'linear',    // step | linear | smooth
  jump: 'sweep',      // sweep | snap
  arrival: 150,       // ms: weight ramp of a frame that arrives late
  res: 0.5,           // canvas heatmap: canvas px per css px
  n: 7000,            // particle count (both renderers)
  // performance knobs 
  dpr: 2,             // device pixel ratio cap for every layer canvas: 1 | 1.5 | 2
  fps: 0,             // draw rate cap per layer: 0 = every rAF | 60 | 30 | 20
  gres: 1,            // webgl heatmap: canvas px per css px; 0 = device px
  iso: 4,             // isobar interval hPa: 2 | 4 | 10 (majors every 20)
  isteps: 16,         // canvas isobars: re-contour steps per frame pair (worker jobs): 4 | 16 | 64
  labels: 1,          // canvas isobar labels
  detail: 1,          // detail tier (view-sized grids) on top of the world grids
  pad: 0.5,           // detail bbox padding, share of the view per side: 0.25 | 0.5 | 1
  cache: 48,          // detail frames kept (LRU over all view keys)
  ahead: 2,           // prefetch window in seconds of playback
  inflight: 6,        // max api requests in flight per layer
  sweep: 600,         // jump sweep: max duration ms
};
const NUM = new Set(Object.keys(DEFAULTS).filter((k) => typeof DEFAULTS[k] === 'number'));
export const RENDERERS = { heatmap: ['canvas', 'webgl'], particles: ['canvas', 'webgl'], contours: ['canvas', 'webgl'], events: ['canvas'] };

export const settings = { ...DEFAULTS };
const subs = new Set();

function readHash() {
  const q = new URLSearchParams(location.hash.slice(1));
  for (const k of Object.keys(DEFAULTS)) {
    if (!q.has(k)) continue;
    const v = q.get(k);
    if (NUM.has(k) && !Number.isFinite(+v)) continue;
    settings[k] = NUM.has(k) ? +v : v;
  }
  for (const [id, allowed] of Object.entries(RENDERERS)) if (!allowed.includes(settings[id])) settings[id] = DEFAULTS[id];
  settings.n = Math.min(65000, Math.max(100, Math.round(settings.n))); // a link must not be able to ask for any size
  settings.inflight = Math.min(12, Math.max(1, settings.inflight));
  settings.cache = Math.min(200, Math.max(4, settings.cache));
  settings.iso = [2, 4, 10].includes(settings.iso) ? settings.iso : DEFAULTS.iso;
  settings.gres = Math.min(2, Math.max(0, settings.gres));
  settings.res = Math.min(1, Math.max(0.25, settings.res));
  settings.dpr = Math.min(2, Math.max(1, settings.dpr));
  settings.isteps = Math.min(64, Math.max(1, settings.isteps));
}
readHash();

function writeHash() {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(settings)) if (v !== DEFAULTS[k]) q.set(k, v);
  const s = q.toString();
  history.replaceState(null, '', `${location.pathname}${location.search}${s ? '#' + s : ''}`);
}

/** Change one or more settings; subscribers get the changed keys. */
export function setSettings(patch) {
  const changed = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS) || settings[k] === v) continue;
    settings[k] = v;
    changed.push(k);
  }
  if (!changed.length) return;
  writeHash();
  for (const fn of subs) fn(changed);
}

export function resetSettings() {
  setSettings(DEFAULTS);
}

export function onSettings(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}
