import { InkMap } from './map.js';
import { Player } from './player.js';
import { createApi } from './data/api.js';
import { stats } from './stats.js';
import { PM25_STOPS, cssGradient } from './colors.js';
import { sampleScalar, sampleVector } from './grid.js';
import { SmoothLayer } from './engine/layer.js';
import { clock } from './engine/time.js';
import { settings, setSettings } from './engine/settings.js';
import { HeatmapGL } from './engine/render/heatmap-gl.js';
import { HeatmapCanvas } from './engine/render/heatmap-canvas.js';
import { ParticlesGL } from './engine/render/particles-gl.js';
import { ParticlesCanvas } from './engine/render/particles-canvas.js';
import { ContoursGL } from './engine/render/contours-gl.js';
import { ContoursCanvas } from './engine/render/contours-canvas.js';
import { EventsCanvas } from './engine/render/events.js';

const $ = (id) => document.getElementById(id);
const FRAMES = 72, STEP_HOURS = 3;
const HOME = { lat: 23.0225, lng: 72.5714 };

const phone = matchMedia('(max-width: 60ch)').matches;
const map = new InkMap($('map'), { center: HOME, zoom: phone ? 2.4 : 3 });
const player = new Player({ count: FRAMES, framesPerSecond: 1 });
const api = createApi({ frames: FRAMES, stepHours: STEP_HOURS });
const ctx = { map, player, stats, config: { playback: { framesPerSecond: 1 } }, api: null };
if (phone && !location.hash.includes('n=')) setSettings({ n: 2500 });

const layer = (id, z, kind, renderers, key, detail = true) => {
  const get = api(kind);
  return new SmoothLayer(ctx, { id, z, detail, renderers, key, fetch: (_api, frame, o) => get(frame, o) });
};
const layers = {
  heatmap: layer('heatmap', 1, 'pm25', { webgl: HeatmapGL, canvas: HeatmapCanvas }, (s) => `${s.heatmap}|${s.res}|${s.gres}`),
  contours: layer('contours', 3, 'pressure', { webgl: ContoursGL, canvas: ContoursCanvas }, (s) => s.contours),
  particles: layer('particles', 4, 'wind', { webgl: ParticlesGL, canvas: ParticlesCanvas }, (s) => `${s.particles}|${s.n}`),
  events: layer('events', 5, 'events', { canvas: EventsCanvas }, () => 'canvas', false),
};
map.load(new URL('../data/coast.bin', import.meta.url)).catch((err) => console.error(err));
map.change();

// ── time ──────────────────────────────────────────────────────────────────
const setTime = () => { for (const l of Object.values(layers)) l.setTime(player.time); };
player.addEventListener('time', setTime);
player.addEventListener('state', () => { $('play').textContent = player.playing ? 'pause' : 'play'; });
$('play').onclick = () => player.toggle();
$('back').onclick = () => player.step(-1);
$('next').onclick = () => player.step(1);
$('time').max = FRAMES - 1;
$('time').oninput = (e) => { player.pause(); player.set(+e.target.value); };
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('dialog')) return;
  const typing = e.target.closest('button, input, a');
  if (e.key === ' ' && !typing) player.toggle();
  else if (e.key === ',') player.step(-1);
  else if (e.key === '.') player.step(1);
  else if (e.key === 'b') choose('between', settings.curve === 'step' ? 'blend' : 'hold');
  else return;
  e.preventDefault();
});

// ── choices ───────────────────────────────────────────────────────────────
const apply = {
  between: (v) => setSettings(v === 'hold' ? { curve: 'step', jump: 'snap', arrival: 0 } : { curve: 'linear', jump: 'sweep', arrival: 150 }),
  renderer: (v) => setSettings({ heatmap: v, particles: v, contours: v }),
  count: (v) => setSettings({ n: +v }),
  speed: (v) => { player.speed = +v; },
};
function choose(name, value) {
  apply[name](value);
  sync();
}
function sync() {
  const now = { between: settings.curve === 'step' ? 'hold' : 'blend', renderer: settings.particles, count: String(settings.n), speed: String(player.speed) };
  for (const b of document.querySelectorAll('[data-set]')) b.setAttribute('aria-pressed', String(now[b.dataset.set] === b.value));
}
for (const b of document.querySelectorAll('[data-set]')) b.onclick = () => choose(b.dataset.set, b.value);
for (const b of document.querySelectorAll('[data-layer]')) {
  b.onclick = () => {
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on));
    layers[b.dataset.layer].setVisible(on);
  };
}
$('in').onclick = () => map.zoomBy(0.75);
$('out').onclick = () => map.zoomBy(-0.75);
$('about').onclick = () => $('notes').showModal();
$('close').onclick = () => $('notes').close();
$('ramp').style.background = cssGradient(PM25_STOPS);

// ── readout: the values under the pointer, mixed exactly as they are drawn ──
let pointer = null;
$('map').addEventListener('pointermove', (e) => {
  const r = $('map').getBoundingClientRect();
  pointer = [e.clientX - r.left - 1, e.clientY - r.top - 1];
});
$('map').addEventListener('pointerleave', () => { pointer = null; });

function valueAt(l, read) {
  const m = l.lastMix;
  if (!m) return null;
  const one = (frame) => { const g = l.src.get(frame); return (g.detail && read(g.detail)) ?? (g.world && read(g.world)) ?? null; };
  const a = one(m.A), b = one(m.B);
  return a && b ? a.map((v, i) => v + (b[i] - v) * m.f) : a ?? b;
}
const degrees = (v, plus, minus) => `${Math.abs(v).toFixed(4)}° ${v < 0 ? minus : plus}`;

function readout() {
  const v = map.view();
  if (!v) return;
  const lng = pointer ? ((((v.lngAt(pointer[0]) + 180) % 360) + 360) % 360) - 180 : map.center.lng;
  const lat = pointer ? v.latAt(pointer[1]) : map.center.lat;
  const scalar = (g) => { const x = sampleScalar(g, lng, lat); return Number.isNaN(x) ? null : [x]; };
  const vector = (g) => { const o = [0, 0]; return sampleVector(g, lng, lat, o) ? o : null; };
  const pm = valueAt(layers.heatmap, scalar), hpa = valueAt(layers.contours, scalar), uv = valueAt(layers.particles, vector);
  $('where').textContent = `LAT ${degrees(lat, 'N', 'S')} · LON ${degrees(lng, 'E', 'W')}`;
  $('values').textContent = [pm && `PM2.5 ${pm[0].toFixed(0)} µg/m³`, uv && `wind ${Math.hypot(...uv).toFixed(1)} m/s`, hpa && `${hpa[0].toFixed(0)} hPa`].filter(Boolean).join(' · ') || 'loading';
}

let shown = 0;
(function tick(now = 0) {
  requestAnimationFrame(tick);
  const t = clock.state().s, frame = Math.floor(t + 1e-6), minutes = Math.round((settings.curve === 'step' ? frame : t) * STEP_HOURS * 60);
  if (document.activeElement !== $('time') || player.playing) $('time').value = player.time;
  $('clock').textContent = `T+${String(Math.floor(minutes / 60)).padStart(3, '0')}h${String(minutes % 60).padStart(2, '0')}`;
  $('frame').textContent = settings.curve === 'step' || t === frame ? `frame ${frame}` : `${Math.round((t - frame) * 100)}% from frame ${frame} to ${frame + 1}`;
  if (now - shown > 120) {
    shown = now;
    readout();
    $('fps').textContent = `${Math.round(stats.fps())} fps`;
  }
})();

sync();
setTime();
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) player.play();
window.demo = { map, player, layers, clock, settings, stats };
