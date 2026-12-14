// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// The WebGL2 pass: a picture's pixels through the colour maths of
// grade.js (key, grade, curves, filter), then blurs, sharpening and RGB
// splits in the order a clip's effect stack gives them, on the GPU. The 2D
// canvas still places and blends layers; this does the per-pixel work,
// the same in every browser with WebGL2, Safari's included, which has no
// canvas `filter`.
//
// One WebGL2 context per thread, made on first use. `gpuPass` returns
// its canvas, which holds the result until the next call.

const VERTEX = `#version 300 es
uniform bool u_flip;
out vec2 v_uv;
void main() {
  vec2 p = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  v_uv = p;
  vec2 pos = p * 2.0 - 1.0;
  if (u_flip) pos.y = -pos.y;
  gl_Position = vec4(pos, 0.0, 1.0);
}`;

// Mirrors gradePixel in grade.js. Reads unpremultiplied colour, writes
// premultiplied.
const COLOR = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_src;
uniform sampler2D u_lut;
uniform bool u_useLut;
uniform bool u_useHues;
uniform highp sampler3D u_lut3d;
uniform bool u_useLut3d;
uniform float u_lutSize;
uniform float u_lutStrength;
uniform bool u_useMatrix;
uniform mat3 u_matrix;
uniform vec3 u_offset;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_saturation;
uniform vec3 u_balance;
uniform vec3 u_lift;
uniform vec3 u_gamma;
uniform vec3 u_gain;
uniform bool u_key;
uniform vec2 u_keyColor;
uniform vec2 u_keyDir;
uniform float u_near;
uniform float u_soft;
uniform float u_spill;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 rgbHsv(vec3 c) {
  float mx = max(c.r, max(c.g, c.b));
  float d = mx - min(c.r, min(c.g, c.b));
  float h = 0.0;
  if (d > 0.0) {
    if (mx == c.r) h = (c.g - c.b) / d;
    else if (mx == c.g) h = 2.0 + (c.b - c.r) / d;
    else h = 4.0 + (c.r - c.g) / d;
    h = fract(h / 6.0);
  }
  return vec3(h, mx > 0.0 ? d / mx : 0.0, mx);
}

vec3 hsvRgb(vec3 c) {
  vec3 k = clamp(abs(fract(c.x + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
  return c.z * (1.0 + (k - 1.0) * c.y);
}

// Mirrors huePixel: the hue curves sit in row 1 of the lookup.
vec3 hueCurves(vec3 c) {
  vec3 hsv = rgbHsv(c);
  if (hsv.y <= 0.0) return c;
  float f = hsv.x * 256.0;
  int i0 = int(floor(f)) % 256;
  int i1 = (i0 + 1) % 256;
  vec3 at = mix(texelFetch(u_lut, ivec2(i0, 1), 0).rgb,
                texelFetch(u_lut, ivec2(i1, 1), 0).rgb, fract(f)) * (255.0 / 254.0);
  float h = hsv.x + at.r - 0.5;
  float s = clamp(hsv.y * 2.0 * at.g, 0.0, 1.0);
  float lift = (at.b - 0.5) * hsv.y;
  return clamp(hsvRgb(vec3(h, s, hsv.z)) + lift, 0.0, 1.0);
}

vec2 chromaOf(vec3 c) {
  float y = dot(c, LUMA);
  return vec2((c.b - y) / 1.8556, (c.r - y) / 1.5748);
}

void main() {
  vec4 src = texture(u_src, v_uv);
  vec3 c = src.rgb;
  float a = src.a;
  if (u_key) {
    vec2 cc = chromaOf(c);
    a *= smoothstep(u_near, u_near + u_soft, distance(cc, u_keyColor));
    float along = dot(cc, u_keyDir);
    if (along > 0.0 && u_spill > 0.0) {
      float y = dot(c, LUMA);
      vec2 n = cc - u_spill * along * u_keyDir;
      float r = y + 1.5748 * n.y;
      float b = y + 1.8556 * n.x;
      c = vec3(r, (y - LUMA.r * r - LUMA.b * b) / LUMA.g, b);
    }
  }
  c = c * u_exposure * u_balance;
  c = max(c, 0.0);
  c += u_lift * (1.0 - min(c, 1.0));
  c = pow(max(c, 0.0), 1.0 / max(vec3(0.1), 1.0 + u_gamma));
  c *= max(vec3(0.0), 1.0 + u_gain);
  c = (c - 0.5) * u_contrast + 0.5;
  float y = dot(c, LUMA);
  c = clamp(y + (c - y) * u_saturation, 0.0, 1.0);
  if (u_useLut) {
    c = vec3(
      texture(u_lut, vec2((c.r * 255.0 + 0.5) / 256.0, 0.25)).r,
      texture(u_lut, vec2((c.g * 255.0 + 0.5) / 256.0, 0.25)).g,
      texture(u_lut, vec2((c.b * 255.0 + 0.5) / 256.0, 0.25)).b);
  }
  if (u_useHues) c = hueCurves(c);
  if (u_useLut3d) {
    vec3 at = c * ((u_lutSize - 1.0) / u_lutSize) + 0.5 / u_lutSize;
    c = mix(c, texture(u_lut3d, at).rgb, u_lutStrength);
  }
  if (u_useMatrix) c = u_matrix * c + u_offset;
  c = clamp(c, 0.0, 1.0);
  a = clamp(a, 0.0, 1.0);
  outColor = vec4(c * a, a);
}`;

// One direction of a Gaussian blur over premultiplied colour, in at most
// 32 steps a side.
const BLUR = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_src;
uniform vec2 u_texel;
uniform float u_sigma;
void main() {
  float reach = u_sigma * 3.0;
  float step = max(1.0, reach / 32.0);
  vec4 sum = texture(u_src, v_uv);
  float total = 1.0;
  for (int i = 1; i <= 32; i++) {
    float x = float(i) * step;
    if (x > reach) break;
    float w = exp(-x * x / (2.0 * u_sigma * u_sigma));
    sum += (texture(u_src, v_uv + u_texel * x) + texture(u_src, v_uv - u_texel * x)) * w;
    total += 2.0 * w;
  }
  outColor = sum / total;
}`;

// Sharpen, then RGB split, over premultiplied colour; effectSteps asks
// for one at a time, so the stack's order holds. Mirrors
// detailPixel in looks.js: whole-pixel offsets, so it samples texel
// centres and matches the CPU exactly.
const DETAIL = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_src;
uniform vec2 u_texel;
uniform float u_sharpen;
uniform float u_split;
vec4 sharp(vec2 uv) {
  vec4 c = texture(u_src, uv);
  if (u_sharpen <= 0.0) return c;
  vec4 n = texture(u_src, uv + vec2(0.0, u_texel.y)) +
    texture(u_src, uv - vec2(0.0, u_texel.y)) +
    texture(u_src, uv + vec2(u_texel.x, 0.0)) +
    texture(u_src, uv - vec2(u_texel.x, 0.0));
  vec3 rgb = c.rgb * (1.0 + 4.0 * u_sharpen) - u_sharpen * n.rgb;
  return vec4(clamp(rgb, 0.0, c.a), c.a);
}
void main() {
  vec4 c = sharp(v_uv);
  if (u_split <= 0.0) { outColor = c; return; }
  vec4 r = sharp(v_uv - vec2(u_split * u_texel.x, 0.0));
  vec4 b = sharp(v_uv + vec2(u_split * u_texel.x, 0.0));
  outColor = vec4(r.r, c.g, b.b, max(max(r.a, c.a), b.a));
}`;

let state = null;
let unavailable = false;
let switchedOff = false;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    throw new Error(`video: shader: ${gl.getShaderInfoLog(shader)}`);
  return shader;
}

function program(gl, fragment) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS))
    throw new Error(`video: program: ${gl.getProgramInfoLog(p)}`);
  const uniforms = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const { name } = gl.getActiveUniform(p, i);
    uniforms[name] = gl.getUniformLocation(p, name);
  }
  return { p, u: uniforms };
}

function texture(gl, filter) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

const GL_OPTIONS = {
  alpha: true,
  premultipliedAlpha: true,
  preserveDrawingBuffer: true,
  antialias: false,
  depth: false,
  stencil: false,
};

// A canvas with a WebGL2 context: offscreen where it can be, else a
// page canvas (Safari 16 has OffscreenCanvas, but only for 2D).
function glCanvas() {
  const makers = [
    () => typeof OffscreenCanvas !== "undefined" && new OffscreenCanvas(1, 1),
    () => typeof document !== "undefined" && document.createElement("canvas"),
  ];
  for (const make of makers) {
    const canvas = make();
    const gl = canvas && canvas.getContext("webgl2", GL_OPTIONS);
    if (gl) return { canvas, gl };
  }
  return null;
}

function setup() {
  const found = glCanvas();
  if (!found) return null;
  const { canvas, gl } = found;
  const s = {
    canvas,
    gl,
    color: program(gl, COLOR),
    blur: program(gl, BLUR),
    detail: program(gl, DETAIL),
    src: texture(gl, gl.NEAREST),
    lut: texture(gl, gl.LINEAR),
    lut3d: gl.createTexture(),
    lut3dTable: null,
    targets: [0, 1].map(() => ({ tex: texture(gl, gl.LINEAR), fbo: gl.createFramebuffer() })),
    size: [0, 0],
  };
  gl.bindTexture(gl.TEXTURE_2D, s.lut);
  // Row 0: the RGB curves; row 1: the hue curves.
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindTexture(gl.TEXTURE_3D, s.lut3d);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
    gl.texParameteri(gl.TEXTURE_3D, k, gl.LINEAR);
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R])
    gl.texParameteri(gl.TEXTURE_3D, k, gl.CLAMP_TO_EDGE);
  return s;
}

// Turns the pass off, as on a machine without WebGL2, or back on. For
// tests of the 2D path.
export function setGpuOff(off) {
  switchedOff = !!off;
}

function context() {
  if (unavailable || switchedOff) return null;
  if (state && !state.gl.isContextLost()) return state;
  try {
    state = setup();
  } catch (cause) {
    console.warn("video: no WebGL2 pass", cause);
    state = null;
  }
  if (!state) unavailable = true;
  return state;
}

// Whether this thread can run the pass.
export const hasGpu = () => !!context();

function resize(s, w, h) {
  if (s.size[0] === w && s.size[1] === h) return;
  const { gl } = s;
  s.canvas.width = w;
  s.canvas.height = h;
  for (const t of s.targets) {
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  s.size = [w, h];
}

function draw(s, prog, input, target, set) {
  const { gl } = s;
  gl.bindFramebuffer(gl.FRAMEBUFFER, target?.fbo ?? null);
  gl.viewport(0, 0, s.size[0], s.size[1]);
  gl.useProgram(prog.p);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, input);
  gl.uniform1i(prog.u.u_src, 0);
  // The canvas shows row 0 at the top; framebuffers keep it at row 0.
  gl.uniform1i(prog.u.u_flip, target ? 0 : 1);
  set(gl, prog.u);
  gl.disable(gl.BLEND);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

function setColor(s, gl, u, p) {
  const none = !p;
  gl.uniform1f(u.u_exposure, none ? 1 : p.exposure);
  gl.uniform1f(u.u_contrast, none ? 1 : p.contrast);
  gl.uniform1f(u.u_saturation, none ? 1 : p.saturation);
  gl.uniform3fv(u.u_balance, none ? [1, 1, 1] : p.balance);
  gl.uniform3fv(u.u_lift, none ? [0, 0, 0] : p.lift);
  gl.uniform3fv(u.u_gamma, none ? [0, 0, 0] : p.gamma);
  gl.uniform3fv(u.u_gain, none ? [0, 0, 0] : p.gain);
  gl.uniform1i(u.u_useLut, p?.lut ? 1 : 0);
  gl.uniform1i(u.u_useHues, p?.hueLut ? 1 : 0);
  if (p?.lut || p?.hueLut) {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, s.lut);
    if (p.lut)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, p.lut);
    if (p.hueLut)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 1, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, p.hueLut);
    gl.uniform1i(u.u_lut, 1);
    gl.activeTexture(gl.TEXTURE0);
  }
  // The 3D sampler keeps its own unit, used or not, so it never shares
  // one with a 2D sampler.
  gl.uniform1i(u.u_lut3d, 2);
  const l3 = p?.lut3d;
  gl.uniform1i(u.u_useLut3d, l3 ? 1 : 0);
  if (l3) {
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, s.lut3d);
    if (s.lut3dTable !== l3.table) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, l3.size, l3.size, l3.size, 0,
                    gl.RGBA, gl.UNSIGNED_BYTE, l3.table);
      s.lut3dTable = l3.table;
    }
    gl.uniform1f(u.u_lutSize, l3.size);
    gl.uniform1f(u.u_lutStrength, l3.strength);
    gl.activeTexture(gl.TEXTURE0);
  }
  gl.uniform1i(u.u_useMatrix, p?.matrix ? 1 : 0);
  if (p?.matrix) {
    const m = p.matrix;
    // Column-major.
    gl.uniformMatrix3fv(u.u_matrix, false, [
      m[0][0], m[1][0], m[2][0],
      m[0][1], m[1][1], m[2][1],
      m[0][2], m[1][2], m[2][2],
    ]);
    gl.uniform3fv(u.u_offset, [m[0][3], m[1][3], m[2][3]]);
  }
  const k = p?.chroma;
  gl.uniform1i(u.u_key, k ? 1 : 0);
  if (k) {
    gl.uniform2fv(u.u_keyColor, k.key);
    gl.uniform2fv(u.u_keyDir, k.dir);
    gl.uniform1f(u.u_near, k.near);
    gl.uniform1f(u.u_soft, k.soft);
    gl.uniform1f(u.u_spill, k.spill);
  }
}

// `source` (a canvas, image or frame, `width` × `height`) through the
// colour pass with `params` (gradeParams, or null for none), then
// `stages` in order (the stages of an effectSteps "gpu" step: blurs and
// detail). Returns the canvas holding the result, premultiplied, or null
// without WebGL2.
export function gpuPass(source, width, height, params, stages = []) {
  const s = context();
  if (!s || width < 1 || height < 1) return null;
  const { gl } = s;
  resize(s, width, height);
  gl.bindTexture(gl.TEXTURE_2D, s.src);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

  const texel = [1 / width, 1 / height];
  const draws = [[s.color, (gl, u) => setColor(s, gl, u, params)]];
  for (const stage of stages) {
    if (stage.type === "blur" && stage.sigma > 0.3)
      for (const dir of [[texel[0], 0], [0, texel[1]]])
        draws.push([
          s.blur,
          (gl, u) => {
            gl.uniform2fv(u.u_texel, dir);
            gl.uniform1f(u.u_sigma, stage.sigma);
          },
        ]);
    else if (stage.type === "detail")
      draws.push([
        s.detail,
        (gl, u) => {
          gl.uniform2fv(u.u_texel, texel);
          gl.uniform1f(u.u_sharpen, stage.sharpen);
          gl.uniform1f(u.u_split, stage.split);
        },
      ]);
  }
  // Each draw reads the one before, the two targets taken in turn; the
  // last draws to the canvas.
  let input = s.src;
  draws.forEach(([prog, set], i) => {
    const target = i === draws.length - 1 ? null : s.targets[i % 2];
    draw(s, prog, input, target, set);
    input = target?.tex;
  });
  return s.canvas;
}
