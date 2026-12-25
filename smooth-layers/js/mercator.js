// Web Mercator, and an immutable snapshot of what the map shows.
const RAD = Math.PI / 180;
export const TILE = 256;
const POLE = 85.0511287798;

export const lngToWorldX = (lng, scale) => (lng / 360 + 0.5) * scale;
export const worldXToLng = (x, scale) => (x / scale - 0.5) * 360;
export function latToWorldY(lat, scale) {
  const phi = Math.min(POLE, Math.max(-POLE, lat)) * RAD;
  return (0.5 - Math.asinh(Math.tan(phi)) / (2 * Math.PI)) * scale;
}
export const worldYToLat = (y, scale) => Math.atan(Math.sinh((0.5 - y / scale) * 2 * Math.PI)) / RAD;

export class ViewState {
  constructor({ center, zoom, width, height }) {
    Object.assign(this, { center: { ...center }, zoom, width, height });
    this.scale = TILE * 2 ** zoom; // world width in css px
    this.left = lngToWorldX(center.lng, this.scale) - width / 2;
    this.top = latToWorldY(center.lat, this.scale) - height / 2;
  }
  lngAt(x) { return worldXToLng(this.left + x, this.scale); } // unwrapped
  latAt(y) { return worldYToLat(Math.min(this.scale, Math.max(0, this.top + y)), this.scale); }
  /** Bounds, padded by a share of the view on every side. */
  bbox(pad = 0) {
    const dx = this.width * pad, dy = this.height * pad;
    return {
      west: this.lngAt(-dx), east: this.lngAt(this.width + dx),
      north: Math.min(85, this.latAt(-dy)), south: Math.max(-85, this.latAt(this.height + dy)),
    };
  }
}
