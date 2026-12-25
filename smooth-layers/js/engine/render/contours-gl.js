// Pressure isobars, WebGL2. No geometry: per pixel, p = mix(pA, pB, f) of the pressure grids, q = (p − 1000) / iso,
// distance to the nearest isobar in device px = |q − round(q)| / fwidth(q), anti-aliased line of 1 css px
// (1.8 css px for majors every 20 hPa; iso = settings.iso, 2 | 4 | 10 hPa). Lines morph continuously with f.
// Known limits: no isobar labels (they need line geometry); where fwidth(q) > 0.5 (a tier seam or very steep
// gradient) nothing is drawn rather than a smear.

import { getGL, program, GridTextures, glslGrids, GLSL_VIEW, VS_FULLSCREEN, slotGrids, loseContext } from '../gl.js';
import { settings } from '../settings.js';

const FS = `#version 300 es
precision highp float;
precision highp int;
${GLSL_VIEW}
${glslGrids('r')}
uniform float uF, uIso;
out vec4 outColor;
void main() {
  vec2 ll = pixelLngLat();
  float p;
  bool ok = mixAt(ll.x, ll.y, uF, p);
  float q = (p - 1000.0) / uIso;
  float w = fwidth(q);            // derivatives before any discard (uniform control flow)
  if (!ok || isnan(p) || w <= 0.0 || w > 0.5) discard;
  float lvl = floor(q + 0.5);
  float dist = abs(q - lvl) / w;  // device px to the isobar
  bool major = abs(mod(lvl, 20.0 / uIso)) < 0.5;
  float halfW = (major ? 0.9 : 0.5) * uCanvas.y;
  float a = clamp(halfW + 0.5 - dist, 0.0, 1.0) * (major ? 0.85 : 0.45);
  if (a <= 0.0) discard;
  outColor = vec4(0.0, 0.0, 0.0, a); // black, premultiplied
}`;

export class ContoursGL {
  static resolution(_s, dpr) { return dpr; }

  constructor(host, { stats, src }) {
    this.host = host;
    this.src = src;
    this.animated = false;
    const gl = (this.gl = getGL(host.canvas));
    this.prog = program(gl, VS_FULLSCREEN, FS);
    this.vao = gl.createVertexArray();
    this.textures = new GridTextures(gl, { channels: 1, stats, name: 'contours' });
  }

  draw(view, mix) {
    const gl = this.gl, host = this.host;
    host.begin(view);
    const W = host.canvas.width, H = host.canvas.height;
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    this.textures.bindSlots(this.prog, slotGrids(this.src, mix), 0);
    gl.uniform3f(this.prog.u('uView'), view.left, view.top, view.scale);
    gl.uniform2f(this.prog.u('uCanvas'), H, host.res);
    gl.uniform1f(this.prog.u('uF'), mix.f);
    gl.uniform1f(this.prog.u('uIso'), settings.iso);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  debug() { return { textures: this.textures.map.size }; }

  destroy() {
    const gl = this.gl;
    this.textures.destroy();
    gl.deleteProgram(this.prog);
    gl.deleteVertexArray(this.vao);
    loseContext(gl);
  }
}
