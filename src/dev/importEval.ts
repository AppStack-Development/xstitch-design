import type { Pattern } from '../types';
import { createPattern } from '../lib/pattern';
import { freeMask } from '../lib/templates';
import {
  DEFAULT_IMPORT, convertImage, deltaE2000, drawToGrid, hexToLab, loadSourceImage, rgbToLab, stitchBox,
  type ImportOpts, type ImportResult, type Lab, type SourceImage,
} from '../lib/imageImport';

/**
 * How well photo-to-pattern conversion (lib/imageImport.ts) does, measured on a fixed set of test pictures.
 * Not part of the app bundle: nothing imports this file. In the dev server's browser console:
 *   const m = await import('/src/dev/importEval.ts'); await m.runImportEval();
 * or score your own pictures: await m.runImportEval({ files: [...] }) with File objects.
 *
 * Scores (lower is better for all but colours):
 *   seenΔE    the pattern against the picture as seen from a little way off: both averaged over 3×3 stitches,
 *             then compared (CIEDE2000). The main colour score: it lets edges be crisp
 *   ΔE        average CIEDE2000 difference between a stitch's thread and the picture under that one stitch
 *   off%      stitches whose thread clearly differs from the picture there (ΔE over 10)
 *   foreign%  stitches whose thread is not one of the colours actually in that cell (blend colours at edges)
 *   specks    single stitches and pairs of one colour, per 100 stitches (each is a cut thread)
 *   confetti  specks whose colour is close to what surrounds them (noise rather than a detail), per 100 stitches
 *   changes   neighbouring stitches (side by side or one above the other) in different colours, per 100 pairs:
 *             how often the thread changes. Higher is harder to stitch
 */

/** deterministic noise so every run scores the same pictures */
function rng(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function addNoise(ctx: CanvasRenderingContext2D, w: number, h: number, amount: number, seed: number) {
  const img = ctx.getImageData(0, 0, w, h);
  const r = rng(seed);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (r() + r() + r() - 1.5) * amount; // roughly bell-shaped, like camera noise
    img.data[i] += n; img.data[i + 1] += n * 0.9; img.data[i + 2] += n * 1.1;
  }
  ctx.putImageData(img, 0, 0);
}

type Painter = (ctx: CanvasRenderingContext2D) => void;

const PICTURES: { name: string; w: number; h: number; paint: Painter }[] = [
  {
    name: 'cartoon', w: 600, h: 600, paint: (c) => {
      c.fillStyle = '#ffffff'; c.fillRect(0, 0, 600, 600);
      c.fillStyle = '#f7c948'; c.strokeStyle = '#1b1b1b'; c.lineWidth = 9;
      c.beginPath(); c.arc(300, 300, 210, 0, Math.PI * 2); c.fill(); c.stroke();
      c.fillStyle = '#1b1b1b';
      for (const x of [225, 375]) { c.beginPath(); c.arc(x, 255, 22, 0, Math.PI * 2); c.fill(); }
      c.fillStyle = '#f49ab0';
      for (const x of [180, 420]) { c.beginPath(); c.ellipse(x, 335, 34, 20, 0, 0, Math.PI * 2); c.fill(); }
      c.strokeStyle = '#c0392b'; c.lineWidth = 12; c.lineCap = 'round';
      c.beginPath(); c.arc(300, 330, 90, 0.15 * Math.PI, 0.85 * Math.PI); c.stroke();
    },
  },
  {
    name: 'logo', w: 700, h: 500, paint: (c) => {
      c.fillStyle = '#ffffff'; c.fillRect(0, 0, 700, 500);
      c.fillStyle = '#d7263d';
      c.beginPath(); c.moveTo(350, 300);
      c.bezierCurveTo(200, 200, 230, 70, 350, 140);
      c.bezierCurveTo(470, 70, 500, 200, 350, 300); c.fill();
      c.fillStyle = '#1d3557'; c.font = 'bold 110px sans-serif'; c.textAlign = 'center';
      c.fillText('LOVE', 350, 440);
    },
  },
  {
    name: 'sunset', w: 800, h: 560, paint: (c) => {
      const g = c.createLinearGradient(0, 0, 0, 560);
      g.addColorStop(0, '#2b2d6e'); g.addColorStop(0.55, '#e8566c'); g.addColorStop(1, '#f9a03f');
      c.fillStyle = g; c.fillRect(0, 0, 800, 560);
      c.fillStyle = '#ffe08a'; c.beginPath(); c.arc(400, 380, 90, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#1e1b2e'; c.beginPath(); c.moveTo(0, 560); c.lineTo(0, 430);
      c.quadraticCurveTo(200, 360, 380, 450); c.quadraticCurveTo(600, 380, 800, 440); c.lineTo(800, 560); c.fill();
      addNoise(c, 800, 560, 22, 7);
    },
  },
  {
    name: 'portrait', w: 600, h: 750, paint: (c) => {
      const bg = c.createRadialGradient(300, 300, 40, 300, 350, 520);
      bg.addColorStop(0, '#cfd6dc'); bg.addColorStop(1, '#7d8a94');
      c.fillStyle = bg; c.fillRect(0, 0, 600, 750);
      const shirt = c.createLinearGradient(0, 560, 0, 750);
      shirt.addColorStop(0, '#4a7dbb'); shirt.addColorStop(1, '#2c4f7c');
      c.fillStyle = shirt; c.beginPath(); c.ellipse(300, 780, 260, 200, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#d9a27e'; c.fillRect(250, 470, 100, 120);
      c.fillStyle = '#4a2e1f'; c.beginPath(); c.ellipse(300, 290, 185, 215, 0, 0, Math.PI * 2); c.fill();
      const skin = c.createRadialGradient(270, 300, 20, 300, 330, 190);
      skin.addColorStop(0, '#f6d2b4'); skin.addColorStop(0.7, '#e3aa86'); skin.addColorStop(1, '#bf8461');
      c.fillStyle = skin; c.beginPath(); c.ellipse(300, 340, 150, 185, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ffffff';
      for (const x of [245, 355]) { c.beginPath(); c.ellipse(x, 320, 26, 13, 0, 0, Math.PI * 2); c.fill(); }
      c.fillStyle = '#3b2418';
      for (const x of [245, 355]) { c.beginPath(); c.arc(x, 320, 11, 0, Math.PI * 2); c.fill(); }
      c.fillStyle = '#b5525c'; c.beginPath(); c.ellipse(300, 440, 42, 15, 0, 0, Math.PI * 2); c.fill();
      addNoise(c, 600, 750, 26, 11);
    },
  },
  {
    name: 'flowers', w: 700, h: 700, paint: (c) => {
      const bg = c.createLinearGradient(0, 0, 700, 700);
      bg.addColorStop(0, '#2f6b3a'); bg.addColorStop(1, '#7fb069');
      c.fillStyle = bg; c.fillRect(0, 0, 700, 700);
      const flower = (cx: number, cy: number, r: number, inner: string, outer: string) => {
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          const px = cx + Math.cos(a) * r * 0.6, py = cy + Math.sin(a) * r * 0.6;
          const g = c.createRadialGradient(cx, cy, r * 0.1, px, py, r * 0.6);
          g.addColorStop(0, inner); g.addColorStop(1, outer);
          c.fillStyle = g; c.beginPath(); c.ellipse(px, py, r * 0.5, r * 0.28, a, 0, Math.PI * 2); c.fill();
        }
        c.fillStyle = '#f4c430'; c.beginPath(); c.arc(cx, cy, r * 0.22, 0, Math.PI * 2); c.fill();
      };
      flower(240, 250, 190, '#ffd1dc', '#e0457b');
      flower(480, 470, 170, '#e6d5ff', '#7b4fb8');
      flower(520, 160, 110, '#fff0c2', '#f08a24');
      addNoise(c, 700, 700, 16, 3);
    },
  },
];

async function paintPicture(pic: (typeof PICTURES)[number]): Promise<Blob> {
  const cv = document.createElement('canvas');
  cv.width = pic.w; cv.height = pic.h;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  pic.paint(ctx);
  return new Promise((res) => cv.toBlob((b) => res(b!), 'image/png'));
}

/** a plain Aida pattern sized the way Quick create sizes one: the long side `long` cells, 2 cells of margin */
function patternFor(src: SourceImage, long: number): Pattern {
  const aspect = src.crop.w / src.crop.h;
  const w = aspect >= 1 ? long : Math.max(10, Math.round(long * aspect));
  const h = aspect >= 1 ? Math.max(10, Math.round(long / aspect)) : long;
  const cols = w + 4, rows = h + 4;
  return createPattern({ name: 'eval', mode: 'free', cols, rows, mask: freeMask(cols, rows), pitchMm: 25.4 / 14 });
}

export interface ImportScore {
  stitched: number;
  colors: number;
  seenDE: number;
  dE: number;
  offPct: number;
  foreignPct: number;
  specks: number;
  confetti: number;
  changes: number;
}

export function scoreImport(src: SourceImage, p: Pattern, o: ImportOpts, r: ImportResult): ImportScore {
  const box = stitchBox(p)!;
  const { data, S } = drawToGrid(src, p, o, box.x0, box.y0, box.x1, box.y1);
  const W = p.cols * S;
  const threads = r.palette.map((t) => hexToLab(t.hex));
  const used = [...new Set(r.cells.filter((v, i) => v >= 0 && p.mask[i] === '2'))];
  const usedLab = used.map((v) => threads[v]);
  // which used thread each pixel colour looks closest to (pixels bucketed to 6 bits a channel)
  const cache = new Int16Array(1 << 18).fill(-1);
  const closest = (r8: number, g8: number, b8: number) => {
    const key = ((r8 >> 2) << 12) | ((g8 >> 2) << 6) | (b8 >> 2);
    if (cache[key] < 0) {
      const lab = rgbToLab(r8 | 2, g8 | 2, b8 | 2);
      let best = 0, bd = Infinity;
      usedLab.forEach((u, i) => { const d = deltaE2000(lab, u); if (d < bd) { bd = d; best = i; } });
      cache[key] = best;
    }
    return used[cache[key]];
  };
  const bgClose = (lab: Lab) => !!(o.skipBackground && src.bg && deltaE2000(lab, src.bg) < 6);

  let n = 0, sumDE = 0, off = 0, foreign = 0;
  const cellRgb = new Float64Array(p.cols * p.rows * 3), cellA = new Float64Array(p.cols * p.rows);
  for (let y = 0; y < p.rows; y++) {
    for (let x = 0; x < p.cols; x++) {
      const i = y * p.cols + x, v = r.cells[i];
      if (v < 0 || p.mask[i] !== '2') continue;
      let rr = 0, gg = 0, bb = 0, a = 0, votes = 0, mine = 0;
      for (let sy = 0; sy < S; sy++) {
        let o4 = ((y * S + sy) * W + x * S) * 4;
        for (let sx = 0; sx < S; sx++, o4 += 4) {
          const al = data[o4 + 3] / 255;
          rr += data[o4] * al; gg += data[o4 + 1] * al; bb += data[o4 + 2] * al; a += al;
          if (data[o4 + 3] < 128) continue;
          if (bgClose(rgbToLab(data[o4], data[o4 + 1], data[o4 + 2]))) continue;
          votes++;
          if (closest(data[o4], data[o4 + 1], data[o4 + 2]) === v) mine++;
        }
      }
      cellRgb[i * 3] = rr; cellRgb[i * 3 + 1] = gg; cellRgb[i * 3 + 2] = bb; cellA[i] = a;
      if (a <= 0) continue;
      n++;
      const d = deltaE2000(rgbToLab(rr / a, gg / a, bb / a), threads[v]);
      sumDE += d;
      if (d > 10) off++;
      if (votes && mine / votes < 0.1) foreign++;
    }
  }

  // seen from a little way off: 3×3 averages of picture and of thread colours, over stitched cells
  const threadRgb = r.palette.map((t) => { const h = parseInt(t.hex.slice(1), 16); return [(h >> 16) & 255, (h >> 8) & 255, h & 255]; });
  let seenN = 0, seenSum = 0;
  for (let y = 0; y < p.rows; y++) {
    for (let x = 0; x < p.cols; x++) {
      const i = y * p.cols + x;
      if (r.cells[i] < 0 || p.mask[i] !== '2') continue;
      let pr = 0, pg = 0, pb = 0, pa = 0, tr = 0, tg = 0, tb = 0, tn = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= p.cols || yy >= p.rows) continue;
          const j = yy * p.cols + xx, v = r.cells[j];
          if (v < 0 || p.mask[j] !== '2' || cellA[j] <= 0) continue;
          pr += cellRgb[j * 3]; pg += cellRgb[j * 3 + 1]; pb += cellRgb[j * 3 + 2]; pa += cellA[j];
          tr += threadRgb[v][0]; tg += threadRgb[v][1]; tb += threadRgb[v][2]; tn++;
        }
      }
      if (!pa || !tn) continue;
      seenSum += deltaE2000(rgbToLab(pr / pa, pg / pa, pb / pa), rgbToLab(tr / tn, tg / tn, tb / tn));
      seenN++;
    }
  }

  // specks: pieces of one colour of 1–2 stitches (4-connected)
  const seen = new Uint8Array(p.cols * p.rows);
  let specks = 0, confetti = 0;
  for (let i = 0; i < r.cells.length; i++) {
    const v = r.cells[i];
    if (v < 0 || seen[i] || p.mask[i] !== '2') continue;
    const piece = [i];
    seen[i] = 1;
    const around = new Map<number, number>();
    for (let k = 0; k < piece.length; k++) {
      const c = piece[k], cx = c % p.cols;
      for (const nb of [cx > 0 ? c - 1 : -1, cx < p.cols - 1 ? c + 1 : -1, c - p.cols, c + p.cols]) {
        if (nb < 0 || nb >= r.cells.length || r.cells[nb] < 0 || p.mask[nb] !== '2') continue;
        if (r.cells[nb] === v) { if (!seen[nb]) { seen[nb] = 1; piece.push(nb); } }
        else around.set(r.cells[nb], (around.get(r.cells[nb]) ?? 0) + 1);
      }
    }
    if (piece.length > 2) continue;
    specks++;
    let top = -1, topN = 0;
    for (const [c, k] of around) if (k > topN) { top = c; topN = k; }
    if (top >= 0 && deltaE2000(threads[v], threads[top]) <= 15) confetti++;
  }
  let pairs = 0, diff = 0;
  for (let i = 0; i < r.cells.length; i++) {
    const v = r.cells[i];
    if (v < 0 || p.mask[i] !== '2') continue;
    for (const nb of [(i % p.cols) < p.cols - 1 ? i + 1 : -1, i + p.cols < r.cells.length ? i + p.cols : -1]) {
      if (nb < 0 || r.cells[nb] < 0 || p.mask[nb] !== '2') continue;
      pairs++;
      if (r.cells[nb] !== v) diff++;
    }
  }
  const per100 = (k: number) => (n ? Math.round((k / n) * 1000) / 10 : 0);
  return {
    stitched: n,
    colors: used.length,
    seenDE: seenN ? Math.round((seenSum / seenN) * 10) / 10 : 0,
    dE: n ? Math.round((sumDE / n) * 10) / 10 : 0,
    offPct: per100(off),
    foreignPct: per100(foreign),
    specks: per100(specks),
    confetti: per100(confetti),
    changes: pairs ? Math.round((diff / pairs) * 1000) / 10 : 0,
  };
}

/**
 * Convert every test picture (or `files`) at Quick create's settings, for each size and colour count,
 * and print the scores. Returns the rows and their averages.
 */
export async function runImportEval(opts: { files?: File[]; sizes?: number[]; colors?: number[]; convert?: typeof convertImage; import?: Partial<ImportOpts> } = {}) {
  const convert = opts.convert ?? convertImage;
  const sizes = opts.sizes ?? [40, 70];
  const colorCounts = opts.colors ?? [8, 14];
  const inputs: { name: string; blob: Blob }[] = opts.files
    ? opts.files.map((f) => ({ name: f.name, blob: f }))
    : await Promise.all(PICTURES.map(async (pic) => ({ name: pic.name, blob: await paintPicture(pic) })));
  const rows: (ImportScore & { picture: string; size: number; asked: number; ms: number })[] = [];
  for (const inp of inputs) {
    const src = await loadSourceImage(inp.blob);
    for (const size of sizes) {
      for (const colors of colorCounts) {
        const p = patternFor(src, size);
        const o: ImportOpts = { ...DEFAULT_IMPORT, colors, paletteMode: 'dmc', ...opts.import };
        const t0 = performance.now();
        const r = convert(src, p, o);
        const ms = Math.round(performance.now() - t0);
        rows.push({ picture: inp.name, size, asked: colors, ms, ...scoreImport(src, { ...p, cells: r.cells, palette: r.palette }, o, r) });
      }
    }
  }
  const avg = (k: keyof ImportScore | 'ms') => Math.round((rows.reduce((s, r) => s + r[k], 0) / rows.length) * 10) / 10;
  const summary = {
    seenDE: avg('seenDE'), dE: avg('dE'), offPct: avg('offPct'), foreignPct: avg('foreignPct'), specks: avg('specks'),
    confetti: avg('confetti'), changes: avg('changes'), colors: avg('colors'), ms: avg('ms'),
  };
  console.table(rows);
  console.log('average', summary);
  return { rows, summary };
}

/** One of the test pictures, loaded the way an upload is, with a Quick create sized pattern: for poking at in the console. */
export async function testCase(name: string, long = 40) {
  const pic = PICTURES.find((p) => p.name === name);
  if (!pic) throw new Error('no test picture ' + name + '; try ' + PICTURES.map((p) => p.name).join(', '));
  const src = await loadSourceImage(await paintPicture(pic));
  return { src, p: patternFor(src, long) };
}
