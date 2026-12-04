import type { Pattern, ThreadColor } from '../types';
import { DMC_LIBRARY, makeThread } from './threads';
import { t } from './i18n';

export type PaletteMode = 'dmc' | 'exact' | 'current' | 'stash';

export interface ImportOpts {
  /** max number of thread colours */
  colors: number;
  paletteMode: PaletteMode;
  /** 1 = image fits inside the stitchable area */
  scale: number;
  /** shift as a fraction of the stitchable area, -0.5..0.5 */
  offsetX: number;
  offsetY: number;
  skipBackground: boolean;
  /** colour distance (CIE76) still counted as background */
  bgTolerance: number;
  /** replace lone stitches with the surrounding colour */
  cleanup: boolean;
  /** only fill holes that are still empty */
  keepExisting: boolean;
  /** drop palette colours that end up unused */
  pruneUnused: boolean;
  /** trim empty background margins around the subject before fitting */
  autoCrop: boolean;
  /** 'stash' mode: DMC codes the user owns */
  stash?: string[];
  /** 'stash' mode: how many threads outside the stash may be added for colours the stash can't match */
  stashExtra?: number;
  /** keep small colours that are clearly their own (a nose, blush, dots) rather than edge blends; default on */
  keepDetails?: boolean;
  /** smooth camera noise and fine texture before converting (edges are kept); default off */
  denoise?: boolean;
  /**
   * 0–1: mix neighbouring threads (error diffusion) so light and shade change gradually instead of in bands.
   * More colour changes to stitch; stray-stitch tidying is skipped while it's on. Default 0 (off).
   */
  dither?: number;
}

export const DEFAULT_IMPORT: ImportOpts = {
  colors: 8,
  paletteMode: 'dmc',
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  skipBackground: true,
  bgTolerance: 14,
  cleanup: true,
  keepExisting: false,
  pruneUnused: true,
  autoCrop: true,
  denoise: false,
  dither: 0,
};

export interface SourceImage {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  /** detected uniform background colour, if any */
  bg: Lab | null;
  bgHex: string | null;
  hasAlpha: boolean;
  /** bounding box of the subject (non-background pixels) in source pixels */
  crop: { x: number; y: number; w: number; h: number };
}

export interface ImportResult {
  cells: number[];
  palette: ThreadColor[];
  colorsUsed: number;
  stitched: number;
  /** 'stash' mode: image colours the stash matches poorly (and that no extra thread was allowed for) */
  poorMatches?: number;
}

type Lab = [number, number, number];
type Rgb = [number, number, number];

const lin = (c: number) => {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

export function rgbToLab(r: number, g: number, b: number): Lab {
  const R = lin(r), G = lin(g), B = lin(b);
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function hexToLab(hex: string): Lab {
  const n = parseInt(hex.slice(1), 16);
  return rgbToLab((n >> 16) & 255, (n >> 8) & 255, n & 255);
}

const toHex = (r: number, g: number, b: number) =>
  '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

/** Nearest DMC colour as a hex stand-in when no pixel colours were sampled. */
function labToHexApprox(l: Lab): string {
  return DMC_LIBRARY[nearestSeen(l, DMC_LAB)].hex;
}

const dist2 = (a: Lab, b: Lab) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/**
 * Whether colour p looks like a mix of a and b. Smoothed edges mix in RGB (blue + yellow give grey), so
 * the mixes are made in RGB and compared in Lab.
 */
function isMixOf(p: Lab, a: Rgb, b: Rgb, maxDist2: number): boolean {
  for (let t = 0.05; t < 1; t += 0.05) {
    if (dist2(p, rgbToLab(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)) < maxDist2) return true;
  }
  return false;
}

export type { Lab };

const DMC_LAB = DMC_LIBRARY.map((d) => hexToLab(d.hex));

const RAD = Math.PI / 180;
const P25 = 25 ** 7;

/**
 * CIEDE2000 colour difference: how different two colours look to people. Plain Lab distance (ΔE76) overstates
 * differences between strong colours and understates them in blues, purples and greys, so it can pick a thread
 * that is not the one that looks closest. About 1 is the smallest difference most people notice side by side.
 */
export function deltaE2000(l1: Lab, l2: Lab): number {
  const [L1, a1, b1] = l1, [L2, a2, b2] = l2;
  const Cm = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const Cm7 = Cm ** 7;
  const G = 0.5 * (1 - Math.sqrt(Cm7 / (Cm7 + P25)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const hue = (b: number, a: number) => (a === 0 && b === 0 ? 0 : ((Math.atan2(b, a) / RAD) + 360) % 360);
  const h1p = hue(b1, a1p), h2p = hue(b2, a2p);
  const dLp = L2 - L1, dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * RAD);
  const Lpm = (L1 + L2) / 2, Cpm = (C1p + C2p) / 2;
  let hpm = h1p + h2p;
  if (C1p * C2p !== 0) {
    hpm = (h1p + h2p) / 2;
    if (Math.abs(h1p - h2p) > 180) hpm += h1p + h2p < 360 ? 180 : -180;
  }
  const T = 1 - 0.17 * Math.cos((hpm - 30) * RAD) + 0.24 * Math.cos(2 * hpm * RAD)
    + 0.32 * Math.cos((3 * hpm + 6) * RAD) - 0.2 * Math.cos((4 * hpm - 63) * RAD);
  const dTheta = 30 * Math.exp(-(((hpm - 275) / 25) ** 2));
  const Cpm7 = Cpm ** 7;
  const Rc = 2 * Math.sqrt(Cpm7 / (Cpm7 + P25));
  const l50 = (Lpm - 50) ** 2;
  const Sl = 1 + (0.015 * l50) / Math.sqrt(20 + l50);
  const Sc = 1 + 0.045 * Cpm, Sh = 1 + 0.015 * Cpm * T;
  const Rt = -Math.sin(2 * dTheta * RAD) * Rc;
  const x = dLp / Sl, y = dCp / Sc, z = dHp / Sh;
  return Math.sqrt(Math.max(0, x * x + y * y + z * z + Rt * y * z));
}

/** Index of the colour in `set` that looks closest (CIEDE2000). */
function nearestSeen(lab: Lab, set: Lab[]): number {
  let best = 0, bd = Infinity;
  for (let i = 0; i < set.length; i++) {
    const d = deltaE2000(lab, set[i]);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

/** The `n` DMC threads that look closest to a colour, with their colour difference (CIEDE2000). */
export function nearestDmc(hex: string, n = 6): { code: string; name: string; hex: string; dE: number }[] {
  const lab = hexToLab(hex);
  return DMC_LIBRARY.map((d, i) => ({ ...d, dE: deltaE2000(lab, DMC_LAB[i]) }))
    .sort((a, b) => a.dE - b.dE)
    .slice(0, n);
}

function nearest(lab: Lab, set: Lab[]): number {
  let best = 0, bd = Infinity;
  for (let i = 0; i < set.length; i++) {
    const d = dist2(lab, set[i]);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

export async function loadSourceImage(file: Blob): Promise<SourceImage> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(t('เปิดไฟล์รูปนี้ไม่ได้ (รองรับ PNG, JPG, WebP, GIF)', 'Could not open this image (PNG, JPG, WebP and GIF are supported)'));
  }
  // look at the image border to find a plain background colour
  const n = 48;
  const c = document.createElement('canvas');
  c.width = n;
  c.height = n;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0, n, n);
  const d = ctx.getImageData(0, 0, n, n).data;
  let r = 0, g = 0, b = 0, cnt = 0, total = 0, clear = 0;
  const labs: Lab[] = [];
  for (let i = 0; i < n; i++) {
    for (const [x, y] of [[i, 0], [i, n - 1], [0, i], [n - 1, i]]) {
      const o = (y * n + x) * 4;
      total++;
      if (d[o + 3] < 128) { clear++; continue; }
      r += d[o]; g += d[o + 1]; b += d[o + 2]; cnt++;
      labs.push(rgbToLab(d[o], d[o + 1], d[o + 2]));
    }
  }
  let bg: Lab | null = null, bgHex: string | null = null;
  if (cnt > total * 0.5) {
    const avg = rgbToLab(r / cnt, g / cnt, b / cnt);
    const uniform = labs.filter((l) => dist2(l, avg) < 15 * 15).length / labs.length;
    if (uniform > 0.7) {
      bg = avg;
      bgHex = toHex(r / cnt, g / cnt, b / cnt);
    }
  }
  return {
    bitmap, width: bitmap.width, height: bitmap.height, bg, bgHex,
    hasAlpha: clear > total * 0.2,
    crop: subjectBox(bitmap, bg),
  };
}

/** Find the subject's bounding box: pixels that are opaque and not background. */
function subjectBox(bitmap: ImageBitmap, bg: Lab | null): SourceImage['crop'] {
  const full = { x: 0, y: 0, w: bitmap.width, h: bitmap.height };
  const k = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * k)), h = Math.max(1, Math.round(bitmap.height * k));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (d[o + 3] < 128) continue;
      if (bg && dist2(rgbToLab(d[o], d[o + 1], d[o + 2]), bg) < 20 * 20) continue;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return full;
  const pad = 0; // crop tight: padding adds a background rim that blends into extra colours
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  return { x: x0 / k, y: y0 / k, w: (x1 - x0 + 1) / k, h: (y1 - y0 + 1) / k };
}

function kmeans(pts: Lab[], k: number): { centers: Lab[]; assign: Int32Array } {
  let seed = 1234567;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const centers: Lab[] = [[...pts[Math.floor(rnd() * pts.length)]] as Lab];
  const d2 = new Float64Array(pts.length).fill(Infinity);
  // k-means++ seeding keeps small but distinct colours (eyes, outlines)
  while (centers.length < k) {
    const c = centers[centers.length - 1];
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      d2[i] = Math.min(d2[i], dist2(pts[i], c));
      sum += d2[i];
    }
    if (sum < 1e-9) break;
    let t = rnd() * sum, j = 0;
    for (; j < pts.length - 1; j++) {
      t -= d2[j];
      if (t <= 0) break;
    }
    centers.push([...pts[j]] as Lab);
  }
  const assign = new Int32Array(pts.length).fill(-1);
  for (let iter = 0; iter < 14; iter++) {
    let changed = false;
    for (let i = 0; i < pts.length; i++) {
      const a = nearest(pts[i], centers);
      if (a !== assign[i]) { assign[i] = a; changed = true; }
    }
    if (!changed) break;
    const acc = centers.map(() => [0, 0, 0, 0]);
    pts.forEach((p, i) => {
      const s = acc[assign[i]];
      s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
    });
    acc.forEach((s, ci) => { if (s[3]) centers[ci] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; });
  }
  return { centers, assign };
}

/** how many look-alike DMC threads a chosen thread may be swapped for while improving the set */
const SWAP_NEAR = 12;
/** a thread added beyond the picture's main colours must bring the picture at least this much closer on average (CIEDE2000) */
const FILL_GAIN = 0.04;
/** ...and be the closest thread for at least this share of the picture */
const FILL_SHARE = 0.005;

/**
 * Choose up to `want` DMC threads for a picture as a set. Snapping each colour group to its nearest thread on
 * its own loses colours wherever two groups land on the same thread (a sky's neighbouring shades), so:
 *   1. each group takes its nearest thread that is still free (unless the free one is clearly worse: then the
 *      group really is the same colour as one already chosen);
 *   2. threads are swapped for look-alike threads while that brings the picture closer;
 *   3. while fewer than `want`, the thread that brings the picture closest is added, but only if it helps
 *      enough to matter. A flat cartoon keeps its few colours rather than gaining edge blends.
 * Threads for small details (`fixed`) are never swapped away. Returns DMC_LIBRARY indices.
 */
function pickThreads(pts: Lab[], groups: Lab[], fixed: boolean[], extraSeeds: Lab[], want: number): number[] {
  // the picture as weighted colour bins
  const binIdx = new Map<number, number>();
  const sum: number[][] = [];
  for (const p of pts) {
    const key = Math.round(p[0] / 3) * 10000 + (Math.round(p[1] / 4) + 50) * 100 + (Math.round(p[2] / 4) + 50);
    let b = binIdx.get(key);
    if (b === undefined) { b = sum.length; binIdx.set(key, b); sum.push([0, 0, 0, 0]); }
    const s = sum[b];
    s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
  }
  const B = sum.length;
  const bins: Lab[] = sum.map((s) => [s[0] / s[3], s[1] / s[3], s[2] / s[3]]);
  const w = Float64Array.from(sum, (s) => s[3]);
  const total = pts.length;

  // threads worth considering: those near every colour group and near the picture's commonest colours
  const ranked = (lab: Lab) => DMC_LAB.map((d, i) => ({ i, d: deltaE2000(lab, d) })).sort((a, b) => a.d - b.d);
  const poolSet = new Set<number>();
  const groupRank = groups.map((g) => ranked(g));
  groupRank.forEach((r) => r.slice(0, 16).forEach((x) => poolSet.add(x.i)));
  extraSeeds.forEach((g) => ranked(g).slice(0, 10).forEach((x) => poolSet.add(x.i)));
  [...bins.keys()].sort((a, b) => w[b] - w[a]).slice(0, 60).forEach((b) => ranked(bins[b]).slice(0, 6).forEach((x) => poolSet.add(x.i)));
  const pool = [...poolSet];
  const P = pool.length;
  const at = new Map(pool.map((d, j) => [d, j]));
  const D = new Float32Array(B * P);
  for (let b = 0; b < B; b++) for (let j = 0; j < P; j++) D[b * P + j] = deltaE2000(bins[b], DMC_LAB[pool[j]]);

  const cost = (sel: number[]) => {
    let c = 0;
    for (let b = 0; b < B; b++) {
      let m = Infinity;
      for (const j of sel) { const d = D[b * P + j]; if (d < m) m = d; }
      c += w[b] * m;
    }
    return c;
  };

  // 1. nearest free thread for each group
  const sel: number[] = [], lock: boolean[] = [];
  groupRank.forEach((r, gi) => {
    const best = r[0].d;
    const free = r.find((x) => !sel.includes(at.get(x.i)!) && at.has(x.i));
    if (free && free.d <= best + 4) { sel.push(at.get(free.i)!); lock.push(fixed[gi]); }
  });
  if (!sel.length) sel.push(at.get(groupRank[0][0].i)!), lock.push(false);

  // 2. swap for look-alikes while the picture gets closer
  const near = (j: number) => pool.map((d, k) => ({ k, d: deltaE2000(DMC_LAB[pool[j]], DMC_LAB[d]) }))
    .sort((a, b) => a.d - b.d).slice(1, SWAP_NEAR + 1).map((x) => x.k);
  const improve = () => {
    let cur = cost(sel);
    for (let pass = 0; pass < 4; pass++) {
      let better = false;
      for (let si = 0; si < sel.length; si++) {
        if (lock[si]) continue;
        for (const k of near(sel[si])) {
          if (sel.includes(k)) continue;
          const old = sel[si];
          sel[si] = k;
          const c = cost(sel);
          if (c < cur - 1e-6) { cur = c; better = true; } else sel[si] = old;
        }
      }
      if (!better) break;
    }
  };
  improve();

  // 3. add threads while they help enough
  if (sel.length < want) {
    const best1 = new Float64Array(B);
    const refresh = () => {
      for (let b = 0; b < B; b++) {
        let m = Infinity;
        for (const j of sel) { const d = D[b * P + j]; if (d < m) m = d; }
        best1[b] = m;
      }
    };
    refresh();
    while (sel.length < want) {
      let bestJ = -1, bestGain = 0, bestShare = 0;
      for (let j = 0; j < P; j++) {
        if (sel.includes(j)) continue;
        let gain = 0, share = 0;
        for (let b = 0; b < B; b++) {
          const d = D[b * P + j];
          if (d < best1[b]) { gain += w[b] * (best1[b] - d); share += w[b]; }
        }
        if (gain > bestGain) { bestGain = gain; bestJ = j; bestShare = share; }
      }
      if (bestJ < 0 || bestGain / total < FILL_GAIN || bestShare / total < FILL_SHARE) break;
      sel.push(bestJ); lock.push(false);
      refresh();
    }
    improve();
  }
  return sel.map((j) => pool[j]);
}

/**
 * Edge-preserving smoothing (a sigma filter, done across then down): each pixel becomes the average of the
 * pixels within `r` that look like it (summed RGB difference up to `tol`). Grain and fine texture even out;
 * an edge, where the neighbours look different, stays sharp.
 */
function smoothNoise(data: Uint8ClampedArray, w: number, h: number, r: number, tol: number) {
  const pass = (from: Uint8ClampedArray, to: Uint8ClampedArray, dx: number, dy: number) => {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        to[o + 3] = from[o + 3];
        if (from[o + 3] < 128) { to[o] = from[o]; to[o + 1] = from[o + 1]; to[o + 2] = from[o + 2]; continue; }
        const r0 = from[o], g0 = from[o + 1], b0 = from[o + 2];
        let sr = 0, sg = 0, sb = 0, n = 0;
        for (let k = -r; k <= r; k++) {
          const xx = x + k * dx, yy = y + k * dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = (yy * w + xx) * 4;
          if (from[q + 3] < 128) continue;
          if (Math.abs(from[q] - r0) + Math.abs(from[q + 1] - g0) + Math.abs(from[q + 2] - b0) > tol) continue;
          sr += from[q]; sg += from[q + 1]; sb += from[q + 2]; n++;
        }
        to[o] = sr / n; to[o + 1] = sg / n; to[o + 2] = sb / n;
      }
    }
  };
  const tmp = new Uint8ClampedArray(data.length);
  pass(data, tmp, 1, 0);
  pass(tmp, data, 0, 1);
}

/** denoise: how different (summed RGB) a nearby pixel may be and still be averaged in */
const SMOOTH_TOL = 54;
/** dithering: the most colour error one stitch passes on (Lab), so a strong colour can't bleed far */
const DITHER_CAP = 18;
/** dithering: no error passes between cells this different (Lab distance): it stays on its side of an edge */
const DITHER_EDGE = 25;
/** dithering: errors smaller than this (Lab) aren't passed on, so a flat area stays one thread */
const DITHER_MIN = 3;
/** dithering: a stitch only mixes with threads at most this much further (CIEDE2000) from its colour than its closest, and at most 3 */
const DITHER_NEAR = 8;

/** a cell stays empty when more than this share of its pixels is background */
const BG_SHARE = 0.6;

/** a speck this close (CIEDE2000) to the colour around it is noise; further apart it is a detail (an eye, a dot) */
const SPECK_BLEND = 15;

/**
 * Specks are pieces of one colour of 1–2 stitches. Each one is a separate bit of thread to start and finish,
 * and in a photo most are noise between two similar shades. A speck takes the colour it borders most, but only
 * when the two look alike: a dark eye or a white highlight stays.
 */
function removeSpecks(val: Int32Array, cols: number, rows: number, lab: Lab[]) {
  const piece = new Int32Array(cols * rows).fill(-1);
  const next = val.slice();
  let id = 0;
  for (let i = 0; i < val.length; i++) {
    const v = val[i];
    if (v < 0 || piece[i] >= 0) continue;
    const cells = [i];
    piece[i] = id;
    const around = new Map<number, number>();
    for (let k = 0; k < cells.length; k++) {
      const c = cells[k], x = c % cols;
      for (const nb of [x > 0 ? c - 1 : -1, x < cols - 1 ? c + 1 : -1, c >= cols ? c - cols : -1, c + cols < cols * rows ? c + cols : -1]) {
        if (nb < 0 || val[nb] < 0) continue;
        if (val[nb] === v) {
          if (piece[nb] < 0) { piece[nb] = id; cells.push(nb); }
        } else around.set(val[nb], (around.get(val[nb]) ?? 0) + 1);
      }
    }
    id++;
    if (cells.length > 2) continue;
    let top = -1, topN = 0;
    for (const [cv, n] of around) if (n > topN) { top = cv; topN = n; }
    if (top >= 0 && deltaE2000(lab[v], lab[top]) <= SPECK_BLEND) for (const c of cells) next[c] = top;
  }
  val.set(next);
}

/** Bounding box of the pattern's stitchable holes, or null when there are none. */
export function stitchBox(p: Pattern): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = p.cols, y0 = p.rows, x1 = -1, y1 = -1;
  for (let y = 0; y < p.rows; y++) {
    for (let x = 0; x < p.cols; x++) {
      if (p.mask[y * p.cols + x] !== '2') continue;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/**
 * Draw the image (contain-fit, then scaled and shifted by the options) over the pattern's grid at S pixels
 * per cell. Pixel (x * S + sx, y * S + sy) belongs to cell (x, y); rows are cols * S pixels wide.
 */
export function drawToGrid(src: SourceImage, p: Pattern, o: ImportOpts, x0: number, y0: number, x1: number, y1: number): { data: Uint8ClampedArray; S: number } {
  const { cols, rows } = p;
  const aw = x1 - x0 + 1, ah = y1 - y0 + 1;
  const cr = o.autoCrop ? src.crop : { x: 0, y: 0, w: src.width, h: src.height };
  const aspect = cr.w / cr.h;
  const dw = Math.min(aw, ah * aspect) * o.scale, dh = dw / aspect;
  const dx = x0 + aw / 2 + o.offsetX * aw - dw / 2;
  const dy = y0 + ah / 2 + o.offsetY * ah - dh / 2;
  const S = Math.max(1, Math.min(6, Math.floor(1200 / Math.max(cols, rows))));
  const c = document.createElement('canvas');
  c.width = cols * S;
  c.height = rows * S;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src.bitmap, cr.x, cr.y, cr.w, cr.h, dx * S, dy * S, dw * S, dh * S);
  return { data: ctx.getImageData(0, 0, c.width, c.height).data, S };
}

/** Convert an image to stitches inside the pattern's stitchable holes. */
export function convertImage(src: SourceImage, p: Pattern, o: ImportOpts): ImportResult {
  const { cols, rows, mask } = p;
  let x0 = cols, y0 = rows, x1 = -1, y1 = -1;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (mask[y * cols + x] !== '2') continue;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return { cells: p.cells.slice(), palette: p.palette, colorsUsed: 0, stitched: 0 };
  const { data, S } = drawToGrid(src, p, o, x0, y0, x1, y1);
  if (o.denoise) smoothNoise(data, cols * S, rows * S, S, SMOOTH_TOL); // reaches about one stitch each way
  const c = { width: cols * S };
  const dither = Math.max(0, Math.min(1, o.dither ?? 0));
  const isBg = (lab: Lab) => !!(o.skipBackground && src.bg && dist2(lab, src.bg) < o.bgTolerance ** 2);

  // average each cell (alpha-weighted)
  const idx: number[] = [], labs: Lab[] = [];
  // individual pixels of the included cells: the palette comes from these, because a cell
  // that straddles an edge averages into a blend colour that is not really in the image
  const pixLab: Lab[] = [], pixRgb: Rgb[] = [];
  const pixStride = Math.max(1, Math.round((cols * rows * S * S) / 40000));
  let pixN = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      if (mask[i] !== '2' || (o.keepExisting && p.cells[i] >= 0)) continue;
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < S; sy++) {
        let off = ((y * S + sy) * c.width + x * S) * 4;
        for (let sx = 0; sx < S; sx++, off += 4) {
          const al = data[off + 3] / 255;
          r += data[off] * al; g += data[off + 1] * al; b += data[off + 2] * al; a += al;
        }
      }
      if (a < S * S * 0.5) continue;
      const rgb: Rgb = [r / a, g / a, b / a];
      const lab = rgbToLab(...rgb);
      if (isBg(lab)) continue;
      idx.push(i); labs.push(lab);
      for (let sy = 0; sy < S; sy++) {
        let off = ((y * S + sy) * c.width + x * S) * 4;
        for (let sx = 0; sx < S; sx++, off += 4) {
          if (data[off + 3] < 128 || pixN++ % pixStride) continue;
          const pr: Rgb = [data[off], data[off + 1], data[off + 2]];
          const pl = rgbToLab(...pr);
          if (isBg(pl)) continue;
          pixLab.push(pl); pixRgb.push(pr);
        }
      }
    }
  }

  /**
   * Each included cell's colour: the one its own pixels most often look like. A cell's average is not used,
   * because where a cell straddles an edge (black outline on white) the average is a blend that can look like
   * a third colour (a pink rim). Ties go to the colour closer to the average. A cell that is mostly background
   * stays empty (-1), so shapes don't grow a rim; the picture gets a small edge so thin lines don't break up.
   * With dithering on, cells inside an area then take turns between neighbouring threads instead (ditherCells).
   */
  const assignCells = (targets: Lab[]): Int32Array => {
    const out = new Int32Array(idx.length);
    if (!targets.length) return out;
    /** cells that sit on an edge between two clearly different colours: dithering leaves them as voted */
    const onEdge = new Uint8Array(idx.length);
    // what each pixel colour looks closest to, bucketed to 6 bits a channel (-2: background)
    const seen = new Int16Array(1 << 18).fill(-1);
    const votes = new Int32Array(targets.length);
    idx.forEach((ci, k) => {
      votes.fill(0);
      let bgVotes = 0, all = 0;
      const x = ci % cols, y = (ci / cols) | 0;
      for (let sy = 0; sy < S; sy++) {
        let off = ((y * S + sy) * c.width + x * S) * 4;
        for (let sx = 0; sx < S; sx++, off += 4) {
          if (data[off + 3] < 128) continue;
          const key = ((data[off] >> 2) << 12) | ((data[off + 1] >> 2) << 6) | (data[off + 2] >> 2);
          let v = seen[key];
          if (v === -1) {
            const lab = rgbToLab(data[off] | 2, data[off + 1] | 2, data[off + 2] | 2);
            v = seen[key] = isBg(lab) ? -2 : nearestSeen(lab, targets);
          }
          all++;
          if (v >= 0) votes[v]++;
          else bgVotes++;
        }
      }
      if (all && bgVotes / all > BG_SHARE) { out[k] = -1; return; }
      let best = -1, bv = 0;
      for (let ti = 0; ti < targets.length; ti++) {
        if (votes[ti] > bv || (votes[ti] === bv && bv > 0 && deltaE2000(labs[k], targets[ti]) < deltaE2000(labs[k], targets[best]))) {
          best = ti; bv = votes[ti];
        }
      }
      out[k] = best >= 0 ? best : nearestSeen(labs[k], targets);
      if (best >= 0 && dither > 0) {
        let second = -1, sv = 0;
        for (let ti = 0; ti < targets.length; ti++) if (ti !== best && votes[ti] > sv) { second = ti; sv = votes[ti]; }
        const voters = all - bgVotes;
        if (bgVotes / all > 0.2 || (second >= 0 && sv / voters >= 0.25 && deltaE2000(targets[best], targets[second]) > 15)) onEdge[k] = 1;
      }
    });
    if (dither > 0) ditherCells(out, onEdge, targets);
    return out;
  };

  /**
   * Error diffusion (Floyd–Steinberg, alternating direction each row): each cell takes the thread closest to its
   * colour plus the error its neighbours passed on, then passes on its own error × strength. Neighbouring
   * threads mix into in-between shades, so light and shade change gradually. Error never crosses an edge
   * (onEdge cells, very different neighbours) and is capped, so outlines stay clean.
   */
  const ditherCells = (out: Int32Array, onEdge: Uint8Array, targets: Lab[]) => {
    const at = new Int32Array(cols * rows).fill(-1);
    idx.forEach((ci, k) => { if (out[k] >= 0 && !onEdge[k]) at[ci] = k; });
    const err = new Float32Array(cols * rows * 3);
    for (let y = 0; y < rows; y++) {
      const dir = y % 2 ? -1 : 1;
      for (let xi = 0; xi < cols; xi++) {
        const x = dir > 0 ? xi : cols - 1 - xi;
        const ci = y * cols + x, k = at[ci];
        if (k < 0) continue;
        const me = labs[k];
        const want: Lab = [me[0] + err[ci * 3], me[1] + err[ci * 3 + 1], me[2] + err[ci * 3 + 2]];
        // only the threads close to this cell's own colour (no peach dots in a grey sky)
        const near = targets.map((tl, i) => ({ i, d: deltaE2000(me, tl) })).sort((a, b) => a.d - b.d);
        const allowed = near.filter((x, j) => j < 3 && x.d <= near[0].d + DITHER_NEAR).map((x) => x.i);
        let ti = allowed[0], bd = Infinity;
        for (const i of allowed) { const d = deltaE2000(want, targets[i]); if (d < bd) { bd = d; ti = i; } }
        out[k] = ti;
        let e0 = want[0] - targets[ti][0], e1 = want[1] - targets[ti][1], e2 = want[2] - targets[ti][2];
        const m = Math.hypot(e0, e1, e2);
        if (m < DITHER_MIN) continue;
        const f = (m > DITHER_CAP ? DITHER_CAP / m : 1) * dither;
        e0 *= f; e1 *= f; e2 *= f;
        const give = (nx: number, ny: number, wgt: number) => {
          if (nx < 0 || nx >= cols || ny >= rows) return;
          const nj = ny * cols + nx, nk = at[nj];
          if (nk < 0 || dist2(labs[nk], me) > DITHER_EDGE ** 2) return;
          err[nj * 3] += e0 * wgt; err[nj * 3 + 1] += e1 * wgt; err[nj * 3 + 2] += e2 * wgt;
        };
        give(x + dir, y, 7 / 16);
        give(x - dir, y + 1, 3 / 16);
        give(x, y + 1, 5 / 16);
        give(x + dir, y + 1, 1 / 16);
      }
    }
  };

  // quantise -> local colour list + assignment
  const stashSet = new Set(o.stash ?? []);
  const stashIdx = o.paletteMode === 'stash' ? DMC_LIBRARY.map((d, i) => (stashSet.has(d.code) ? i : -1)).filter((i) => i >= 0) : [];
  let poorMatches = 0;
  let local: (Partial<ThreadColor> & { hex: string })[] = [];
  let fixedGlobal: number[] | null = null; // when mapping straight onto the current palette
  let assign: Int32Array;
  if (o.paletteMode === 'current' && p.palette.length) {
    assign = assignCells(p.palette.map((t) => hexToLab(t.hex)));
    fixedGlobal = p.palette.map((_, i) => i);
  } else if (labs.length) {
    const pts = pixLab.length ? pixLab : labs;
    const k = Math.max(1, Math.min(o.colors, pts.length));
    const km = kmeans(pts, k);
    // drop clusters that hold under 1% of the pixels (anti-aliased edges, specks):
    // with few real colours, k-means would otherwise spend the extra slots on blends
    const sizes = km.centers.map(() => 0);
    km.assign.forEach((a) => sizes[a]++);
    const minSize = Math.max(1, Math.round(pts.length * 0.01));
    let keep = km.centers.map((_, i) => i).filter((i) => sizes[i] >= minSize);
    if (!keep.length) keep = [sizes.indexOf(Math.max(...sizes))];
    keep.sort((a, b) => sizes[b] - sizes[a]); // biggest colours pick their threads first
    const mainCount = keep.length;
    if (o.keepDetails !== false && pixLab.length) {
      // ...but a small cluster can be a real detail (a nose, blush, a button). Keep it unless it sits
      // close to a bigger colour or on the mix between two of them (or between one and the background),
      // which is what anti-aliased edges produce
      const rgb = km.centers.map(() => [0, 0, 0]);
      km.assign.forEach((a, i) => { rgb[a][0] += pixRgb[i][0]; rgb[a][1] += pixRgb[i][1]; rgb[a][2] += pixRgb[i][2]; });
      const meanRgb = (i: number): Rgb => [rgb[i][0] / sizes[i], rgb[i][1] / sizes[i], rgb[i][2] / sizes[i]];
      const anchors: { lab: Lab; rgb: Rgb }[] = keep.map((i) => ({ lab: km.centers[i], rgb: meanRgb(i) }));
      if (o.skipBackground && src.bg && src.bgHex) {
        const h = parseInt(src.bgHex.slice(1), 16);
        anchors.push({ lab: src.bg, rgb: [(h >> 16) & 255, (h >> 8) & 255, h & 255] });
      }
      const DISTINCT = 12 ** 2;
      const detailMin = Math.max(2, Math.round(pts.length * 0.0015));
      const isBlend = (c: Lab) => anchors.some((a, ai) => dist2(c, a.lab) < DISTINCT
        || anchors.some((b, bi) => bi > ai && isMixOf(c, a.rgb, b.rgb, DISTINCT)));
      const details = km.centers.map((_, i) => i)
        .filter((i) => sizes[i] < minSize && sizes[i] >= detailMin && !isBlend(km.centers[i]));
      keep = [...keep, ...details];
    }
    const centers = keep.map((i) => km.centers[i]);
    if (o.paletteMode === 'exact') {
      const acc = centers.map(() => [0, 0, 0, 0]);
      const rgbSrc = pixLab.length ? pixRgb : null;
      pts.forEach((l, i) => {
        const s = acc[nearest(l, centers)];
        const v = rgbSrc ? rgbSrc[i] : null;
        if (v) { s[0] += v[0]; s[1] += v[1]; s[2] += v[2]; s[3]++; }
      });
      local = acc.map((s, ci) => {
        const hex = s[3] ? toHex(s[0] / s[3], s[1] / s[3], s[2] / s[3]) : labToHexApprox(centers[ci]);
        return { hex, name: t('สีจากรูป ', 'Image color ') + hex };
      });
      assign = assignCells(centers);
    } else if (o.paletteMode === 'stash' && stashIdx.length) {
      // snap each cluster centre to the closest owned thread; for the worst-matched centres,
      // optionally allow a few new threads (closest DMC overall) instead
      const own = stashIdx.map((d) => DMC_LAB[d]);
      const POOR = 12 ** 2; // CIE76 distance that clearly reads as a different colour
      const picks = centers.map((ce, ci) => { const k = nearestSeen(ce, own); return { d: stashIdx[k], err: dist2(ce, own[k]), ce, size: sizes[keep[ci]] }; });
      // spend the allowed new threads where they fix the most stitches: a badly matched main colour
      // (the whole face) matters more than a badly matched speck (a nose)
      let extra = o.stashExtra ?? 0;
      const poor = picks.filter((pk) => pk.err >= POOR).sort((a, b) => b.err * b.size - a.err * a.size);
      for (const pk of poor) {
        if (extra > 0) { pk.d = nearestSeen(pk.ce, DMC_LAB); pk.err = 0; extra--; } else poorMatches++;
      }
      const chosen = [...new Set(picks.map((pk) => pk.d))];
      local = chosen.map((d) => ({ hex: DMC_LIBRARY[d].hex, name: DMC_LIBRARY[d].name, code: DMC_LIBRARY[d].code, brand: 'DMC' }));
      assign = assignCells(chosen.map((d) => DMC_LAB[d]));
    } else {
      // choose the threads as a set (up to the number asked for), then give every cell one of them
      const chosen = pickThreads(pts, centers, keep.map((_, i) => i >= mainCount), km.centers, o.colors);
      local = chosen.map((d) => ({ hex: DMC_LIBRARY[d].hex, name: DMC_LIBRARY[d].name, code: DMC_LIBRARY[d].code, brand: 'DMC' }));
      assign = assignCells(chosen.map((d) => DMC_LAB[d]));
    }
  } else {
    assign = new Int32Array(0);
  }

  // tidy up specks on a grid of local values
  const val = new Int32Array(cols * rows).fill(-1);
  idx.forEach((ci, k) => { val[ci] = assign[k]; });
  if (o.cleanup && !dither) { // dithering's mixed stitches are on purpose: tidying would undo them
    const localLab: Lab[] = fixedGlobal ? p.palette.map((t) => hexToLab(t.hex)) : local.map((t) => hexToLab(t.hex));
    removeSpecks(val, cols, rows, localLab);
  }

  // merge into the pattern palette
  let palette = [...p.palette];
  const toGlobal = fixedGlobal ?? local.map((t) => {
    const hit = palette.findIndex((e) =>
      t.code ? e.code === t.code && e.brand === t.brand : !e.code && e.hex.toLowerCase() === t.hex.toLowerCase());
    if (hit >= 0) return hit;
    palette.push(makeThread(t, palette));
    return palette.length - 1;
  });

  let cells = p.cells.slice();
  if (!o.keepExisting) for (let i = 0; i < cells.length; i++) if (mask[i] === '2') cells[i] = -1;
  for (const ci of idx) cells[ci] = val[ci] >= 0 ? toGlobal[val[ci]] : -1;

  if (o.pruneUnused) {
    const used = new Set(cells.filter((v) => v >= 0));
    const remap = new Map<number, number>();
    const kept: ThreadColor[] = [];
    palette.forEach((t, i) => {
      if (used.has(i)) { remap.set(i, kept.length); kept.push(t); }
    });
    if (kept.length) {
      palette = kept;
      cells = cells.map((v) => (v >= 0 ? remap.get(v)! : v));
    }
  }

  const usedNow = new Set(cells.filter((v, i) => v >= 0 && mask[i] === '2'));
  return { cells, palette, colorsUsed: usedNow.size, stitched: cells.filter((v, i) => v >= 0 && mask[i] === '2').length, poorMatches };
}
