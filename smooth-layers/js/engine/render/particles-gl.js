// Wind particles, WebGL2 (GPGPU). Same rules as particles-canvas.js, on the GPU:
//   state texture (RGBA32F, S×S): x, y in mercator 0..1 (unwrapped x), age, maxAge  — swapped between 2 buffers
//   1 update pass  : advect through mix(A, B, f) of the wind grids (RG32F slots), respawn one particle when it ages out
//                    or leaves the view (hash-based random)
//   2 trail pass   : previous trail × (1 − FADE·dt), shifted by the pan offset; cleared on zoom/resize
//   3 segment pass : GL_LINES prev → next per particle into the trail (skipped when age did not grow = respawned)
//   4 present      : trail texture → canvas
// Needs EXT_color_buffer_float (render to float). Without it the constructor throws and the layer falls back to canvas.

import { getGL, program, lutTexture, GridTextures, glslGrids, VS_FULLSCREEN, slotGrids, loseContext, texParams } from '../gl.js';
import { makeLUT, WIND_STOPS } from '../../colors.js';
import { settings } from '../settings.js';

const SPEED = 0.13;   // css px per (m/s) per 60 fps frame
const FADE = 0.06;
const BUCKETS = 12;

const FS_UPDATE = `#version 300 es
precision highp float;
precision highp int;
${glslGrids('rg')}
uniform highp sampler2D uState;
uniform vec3 uView;    // left, top, scale
uniform vec2 uSize;    // view width, height (css px)
uniform float uF, uDt, uShift, uSpeed;
uniform uint uSeed;
uniform int uN, uS;
out vec4 outState;
const float PI = 3.141592653589793;

uint pcg(uint v) { uint s = v * 747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
float rnd(inout uint h) { h = pcg(h); return float(h) / 4294967295.0; }

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(uState, c, 0);
  int id = c.y * uS + c.x;
  if (id >= uN) { outState = s; return; }
  float mx = s.x + uShift, my = s.y, age = s.z + uDt, maxAge = s.w;
  float px = mx * uView.z - uView.x, py = my * uView.z - uView.y;
  float lng = mx * 360.0 - 180.0;
  float lat = degrees(atan(sinh(PI - 2.0 * PI * my)));
  vec2 uv;
  bool ok = mixAt(lng, lat, uF, uv);
  bool dead = age > maxAge || !ok || px < 0.0 || py < 0.0 || px > uSize.x || py > uSize.y;
  float nx = px + uv.x * uSpeed * uDt, ny = py - uv.y * uSpeed * uDt;
  if (nx < 0.0 || ny < 0.0 || nx > uSize.x || ny > uSize.y) dead = true;
  if (dead) {
    uint h = uint(id) * 1664525u + uSeed;
    nx = rnd(h) * uSize.x;
    ny = rnd(h) * uSize.y;
    maxAge = 50.0 + rnd(h) * 90.0;
    age = 0.0;
  }
  outState = vec4((uView.x + nx) / uView.z, (uView.y + ny) / uView.z, age, maxAge);
}`;

const VS_LINES = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uPrev, uNext;
uniform vec3 uView;
uniform vec2 uSize;
uniform float uShift, uDt, uSpeed, uMaxSpeed;
uniform int uN, uS;
out float vBucket;
void main() {
  int p = gl_VertexID >> 1;
  ivec2 c = ivec2(p % uS, p / uS);
  vec4 a = texelFetch(uPrev, c, 0), b = texelFetch(uNext, c, 0);
  a.x += uShift;
  // respawned this step: no segment. A live particle's age always grows (dt > 0 here); a respawn sets it to 0.
  // '<=' (not '<') also catches a particle that respawned on the previous step too (age 0 → 0), which otherwise
  // draws a line between two random points.
  if (p >= uN || b.z <= a.z) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vBucket = 0.0; return; }
  vec2 pos = (gl_VertexID & 1) == 0 ? a.xy : b.xy;
  vec2 px = pos * uView.z - uView.xy;
  vec2 clip = px / uSize * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  float speed = length((b.xy - a.xy) * uView.z) / max(1e-4, uSpeed * uDt);
  vBucket = min(${BUCKETS - 1}.0, floor(speed / uMaxSpeed * ${BUCKETS}.0));
}`;

const FS_LINES = `#version 300 es
precision highp float;
uniform sampler2D uLut;
in float vBucket;
out vec4 outColor;
void main() {
  vec3 c = texelFetch(uLut, ivec2(int(vBucket), 0), 0).rgb;
  outColor = vec4(c * 0.9, 0.9); // premultiplied, alpha as the canvas renderer
}`;

const FS_FADE = `#version 300 es
precision highp float;
uniform sampler2D uTrail;
uniform vec2 uOffset;  // device px, GL orientation
uniform float uKeep;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy + uOffset);
  ivec2 sz = textureSize(uTrail, 0);
  if (p.x < 0 || p.y < 0 || p.x >= sz.x || p.y >= sz.y) { outColor = vec4(0.0); return; }
  // floor, not round: with 8-bit storage a rounded fade gets stuck near 8/255 and leaves grey ghosts on white
  outColor = floor(texelFetch(uTrail, p, 0) * uKeep * 255.0) / 255.0;
}`;

const FS_COPY = `#version 300 es
precision highp float;
uniform sampler2D uTrail;
out vec4 outColor;
void main() { outColor = texelFetch(uTrail, ivec2(gl_FragCoord.xy), 0); }`;

export class ParticlesGL {
  static resolution(_s, dpr) { return dpr; }

  constructor(host, { src, stats }) {
    this.host = host;
    this.src = src;
    this.stats = stats;
    this.animated = true;
    const gl = (this.gl = getGL(host.canvas));
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('EXT_color_buffer_float missing');
    this.pUpdate = program(gl, VS_FULLSCREEN, FS_UPDATE);
    this.pLines = program(gl, VS_LINES, FS_LINES);
    this.pFade = program(gl, VS_FULLSCREEN, FS_FADE);
    this.pCopy = program(gl, VS_FULLSCREEN, FS_COPY);
    this.vao = gl.createVertexArray();
    this.textures = new GridTextures(gl, { channels: 2, stats, name: 'particles' });
    const lut = makeLUT(WIND_STOPS, BUCKETS);
    this.maxSpeed = lut.max;
    this.lut = lutTexture(gl, lut);
    this.n = settings.n;
    this.S = Math.ceil(Math.sqrt(this.n));
    this.state = [this.makeTarget(this.S, this.S, true), this.makeTarget(this.S, this.S, true)];
    this.trail = null; // [{tex, fbo}, {tex, fbo}] at canvas size
    this.cur = 0;      // state[cur] = latest
    this.tcur = 0;
    this.view = null;
    this.spawned = false;
    this.seed = 1;
  }

  makeTarget(w, h, float) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    texParams(gl);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer incomplete');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fbo };
  }

  freeTarget(t) {
    if (!t) return;
    this.gl.deleteTexture(t.tex);
    this.gl.deleteFramebuffer(t.fbo);
  }

  spawn(view) {
    const gl = this.gl, S = this.S, data = new Float32Array(S * S * 4);
    for (let i = 0; i < this.n; i++) {
      const maxAge = 50 + Math.random() * 90;
      data[i * 4] = (view.left + Math.random() * view.width) / view.scale;
      data[i * 4 + 1] = (view.top + Math.random() * view.height) / view.scale;
      data[i * 4 + 2] = Math.random() * maxAge;
      data[i * 4 + 3] = maxAge;
    }
    for (const t of this.state) {
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, S, S, gl.RGBA, gl.FLOAT, data);
    }
    this.spawned = true;
  }

  draw(view, mix, { dt }) {
    const gl = this.gl, host = this.host;
    const pv = this.view;
    const resized = host.begin(view);
    const W = host.canvas.width, H = host.canvas.height, d = host.res;
    if (!this.spawned) this.spawn(view);
    let clearTrail = resized || !this.trail || (pv && view.zoom !== pv.zoom);
    if (resized || !this.trail) {
      this.trail?.forEach((t) => this.freeTarget(t));
      this.trail = [this.makeTarget(W, H, false), this.makeTarget(W, H, false)];
    }
    const k = pv ? Math.round((view.center.lng - pv.center.lng) / 360) : 0; // centre wrapped
    const panX = pv && !clearTrail ? (view.left - pv.left - k * view.scale) * d : 0;
    const panY = pv && !clearTrail ? (view.top - pv.top) * d : 0;
    this.view = view;
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);

    // 1. update
    const prev = this.state[this.cur], next = this.state[1 - this.cur];
    gl.bindFramebuffer(gl.FRAMEBUFFER, next.fbo);
    gl.viewport(0, 0, this.S, this.S);
    const pu = this.pUpdate;
    gl.useProgram(pu);
    this.textures.bindSlots(pu, slotGrids(this.src, mix), 0);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, prev.tex);
    gl.uniform1i(pu.u('uState'), 5);
    gl.uniform3f(pu.u('uView'), view.left, view.top, view.scale);
    gl.uniform2f(pu.u('uSize'), view.width, view.height);
    gl.uniform1f(pu.u('uF'), mix.f);
    gl.uniform1f(pu.u('uDt'), dt);
    gl.uniform1f(pu.u('uShift'), k);
    gl.uniform1f(pu.u('uSpeed'), SPEED);
    gl.uniform1ui(pu.u('uSeed'), (this.seed = (this.seed * 1103515245 + 12345) >>> 0));
    gl.uniform1i(pu.u('uN'), this.n);
    gl.uniform1i(pu.u('uS'), this.S);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. trail fade (+ pan shift) into the other trail buffer
    const tPrev = this.trail[this.tcur], tNext = this.trail[1 - this.tcur];
    gl.bindFramebuffer(gl.FRAMEBUFFER, tNext.fbo);
    gl.viewport(0, 0, W, H);
    if (clearTrail) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    } else {
      const pf = this.pFade;
      gl.useProgram(pf);
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, tPrev.tex);
      gl.uniform1i(pf.u('uTrail'), 6);
      gl.uniform2f(pf.u('uOffset'), Math.round(panX), -Math.round(panY));
      gl.uniform1f(pf.u('uKeep'), 1 - Math.min(1, FADE * dt));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // 3. segments prev → next
    if (dt > 0) {
      const pl = this.pLines;
      gl.useProgram(pl);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, prev.tex);
      gl.uniform1i(pl.u('uPrev'), 5);
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, next.tex);
      gl.uniform1i(pl.u('uNext'), 6);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.lut);
      gl.uniform1i(pl.u('uLut'), 4);
      gl.uniform3f(pl.u('uView'), view.left, view.top, view.scale);
      gl.uniform2f(pl.u('uSize'), view.width, view.height);
      gl.uniform1f(pl.u('uShift'), k);
      gl.uniform1f(pl.u('uDt'), dt);
      gl.uniform1f(pl.u('uSpeed'), SPEED);
      gl.uniform1f(pl.u('uMaxSpeed'), this.maxSpeed);
      gl.uniform1i(pl.u('uN'), this.n);
      gl.uniform1i(pl.u('uS'), this.S);
      gl.drawArrays(gl.LINES, 0, this.n * 2);
      gl.disable(gl.BLEND);
    }

    // 4. present
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    const pc = this.pCopy;
    gl.useProgram(pc);
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, tNext.tex);
    gl.uniform1i(pc.u('uTrail'), 6);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    this.cur = 1 - this.cur;
    this.tcur = 1 - this.tcur;
  }

  debug() { return { n: this.n, S: this.S, textures: this.textures.map.size }; }

  destroy() {
    const gl = this.gl;
    this.textures.destroy();
    this.state.forEach((t) => this.freeTarget(t));
    this.trail?.forEach((t) => this.freeTarget(t));
    gl.deleteTexture(this.lut);
    for (const p of [this.pUpdate, this.pLines, this.pFade, this.pCopy]) gl.deleteProgram(p);
    gl.deleteVertexArray(this.vao);
    loseContext(gl);
  }
}
