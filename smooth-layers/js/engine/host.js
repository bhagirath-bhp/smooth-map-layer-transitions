// One canvas per layer, laid over the whole map. Layers redraw for the current view, so nothing has to be re-anchored.
import { lngToWorldX, latToWorldY } from '../mercator.js';

export class CanvasHost {
  constructor(map, { z = 1, resolution = 1 } = {}) {
    this.map = map;
    this.z = z;
    this.res = resolution; // canvas px per css px
    this.canvas = document.createElement('canvas');
    this.canvas.style.zIndex = z;
    map.el.append(this.canvas);
  }
  get ready() { return true; }
  currentView() { return this.map.view(); }

  /** A canvas keeps its first context type, so switching 2D ⇄ WebGL2 needs a new element. */
  resetCanvas(resolution) {
    const c = document.createElement('canvas');
    c.style.cssText = this.canvas.style.cssText;
    this.canvas.replaceWith(c);
    this.canvas = c;
    this.res = resolution;
  }
  /** Match the canvas to the view. True if the size changed, which also clears it. */
  begin(view) {
    const W = Math.max(1, Math.round(view.width * this.res)), H = Math.max(1, Math.round(view.height * this.res));
    if (this.canvas.width === W && this.canvas.height === H) return false;
    this.canvas.width = W;
    this.canvas.height = H;
    return true;
  }
  setOpacity(o) { this.canvas.style.opacity = o; }
  setVisible(v) { this.canvas.style.display = v ? '' : 'none'; }
  destroy() { this.canvas.remove(); }
}

const ids = new WeakMap();
let next = 0;
/** Small number that identifies an object; 0 for none. */
export function gid(o) {
  if (!o) return 0;
  if (!ids.has(o)) ids.set(o, ++next);
  return ids.get(o);
}
export const viewSig = (v) => [v.center.lat, v.center.lng, v.zoom, v.width, v.height].join('|');

/** fn(shift) for every copy of the world in which [minX, maxX] is visible. */
export function forEachCopy(minX, maxX, pad, view, fn) {
  const last = Math.floor((view.width + pad - minX) / view.scale);
  for (let k = Math.ceil((-pad - maxX) / view.scale); k <= last; k++) fn(k * view.scale);
}
export const project = (lng, lat, view) => [lngToWorldX(lng, view.scale) - view.left, latToWorldY(lat, view.scale) - view.top];
