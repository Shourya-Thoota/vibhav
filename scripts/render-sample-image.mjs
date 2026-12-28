// The sample picture in the homepage's Image preview (2026-12-05): a blue glass paperweight on a pale desk in soft morning light, the
// prompt the preview shows. It is drawn here, by a small ray tracer that runs in headless Chrome, so the preview needs no model and no
// paid generation, and it is not presented as something VibhavGPT made: the homepage caption says it was rendered for the preview.
//
//   node scripts/render-sample-image.mjs [size] [samples]
//
// Writes scripts/design-fixture/sample-paperweight.webp, which the design fixture (scripts/design-capture.mjs) serves as the only picture
// in the gallery when asked for it (state.sampleImage). The site itself never ships it.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import { systemBrowser } from "./design-capture.mjs";

const SIZE = Number(process.argv[2] ?? 1600);
const SAMPLES = Number(process.argv[3] ?? 1024);
const TILE = 160;
export const SAMPLE_IMAGE = path.resolve("scripts/design-fixture/sample-paperweight.webp");

const SHADER = /* glsl */ `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform int uFrame;
uniform int uSpp;
out vec4 outColor;

uint seed;
uint pcg(uint v) { uint s = v * 747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
float rnd() { seed = pcg(seed); return float(seed) * (1.0 / 4294967296.0); }

const vec3 CEN = vec3(0.0, 0.86, 0.0);   // the paperweight: a glass sphere with a flat base, resting on the desk
const float RAD = 1.0;
const float CORE = 0.56;                 // a denser cobalt core inside it
const float WALLZ = -3.4;
const float IOR = 1.5;
const vec3 SIGMA = vec3(1.25, 0.55, 0.08);     // the glass's blue tint (absorption per unit length)
const vec3 CORE_SIGMA = vec3(2.6, 1.5, 0.30);
const vec3 SUNE = vec3(1.0, 0.86, 0.70) * 2.6; // low, warm morning sun through the window
const vec3 AMB = vec3(0.80, 0.84, 0.92) * 0.46;  // the room's cool fill

vec3 LSUN, LU, LV;
vec4 bubbles[6];

float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; } return s; }

bool hitSphere(vec3 ro, vec3 rd, vec3 c, float r, out float t0, out float t1) {
  vec3 oc = ro - c; float b = dot(oc, rd); float h = b * b - (dot(oc, oc) - r * r);
  if (h < 0.0) { t0 = t1 = -1.0; return false; }
  h = sqrt(h); t0 = -b - h; t1 = -b + h; return true;
}

vec3 deskAlbedo(vec3 p) {
  // Pale birch: long grain along x, with gentle waves and fine pores.
  float warp = fbm(vec2(p.x * 0.7, p.z * 1.3)) * 2.4;
  float g = fbm(vec2(p.x * 0.32, p.z * 6.5 + warp));
  float fine = vnoise(vec2(p.x * 1.6, p.z * 55.0));
  return mix(vec3(0.90, 0.84, 0.75), vec3(0.80, 0.71, 0.59), smoothstep(0.38, 0.78, g) * 0.55 + fine * 0.10);
}

// The sunlight reaches the desk through window panes: their bars throw soft lines, and the frame ends the light.
float bar(float x, float period, float width) { float d = abs(fract(x / period + 0.5) - 0.5) * period; return smoothstep(width * 0.5 - 0.03, width * 0.5 + 0.03, d); }
float windowMask(vec3 p) {
  float u = dot(p - CEN, LU), v = dot(p - CEN, LV);
  float inside = smoothstep(-3.5, -3.4, u) * smoothstep(3.5, 3.4, u) * smoothstep(-5.2, -5.1, v) * smoothstep(5.2, 5.1, v);
  return inside * bar(u - 1.18, 2.36, 0.11) * bar(v - 1.75, 3.5, 0.11);
}

vec3 env(vec3 d) {
  vec3 room = mix(vec3(0.78, 0.78, 0.79), vec3(0.95, 0.96, 0.99), clamp(d.y * 0.6 + 0.45, 0.0, 1.0));
  float cl = dot(d, LSUN);
  if (cl > 0.0) {
    float a = dot(d, LU) / cl, b = dot(d, LV) / cl;
    float win = step(abs(a), 0.46) * step(-0.34, b) * step(b, 0.42);
    win *= step(0.014, abs(a - 0.02)) * step(0.014, abs(b - 0.05));
    room = mix(room, vec3(6.0, 6.2, 6.5), win);
    if (cl > 0.99975) room += vec3(1.0, 0.9, 0.76) * 60.0;
  }
  return room;
}

// The core's density falls off smoothly from the centre (a Gaussian), integrated exactly along each path through the glass.
float erfApprox(float x) { float x2 = x * x; float a = 0.147; return sign(x) * sqrt(1.0 - exp(-x2 * (1.2732395 + a * x2) / (1.0 + a * x2))); }
float coreDepth(vec3 ro, vec3 rd, float t) {
  float tc = dot(CEN - ro, rd); vec3 q = ro + rd * tc - CEN; float d2 = dot(q, q);
  return exp(-d2 / (CORE * CORE)) * CORE * 0.8862269 * (erfApprox((t - tc) / CORE) - erfApprox(-tc / CORE));
}

vec3 cosineDir(vec3 n) {
  float r1 = rnd(), r2 = rnd(); float phi = 6.2831853 * r1; float r = sqrt(r2);
  vec3 t = normalize(abs(n.y) < 0.9 ? cross(n, vec3(0, 1, 0)) : cross(n, vec3(1, 0, 0))); vec3 b = cross(n, t);
  return normalize(t * cos(phi) * r + b * sin(phi) * r + n * sqrt(1.0 - r2));
}

// The bright spot the sphere focuses into its own shadow, on the far side from the window.
vec3 caustic(vec3 p) {
  vec3 P = CEN - LSUN * (CEN.y / LSUN.y);
  vec2 d = (p - P).xz; vec2 hl = normalize(LSUN.xz);
  float along = dot(d, hl) * LSUN.y, across = dot(d, vec2(-hl.y, hl.x));
  float r2 = (along * along + across * across) / (0.21 * 0.21);
  float spot = exp(-r2 * 1.5) * 5.5 + exp(-r2 * 0.25) * 0.9;
  return SUNE * exp(-SIGMA * 1.6) * spot * windowMask(p);
}

vec3 shadeDiffuse(vec3 p, vec3 n, vec3 alb, bool underGlass, bool isWall) {
  vec3 light = vec3(0);
  vec3 ls = normalize(LSUN + (vec3(rnd(), rnd(), rnd()) - 0.5) * 0.04);
  float ndl = isWall ? 0.0 : max(dot(n, ls), 0.0);
  if (ndl > 0.0) {
    float m = windowMask(p);
    if (m > 0.0) {
      vec3 vis = vec3(1);
      float a, b;
      if (hitSphere(p + n * 1e-3, ls, CEN, RAD, a, b) && b > 0.0) {
        float d = b - max(a, 0.0);
        vis = exp(-SIGMA * d) * (underGlass ? 0.85 : 0.13);
      }
      light += SUNE * ndl * m * vis;
    }
  }
  if (!underGlass && !isWall) light += caustic(p);
  vec3 dir = cosineDir(n);
  float a, b;
  float occ = (hitSphere(p + n * 1e-3, dir, CEN, RAD, a, b) && b > 0.0) ? (underGlass ? 0.55 : 0.22) : 1.0;
  light += AMB * occ;
  if (isWall) light += vec3(1.0, 0.95, 0.88) * (0.42 + 0.30 * smoothstep(3.0, -4.0, p.x)) * (1.0 - 0.12 * smoothstep(0.0, 6.0, p.y));
  else light += vec3(0.95, 0.94, 0.92) * 0.22 * occ;
  return alb * light;
}

bool cross_(inout vec3 rd, vec3 n, float eta) {
  float cosi = -dot(rd, n);
  vec3 t = refract(rd, n, eta);
  float F = 1.0;
  if (dot(t, t) > 0.0) {
    float r0 = (1.0 - eta) / (1.0 + eta); r0 *= r0;
    float c = eta > 1.0 ? -dot(t, n) : cosi;
    F = r0 + (1.0 - r0) * pow(1.0 - c, 5.0);
  }
  if (rnd() < F) { rd = reflect(rd, n); return false; }
  rd = normalize(t); return true;
}

vec3 radiance(vec3 ro, vec3 rd) {
  vec3 thr = vec3(1);
  int medium = 0; // 0 air, 1 glass, 2 + i inside bubble i
  for (int depth = 0; depth < 14; depth++) {
    if (medium == 0) {
      float t = 1e9; int id = -1;
      if (rd.y < 0.0) { float tt = -ro.y / rd.y; vec3 p = ro + rd * tt; if (tt > 1e-4 && p.z > WALLZ) { t = tt; id = 1; } }
      if (rd.z < 0.0) { float tt = (WALLZ - ro.z) / rd.z; vec3 p = ro + rd * tt; if (tt > 1e-4 && tt < t && p.y > 0.0) { t = tt; id = 2; } }
      float a, b;
      if (hitSphere(ro, rd, CEN, RAD, a, b) && a > 1e-4 && a < t && (ro + rd * a).y > 0.0) { t = a; id = 3; }
      if (id < 0) return thr * env(rd);
      vec3 p = ro + rd * t;
      if (id == 2) return thr * shadeDiffuse(p, vec3(0, 0, 1), vec3(0.93, 0.915, 0.89), false, true);
      if (id == 1) {
        float F = (0.04 + 0.96 * pow(1.0 - max(-rd.y, 0.0), 5.0)) * 0.55;
        if (rnd() < F) { ro = p + vec3(0, 1e-3, 0); rd = normalize(reflect(rd, vec3(0, 1, 0)) + (vec3(rnd(), rnd(), rnd()) - 0.5) * 0.07); rd.y = abs(rd.y); continue; }
        return thr * shadeDiffuse(p, vec3(0, 1, 0), deskAlbedo(p), false, false);
      }
      vec3 n = normalize(p - CEN);
      if (cross_(rd, n, 1.0 / IOR)) { medium = 1; ro = p - n * 1e-4; } else ro = p + n * 1e-4;
    } else if (medium == 1) {
      float a, b; hitSphere(ro, rd, CEN, RAD, a, b);
      float t = b; int id = 0;
      if (rd.y < 0.0) { float tt = -ro.y / rd.y; if (tt < t) { t = tt; id = 1; } }
      for (int i = 0; i < 6; i++) { float c0, c1; if (hitSphere(ro, rd, bubbles[i].xyz, bubbles[i].w, c0, c1) && c0 > 1e-4 && c0 < t) { t = c0; id = 10 + i; } }
      thr *= exp(-SIGMA * t);
      thr *= exp(-CORE_SIGMA * coreDepth(ro, rd, t));
      vec3 p = ro + rd * t;
      if (id == 1) return thr * shadeDiffuse(p, vec3(0, 1, 0), deskAlbedo(p), true, false);
      if (id == 0) {
        vec3 n = -normalize(p - CEN);
        if (cross_(rd, n, IOR)) { medium = 0; ro = p - n * 1e-4; } else ro = p + n * 1e-4;
      } else {
        int i = id - 10; vec3 n = normalize(p - bubbles[i].xyz);
        if (cross_(rd, n, IOR)) { medium = 2 + i; ro = p - n * 1e-4; } else ro = p + n * 1e-4;
      }
    } else {
      int i = medium - 2; float a, b; hitSphere(ro, rd, bubbles[i].xyz, bubbles[i].w, a, b);
      vec3 p = ro + rd * b; vec3 n = -normalize(p - bubbles[i].xyz);
      if (cross_(rd, n, 1.0 / IOR)) { medium = 1; ro = p - n * 1e-4; } else ro = p + n * 1e-4;
    }
  }
  return vec3(0);
}

void main() {
  LSUN = normalize(vec3(-0.80, 0.50, 0.12));
  LU = normalize(cross(LSUN, vec3(0, 1, 0)));
  LV = cross(LU, LSUN);
  bubbles[0] = vec4(CEN + vec3(-0.30, 0.22, 0.38), 0.040);
  bubbles[1] = vec4(CEN + vec3(0.22, -0.08, 0.48), 0.028);
  bubbles[2] = vec4(CEN + vec3(0.06, 0.42, 0.10), 0.055);
  bubbles[3] = vec4(CEN + vec3(-0.46, -0.28, 0.12), 0.022);
  bubbles[4] = vec4(CEN + vec3(0.36, 0.30, 0.22), 0.032);
  bubbles[5] = vec4(CEN + vec3(-0.12, -0.42, 0.40), 0.020);
  seed = (uint(gl_FragCoord.x) * 1973u + uint(gl_FragCoord.y) * 9277u + uint(uFrame) * 26699u) | 1u;

  vec3 cam = vec3(1.1, 1.95, 6.2), target = vec3(0.62, 0.84, 0.0);
  vec3 fw = normalize(target - cam), rt = normalize(cross(fw, vec3(0, 1, 0))), up = cross(rt, fw);
  float focus = length(CEN - cam) - 0.75, aperture = 0.055, zoom = 1.0 / tan(radians(18.0));
  vec3 acc = vec3(0);
  for (int s = 0; s < uSpp; s++) {
    vec2 uv = ((gl_FragCoord.xy + vec2(rnd(), rnd())) - 0.5 * uRes) / (0.5 * uRes.y);
    vec3 dir = normalize(uv.x * rt + uv.y * up + zoom * fw);
    float r = sqrt(rnd()) * aperture, phi = 6.2831853 * rnd();
    vec3 lens = cam + (rt * cos(phi) + up * sin(phi)) * r;
    vec3 fp = cam + dir * (focus / dot(dir, fw));
    acc += radiance(lens, normalize(fp - lens));
  }
  vec3 c = acc / float(uSpp) * 0.82;
  c = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
  outColor = vec4(pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}`;

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const browser = await chromium.launch({ headless: true, executablePath: systemBrowser(), args: ["--use-angle=metal", "--ignore-gpu-blocklist"] });
  try {
    const page = await browser.newPage();
    await page.setContent(`<canvas id="c" width="${SIZE}" height="${SIZE}"></canvas>`);
    const started = Date.now();
    // Every pixel's samples are averaged in linear light inside one pass, and only then tone-mapped, so a bright reflection seen by a few
    // samples keeps its weight. The image is drawn a tile at a time, so no single draw keeps the GPU busy for long.
    const png = await page.evaluate(async ({ shader, size, spp, tile }) => {
      const canvas = document.getElementById("c");
      const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false });
      const compile = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      const program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, "#version 300 es\nin vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }"));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, shader));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(program, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(gl.getUniformLocation(program, "uRes"), size, size);
      gl.uniform1i(gl.getUniformLocation(program, "uSpp"), spp);
      gl.uniform1i(gl.getUniformLocation(program, "uFrame"), 0);
      gl.enable(gl.SCISSOR_TEST);
      for (let y = 0; y < size; y += tile) for (let x = 0; x < size; x += tile) {
        gl.scissor(x, y, tile, tile);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.finish();
      }
      const pixels = new Uint8Array(size * size * 4);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const out = document.createElement("canvas"); out.width = out.height = size;
      const ctx = out.getContext("2d"); const image = ctx.createImageData(size, size);
      for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
        const from = ((size - 1 - y) * size + x) * 4, to = (y * size + x) * 4;
        image.data[to] = pixels[from]; image.data[to + 1] = pixels[from + 1]; image.data[to + 2] = pixels[from + 2]; image.data[to + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
      return out.toDataURL("image/png").split(",")[1];
    }, { shader: SHADER, size: SIZE, spp: SAMPLES, tile: TILE });
    fs.mkdirSync(path.dirname(SAMPLE_IMAGE), { recursive: true });
    await sharp(Buffer.from(png, "base64")).webp({ quality: 92, smartSubsample: true }).toFile(SAMPLE_IMAGE);
    console.log(`${path.relative(process.cwd(), SAMPLE_IMAGE)}: ${SIZE}x${SIZE}, ${SAMPLES} samples a pixel, ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } finally {
    await browser.close();
  }
}
