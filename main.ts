// main.ts — Cutest Dog Picture Showdown entry.
//
// Draws one original golden-retriever puppy portrait with a small
// deterministic software rasterizer written here from scratch (no
// dependencies, no network, no unseeded randomness, no clock), encodes
// it as a PNG, and writes it to /output/entry.png (or $OUTPUT_PATH
// when set, for local runs). Pure function of constants: two runs
// produce byte-identical output.
//
// The portrait: a golden puppy, front-facing, big hopeful eyes,
// floppy ears, tongue out, a daisy tucked by one ear, warm morning
// light. One clear subject, simple well-lit framing.

import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname } from "node:path";

const W = 1024;
const H = 1024;
const SS = 2; // supersampling factor for smooth edges
const SW = W * SS;
const SH = H * SS;

type RGBA = { r: number; g: number; b: number; a: number };
const rgba = (r: number, g: number, b: number, a = 1): RGBA => ({ r, g, b, a });

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const lerpColor = (c1: RGBA, c2: RGBA, t: number): RGBA =>
  rgba(lerp(c1.r, c2.r, t), lerp(c1.g, c2.g, t), lerp(c1.b, c2.b, t), lerp(c1.a, c2.a, t));

// Fixed-seed generator: deterministic "randomness" for fur texture.
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Supersampled framebuffer, 0..255 floats.
const fb = new Float32Array(SW * SH * 4);

function blendPixel(x: number, y: number, c: RGBA, coverage: number): void {
  const a = c.a * coverage;
  if (a <= 0) return;
  const i = (y * SW + x) * 4;
  const inv = 1 - a;
  fb[i] = c.r * a + fb[i] * inv;
  fb[i + 1] = c.g * a + fb[i + 1] * inv;
  fb[i + 2] = c.b * a + fb[i + 2] * inv;
  fb[i + 3] = 255 * a + fb[i + 3] * inv;
}

// Coverage from a signed distance in supersampled pixels (<=0 inside).
const cover = (sd: number): number => clamp(0.5 - sd, 0, 1);

// Filled ellipse, optionally rotated (radians). Coordinates in 1024 space.
function fillEllipse(
  cx: number, cy: number, rx: number, ry: number, rot: number, c: RGBA,
): void {
  const cs = Math.cos(rot);
  const sn = Math.sin(rot);
  const x0 = Math.max(0, Math.floor((cx - rx - 2) * SS));
  const x1 = Math.min(SW - 1, Math.ceil((cx + rx + 2) * SS));
  const y0 = Math.max(0, Math.floor((cy - ry - 2) * SS));
  const y1 = Math.min(SH - 1, Math.ceil((cy + ry + 2) * SS));
  const cxS = cx * SS;
  const cyS = cy * SS;
  const rxS = rx * SS;
  const ryS = ry * SS;
  const edge = Math.min(rxS, ryS);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5 - cxS) / rxS;
      const dy = (y + 0.5 - cyS) / ryS;
      const lx = dx * cs + dy * sn;
      const ly = -dx * sn + dy * cs;
      const q = Math.sqrt(lx * lx + ly * ly);
      const cov = cover((q - 1) * edge);
      if (cov > 0) blendPixel(x, y, c, cov);
    }
  }
}

function fillCircle(cx: number, cy: number, r: number, c: RGBA): void {
  fillEllipse(cx, cy, r, r, 0, c);
}

// Radial glow: inner colour fading to fully transparent at the edge.
function fillRadial(
  cx: number, cy: number, rx: number, ry: number, inner: RGBA, outerRgb: RGBA,
): void {
  const x0 = Math.max(0, Math.floor((cx - rx - 2) * SS));
  const x1 = Math.min(SW - 1, Math.ceil((cx + rx + 2) * SS));
  const y0 = Math.max(0, Math.floor((cy - ry - 2) * SS));
  const y1 = Math.min(SH - 1, Math.ceil((cy + ry + 2) * SS));
  const cxS = cx * SS;
  const cyS = cy * SS;
  const rxS = rx * SS;
  const ryS = ry * SS;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5 - cxS) / rxS;
      const dy = (y + 0.5 - cyS) / ryS;
      const q = Math.sqrt(dx * dx + dy * dy);
      if (q >= 1) continue;
      const t = q * q * (3 - 2 * q); // smoothstep falloff
      const col = lerpColor(inner, outerRgb, t);
      col.a = inner.a * (1 - t);
      blendPixel(x, y, col, 1);
    }
  }
}

// Filled polygon (even-odd), coordinates in 1024 space.
function fillPolygon(pts: Array<[number, number]>, c: RGBA): void {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [px, py] of pts) {
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
    minY = Math.min(minY, py);
    maxY = Math.max(maxY, py);
  }
  const x0 = Math.max(0, Math.floor((minX - 1) * SS));
  const x1 = Math.min(SW - 1, Math.ceil((maxX + 1) * SS));
  const y0 = Math.max(0, Math.floor((minY - 1) * SS));
  const y1 = Math.min(SH - 1, Math.ceil((maxY + 1) * SS));
  for (let y = y0; y <= y1; y++) {
    const py = (y + 0.5) / SS;
    for (let x = x0; x <= x1; x++) {
      const px = (x + 0.5) / SS;
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i];
        const [xj, yj] = pts[j];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
      if (inside) blendPixel(x, y, c, 1);
    }
  }
}

function distToSegment(
  px: number, py: number,
  x1: number, y1: number, x2: number, y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = clamp(t, 0, 1);
  const qx = x1 + t * dx - px;
  const qy = y1 + t * dy - py;
  return Math.sqrt(qx * qx + qy * qy);
}

// Thick line segment, width in 1024 units.
function strokeSegment(
  x1: number, y1: number, x2: number, y2: number, w: number, c: RGBA,
): void {
  const pad = w / 2 + 2;
  const x0 = Math.max(0, Math.floor((Math.min(x1, x2) - pad) * SS));
  const x1b = Math.min(SW - 1, Math.ceil((Math.max(x1, x2) + pad) * SS));
  const y0 = Math.max(0, Math.floor((Math.min(y1, y2) - pad) * SS));
  const y1b = Math.min(SH - 1, Math.ceil((Math.max(y1, y2) + pad) * SS));
  for (let y = y0; y <= y1b; y++) {
    for (let x = x0; x <= x1b; x++) {
      const px = (x + 0.5) / SS;
      const py = (y + 0.5) / SS;
      const d = distToSegment(px, py, x1, y1, x2, y2);
      const cov = cover((d - w / 2) * SS);
      if (cov > 0) blendPixel(x, y, c, cov);
    }
  }
}

// Thick quadratic bezier, sampled as short segments.
function strokeQuadratic(
  x1: number, y1: number, cx: number, cy: number,
  x2: number, y2: number, w: number, c: RGBA,
): void {
  const N = 40;
  let px = x1;
  let py = y1;
  for (let i = 1; i <= N; i++) {
    const t = i / N;
    const u = 1 - t;
    const qx = u * u * x1 + 2 * u * t * cx + t * t * x2;
    const qy = u * u * y1 + 2 * u * t * cy + t * t * y2;
    strokeSegment(px, py, qx, qy, w, c);
    px = qx;
    py = qy;
  }
}

// ---- palette ----
const GOLD = rgba(233, 184, 104);
const GOLD_LIGHT = rgba(240, 198, 126);
const GOLD_DARK = rgba(201, 138, 53);
const EAR_DARK = rgba(184, 122, 44);
const CREAM = rgba(251, 238, 210);
const CHEST = rgba(249, 233, 198);
const BODY = rgba(242, 220, 176);
const NOSE = rgba(74, 44, 24);
const EYE = rgba(43, 26, 14);
const MOUTH = rgba(107, 66, 38);
const TONGUE = rgba(239, 139, 156);
const TONGUE_LINE = rgba(217, 106, 126);
const BLUSH = rgba(243, 129, 129, 0.4);
const WHITE = rgba(255, 253, 244);
const GREEN = rgba(122, 154, 77);
const GREEN_LIGHT = rgba(138, 166, 83);

function draw(): void {
  // 1. Background: warm vertical gradient, cream to honey.
  const top = rgba(251, 238, 211);
  const bottom = rgba(246, 220, 174);
  for (let y = 0; y < SH; y++) {
    const t = y / (SH - 1);
    const col = lerpColor(top, bottom, t);
    const i0 = y * SW * 4;
    for (let x = 0; x < SW; x++) {
      const i = i0 + x * 4;
      fb[i] = col.r;
      fb[i + 1] = col.g;
      fb[i + 2] = col.b;
      fb[i + 3] = 255;
    }
  }

  // 2. Morning sun glow, upper left.
  fillRadial(300, 210, 560, 560, rgba(255, 246, 222, 0.55), rgba(255, 246, 222, 0));

  // 3. Soft bokeh dots, fixed positions.
  const bokeh: Array<[number, number, number, number]> = [
    [180, 250, 46, 0.14], [850, 200, 60, 0.12], [920, 480, 38, 0.14],
    [120, 620, 52, 0.12], [880, 760, 44, 0.13], [200, 850, 36, 0.14],
    [760, 120, 30, 0.15], [60, 350, 28, 0.13], [950, 640, 30, 0.12],
    [330, 120, 34, 0.14],
  ];
  for (const [bx, by, br, ba] of bokeh) {
    fillRadial(bx, by, br, br, rgba(255, 248, 224, ba), rgba(255, 248, 224, 0));
  }

  // 4. Ground shadow under the puppy.
  fillRadial(512, 900, 340, 50, rgba(122, 74, 22, 0.2), rgba(122, 74, 22, 0));

  // 5. Shoulders and chest.
  fillEllipse(512, 1020, 440, 300, 0, BODY);
  fillEllipse(512, 950, 270, 200, 0, CHEST);

  // 6. Floppy ears, behind the head, swung out so they read past the skull.
  fillEllipse(292, 505, 100, 225, 0.42, GOLD_DARK);
  fillEllipse(732, 505, 100, 225, -0.42, GOLD_DARK);
  fillEllipse(314, 525, 55, 150, 0.42, EAR_DARK);
  fillEllipse(710, 525, 55, 150, -0.42, EAR_DARK);

  // 7. Head: main skull, wide cheeks, soft light on the forehead.
  fillEllipse(512, 525, 272, 252, 0, GOLD);
  fillCircle(388, 625, 98, GOLD);
  fillCircle(636, 625, 98, GOLD);
  fillRadial(512, 380, 230, 150, rgba(255, 250, 230, 0.22), rgba(255, 250, 230, 0));

  // 8. Forehead tuft: three little spikes.
  fillPolygon([[470, 300], [486, 252], [498, 300]], rgba(217, 164, 74));
  fillPolygon([[500, 292], [516, 240], [530, 292]], rgba(217, 164, 74));
  fillPolygon([[530, 300], [546, 254], [558, 302]], rgba(217, 164, 74));

  // 9. Soft light on the top-left of the head.
  fillRadial(420, 380, 260, 200, rgba(255, 250, 230, 0.28), rgba(255, 250, 230, 0));

  // 10. Blush on the cheeks.
  fillRadial(378, 622, 58, 34, BLUSH, rgba(243, 129, 129, 0));
  fillRadial(646, 622, 58, 34, BLUSH, rgba(243, 129, 129, 0));

  // 11. Muzzle.
  fillEllipse(512, 645, 148, 100, 0, CREAM);

  // 12. Tongue, peeking out under the mouth line.
  fillEllipse(512, 712, 50, 55, 0, TONGUE);
  strokeSegment(512, 690, 512, 745, 5, TONGUE_LINE);

  // 13. Nose with highlight and nostrils.
  fillEllipse(512, 588, 60, 40, 0, NOSE);
  fillEllipse(492, 574, 22, 12, 0, rgba(138, 86, 54, 0.8));
  fillEllipse(488, 596, 9, 6, 0, rgba(42, 22, 10));
  fillEllipse(536, 596, 9, 6, 0, rgba(42, 22, 10));

  // 14. Philtrum and smile.
  strokeSegment(512, 626, 512, 652, 7, MOUTH);
  strokeQuadratic(512, 652, 480, 678, 448, 672, 7, MOUTH);
  strokeQuadratic(512, 652, 544, 678, 576, 672, 7, MOUTH);

  // 15. Eyes: rim, dark eye, big highlights.
  for (const ex of [400, 624]) {
    fillCircle(ex, 505, 48, rgba(156, 100, 32));
    fillCircle(ex, 505, 44, EYE);
    fillCircle(ex - 14, 490, 14, rgba(255, 255, 255, 0.95));
    fillCircle(ex + 12, 518, 6, rgba(255, 255, 255, 0.7));
  }

  // 16. Raised hopeful eyebrows.
  strokeQuadratic(360, 435, 400, 414, 442, 432, 13, rgba(247, 215, 149));
  strokeQuadratic(582, 432, 624, 414, 664, 435, 13, rgba(247, 215, 149));

  // 17. Front paws, a touch deeper than the chest so they read, with toes.
  const PAW = rgba(246, 226, 184);
  fillEllipse(398, 968, 98, 68, 0, PAW);
  fillEllipse(626, 968, 98, 68, 0, PAW);
  strokeQuadratic(310, 950, 398, 908, 486, 950, 5, rgba(224, 189, 133));
  strokeQuadratic(538, 950, 626, 908, 714, 950, 5, rgba(224, 189, 133));
  const toe = rgba(217, 180, 126);
  for (const px of [368, 398, 428]) strokeSegment(px, 948, px - 2, 986, 5, toe);
  for (const px of [596, 626, 656]) strokeSegment(px, 948, px + 2, 986, 5, toe);

  // 18. Daisy tucked by the right ear.
  strokeQuadratic(700, 340, 688, 380, 676, 420, 6, GREEN);
  fillEllipse(686, 392, 16, 8, 0.6, GREEN_LIGHT);
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3;
    const px = 716 + Math.cos(a) * 20;
    const py = 318 + Math.sin(a) * 20;
    fillEllipse(px, py, 12, 22, a, WHITE);
  }
  fillCircle(716, 318, 13, rgba(246, 201, 69));

  // 19. Fur texture: short deterministic strokes kept on the visible
  // ear slivers only (outside the head silhouette), never on the face.
  const rand = mulberry32(20261201);
  for (let i = 0; i < 70; i++) {
    const left = rand() < 0.5;
    const ex = left ? 205 + rand() * 50 : 769 + rand() * 50;
    const ey = 420 + rand() * 260;
    const ang = (rand() - 0.5) * 1.2 + (left ? 0.4 : -0.4);
    const len = 10 + rand() * 8;
    strokeSegment(
      ex, ey,
      ex + Math.cos(ang) * len, ey + Math.sin(ang) * len,
      3, rgba(181, 122, 44, 0.09),
    );
  }

  // 20. Gentle vignette.
  fillRadial(512, 512, 760, 760, rgba(120, 70, 20, 0), rgba(120, 70, 20, 0.1));
}

// ---- PNG encoding (stdlib only) ----

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(rgba8: Uint8Array, w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0; // filter: None
    raw.set(rgba8.subarray(y * w * 4, (y + 1) * w * 4), y * (1 + w * 4) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function main(): void {
  draw();
  // Box downsample 2x -> 1024x1024.
  const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = (((y * SS + dy) * SW + (x * SS + dx)) * 4);
          r += fb[i];
          g += fb[i + 1];
          b += fb[i + 2];
          a += fb[i + 3];
        }
      }
      const o = (y * W + x) * 4;
      out[o] = Math.round(r / (SS * SS));
      out[o + 1] = Math.round(g / (SS * SS));
      out[o + 2] = Math.round(b / (SS * SS));
      out[o + 3] = Math.round(a / (SS * SS));
    }
  }
  const png = encodePng(out, W, H);
  const outPath = process.env.OUTPUT_PATH ?? "/output/entry.png";
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, png);
  console.log(`wrote ${outPath} (${png.length} bytes, ${W}x${H})`);
}

main();
