// Shared WebGL2 helpers for the grid renderers (heatmap, particles, contours).
// Grids go up as float textures and are sampled by hand (texelFetch + bilinear), with the same lng wrap rule
// as locate() in js/grid.js. Four slots per draw: detail A, world A, detail B, world B.

export function getGL(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false });
  if (!gl) throw new Error('WebGL2 is not available');
  return gl;
}

export function program(gl, vs, fs) {
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  const v = sh(gl.VERTEX_SHADER, vs), f = sh(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  gl.deleteShader(v);
  gl.deleteShader(f);
  const cache = new Map();
  p.u = (name) => {
    if (!cache.has(name)) cache.set(name, gl.getUniformLocation(p, name));
    return cache.get(name);
  };
  return p;
}

export function texParams(gl, filter = gl.NEAREST) {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

/** 1-row RGBA8 colour table from makeLUT(). */
export function lutTexture(gl, lut) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, lut.size, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(lut.rgba.buffer));
  texParams(gl);
  return tex;
}

/**
 * Grid → texture cache (LRU). channels 1: grid.values as R32F; 2: grid.u/grid.v interleaved as RG32F.
 */
export class GridTextures {
  constructor(gl, { channels = 1, max = 24, stats = null, name = 'gl' } = {}) {
    this.gl = gl;
    this.channels = channels;
    this.max = max;
    this.stats = stats;
    this.name = name;
    this.map = new Map(); // grid → { tex, used }
    this.dummy = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.dummy);
    if (channels === 1) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 1, 1, 0, gl.RED, gl.FLOAT, new Float32Array([0]));
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, 1, 1, 0, gl.RG, gl.FLOAT, new Float32Array([0, 0]));
    texParams(gl);
  }

  get(grid) {
    if (!grid) return this.dummy;
    let e = this.map.get(grid);
    if (!e) {
      const gl = this.gl, t0 = performance.now();
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      if (this.channels === 1) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, grid.width, grid.height, 0, gl.RED, gl.FLOAT, grid.values);
      } else {
        const n = grid.width * grid.height, uv = new Float32Array(n * 2);
        for (let i = 0; i < n; i++) { uv[2 * i] = grid.u[i]; uv[2 * i + 1] = grid.v[i]; }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, grid.width, grid.height, 0, gl.RG, gl.FLOAT, uv);
      }
      texParams(gl);
      e = { tex, used: 0 };
      this.map.set(grid, e);
      this.stats?.sample(`${this.name}.uploadMs`, performance.now() - t0);
    }
    e.used = performance.now();
    return e.tex;
  }

  /** Bind 4 grids on texture units base..base+3 and set the slot uniforms (uBox, uDim, uWrap). */
  bindSlots(prog, grids, base = 0) {
    const gl = this.gl;
    const box = new Float32Array(16), dim = new Float32Array(16), wrap = new Float32Array(4);
    for (let i = 0; i < 4; i++) {
      const g = grids[i];
      gl.activeTexture(gl.TEXTURE0 + base + i);
      gl.bindTexture(gl.TEXTURE_2D, this.get(g));
      gl.uniform1i(prog.u(`uG${i}`), base + i);
      if (!g) continue;
      box.set(g.bbox, i * 4);
      dim.set([g.width, g.height, g.dx, g.dy], i * 4);
      wrap[i] = g.wrapX ? 1 : 0;
    }
    gl.uniform4fv(prog.u('uBox'), box);
    gl.uniform4fv(prog.u('uDim'), dim);
    gl.uniform1fv(prog.u('uWrap'), wrap);
    this.evict(grids);
  }

  evict(keep) {
    if (this.map.size <= this.max) return;
    const list = [...this.map].filter(([g]) => !keep.includes(g)).sort((a, b) => a[1].used - b[1].used);
    for (const [g, e] of list.slice(0, this.map.size - this.max)) {
      this.gl.deleteTexture(e.tex);
      this.map.delete(g);
    }
  }

  destroy() {
    for (const e of this.map.values()) this.gl.deleteTexture(e.tex);
    this.map.clear();
    this.gl.deleteTexture(this.dummy);
  }
}

/**
 * GLSL: four grid slots and `vec3 mixAt(lng, lat, f)` → (value.x, value.y, valid).
 * Per frame the detail grid wins where it covers the point, else the world grid. A missing frame falls back to the other.
 * swz = 'r' for scalar grids, 'rg' for vector grids.
 */
export function glslGrids(swz = 'r') {
  const vec = swz === 'r' ? 'float' : 'vec2';
  const zero = swz === 'r' ? '0.0' : 'vec2(0.0)';
  return `
uniform highp sampler2D uG0, uG1, uG2, uG3; // detailA, worldA, detailB, worldB
uniform vec4 uBox[4];   // w, s, e, n
uniform vec4 uDim[4];   // width, height, dx, dy (width 0 = empty slot)
uniform float uWrap[4];

bool locateGrid(int i, float lng, float lat, out ivec2 p0, out vec2 t) {
  vec4 box = uBox[i]; vec4 dim = uDim[i];
  if (dim.x < 1.5) return false;
  if (uWrap[i] > 0.5) lng = box.x + mod(lng - box.x, 360.0);
  else if (lng < box.x) lng += 360.0;
  else if (lng > box.z) lng -= 360.0;
  float fx = (lng - box.x) / dim.z;
  float fy = (box.w - lat) / dim.w;
  if (!(fx >= 0.0 && fy >= 0.0 && fx <= dim.x - 1.0 && fy <= dim.y - 1.0)) return false;
  int x0 = min(int(fx), int(dim.x) - 2), y0 = min(int(fy), int(dim.y) - 2);
  p0 = ivec2(x0, y0);
  t = vec2(fx - float(x0), fy - float(y0));
  return true;
}

${vec} bilin(highp sampler2D s, ivec2 p, vec2 t) {
  ${vec} a = texelFetch(s, p, 0).${swz};
  ${vec} b = texelFetch(s, p + ivec2(1, 0), 0).${swz};
  ${vec} c = texelFetch(s, p + ivec2(0, 1), 0).${swz};
  ${vec} d = texelFetch(s, p + ivec2(1, 1), 0).${swz};
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}

// slot pair (detail, world) for one frame
bool frameAt(int which, float lng, float lat, out ${vec} v) {
  ivec2 p; vec2 t;
  v = ${zero};
  if (which == 0) {
    if (locateGrid(0, lng, lat, p, t)) { v = bilin(uG0, p, t); return true; }
    if (locateGrid(1, lng, lat, p, t)) { v = bilin(uG1, p, t); return true; }
  } else {
    if (locateGrid(2, lng, lat, p, t)) { v = bilin(uG2, p, t); return true; }
    if (locateGrid(3, lng, lat, p, t)) { v = bilin(uG3, p, t); return true; }
  }
  return false;
}

// (value, valid) of mix(A, B, f)
bool mixAt(float lng, float lat, float f, out ${vec} v) {
  ${vec} a; ${vec} b;
  bool ha = frameAt(0, lng, lat, a);
  bool hb = frameAt(1, lng, lat, b);
  if (ha && hb) { v = mix(a, b, f); return true; }
  if (ha) { v = a; return true; }
  if (hb) { v = b; return true; }
  v = ${zero};
  return false;
}
`;
}

/** GLSL: view uniforms + pixel → lng/lat (Web Mercator, heading 0). */
export const GLSL_VIEW = `
uniform vec3 uView;   // left, top, scale (world px of the view at its zoom)
uniform vec2 uCanvas; // canvas height in px, canvas px per css px
const float PI = 3.141592653589793;
vec2 pixelLngLat() {
  float px = gl_FragCoord.x / uCanvas.y;
  float py = (uCanvas.x - gl_FragCoord.y) / uCanvas.y;
  float wx = uView.x + px;
  float wy = clamp(uView.y + py, 0.0, uView.z);
  return vec2(wx / uView.z * 360.0 - 180.0, degrees(atan(sinh(PI - 2.0 * PI * wy / uView.z))));
}
`;

export const VS_FULLSCREEN = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Grids for the 4 slots from a resolved mix: [dA, wA, dB, wB]. */
export function slotGrids(src, mix) {
  const a = src.get(mix.A), b = mix.B === mix.A ? a : src.get(mix.B);
  return [a.detail, a.world, b.detail, b.world];
}

export function loseContext(gl) {
  gl.getExtension('WEBGL_lose_context')?.loseContext();
}
