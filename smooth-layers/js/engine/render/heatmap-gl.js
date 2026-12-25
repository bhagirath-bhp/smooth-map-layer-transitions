// Heatmap, WebGL2. Per pixel: inverse mercator → bilinear on detail/world grids of A and B → mix(vA, vB, f) → colour table.
// Per change: uniforms + one fullscreen draw. Grids upload once per grid object.

import { getGL, program, lutTexture, GridTextures, glslGrids, GLSL_VIEW, VS_FULLSCREEN, slotGrids, loseContext } from '../gl.js';
import { makeLUT, PM25_STOPS } from '../../colors.js';

const FS = `#version 300 es
precision highp float;
precision highp int;
${GLSL_VIEW}
${glslGrids('r')}
uniform float uF;
uniform sampler2D uLut;
uniform vec2 uLutMap; // min, (size-1)/(max-min)
out vec4 outColor;
void main() {
  vec2 ll = pixelLngLat();
  float v;
  if (!mixAt(ll.x, ll.y, uF, v) || isnan(v)) discard;
  float size = float(textureSize(uLut, 0).x);
  int i = int(clamp((v - uLutMap.x) * uLutMap.y, 0.0, size - 1.0)); // same truncation as lut.index()
  outColor = vec4(texelFetch(uLut, ivec2(i, 0), 0).rgb, 1.0);
}`;

export class HeatmapGL {
  static resolution(s, dpr) { return s.gres || dpr; } // settings.gres: 0.25 | 0.5 | 1 css px, 0 = device px

  constructor(host, { stats, src }) {
    this.host = host;
    this.src = src;
    this.animated = false;
    const gl = (this.gl = getGL(host.canvas));
    this.prog = program(gl, VS_FULLSCREEN, FS);
    this.vao = gl.createVertexArray();
    this.textures = new GridTextures(gl, { channels: 1, stats, name: 'heatmap' });
    const lut = makeLUT(PM25_STOPS, 512);
    this.lut = lutTexture(gl, lut);
    gl.useProgram(this.prog);
    gl.uniform2f(this.prog.u('uLutMap'), lut.min, (lut.size - 1) / (lut.max - lut.min));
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
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.lut);
    gl.uniform1i(this.prog.u('uLut'), 4);
    gl.uniform3f(this.prog.u('uView'), view.left, view.top, view.scale);
    gl.uniform2f(this.prog.u('uCanvas'), H, host.res);
    gl.uniform1f(this.prog.u('uF'), mix.f);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  debug() { return { textures: this.textures.map.size }; }

  destroy() {
    const gl = this.gl;
    this.textures.destroy();
    gl.deleteTexture(this.lut);
    gl.deleteProgram(this.prog);
    gl.deleteVertexArray(this.vao);
    loseContext(gl);
  }
}
