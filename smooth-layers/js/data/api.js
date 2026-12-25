// The layers' only way to get data. It behaves like a remote API: whole frames only, one box at a time, and slow.
const LATENCY = { min: 80, max: 450, spike: 1500, spikeChance: 0.04 };

export function createApi({ frames, stepHours }) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const waiting = new Map();
  let id = 0;
  worker.onmessage = ({ data }) => { waiting.get(data.id)?.resolve(data.result); waiting.delete(data.id); };
  worker.onerror = (e) => { for (const w of waiting.values()) w.reject(new Error(e.message || 'data worker failed')); waiting.clear(); };

  const delay = () => LATENCY.min + Math.random() * (LATENCY.max - LATENCY.min) + (Math.random() < LATENCY.spikeChance ? LATENCY.spike : 0);

  return (kind) => (frame, { bbox, zoom, signal } = {}) => new Promise((resolve, reject) => {
    if (!Number.isInteger(frame) || frame < 0 || frame >= frames) throw new RangeError(`no frame ${frame}`);
    const stop = () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) return stop();
      waiting.set(++id, { resolve, reject });
      worker.postMessage({ id, request: { kind, bbox, zoom, hour: frame * stepHours } });
    }, delay());
    signal?.addEventListener('abort', stop, { once: true });
  });
}
