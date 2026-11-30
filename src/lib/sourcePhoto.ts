import type { Pattern } from '../types';
import type { ImportOpts } from './imageImport';

/**
 * The photo a pattern was made from, kept so the pattern can be made again from it later (at another size,
 * or with other colours). It stays in this browser only (IndexedDB): it is never put in share links, the
 * gallery or the account sync, because people's photos are often of themselves or their family.
 *
 * Keyed by pattern id. Patterns made before this existed, and copies opened on another device, have none.
 */
export interface SourcePhoto {
  /** pattern id */
  id: string;
  blob: Blob;
  /** the settings the pattern was last converted with */
  opts: ImportOpts;
  /** the grid of that conversion and each cell's colour then ('' = empty): tells what was edited since */
  cols: number;
  rows: number;
  base: string[];
  savedAt: number;
}

const DB = 'sbs-photos';
const STORE = 'photos';
/** photos larger than this are scaled down before they are kept; conversions never draw bigger than ~1200px */
const MAX_SIDE = 1600;
const MAX_BYTES = 2_500_000;

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  dbp.catch(() => { dbp = null; });
  return dbp;
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = fn(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getSourcePhoto(id: string): Promise<SourcePhoto | null> {
  try {
    return ((await run('readonly', (s) => s.get(id))) as SourcePhoto | undefined) ?? null;
  } catch {
    return null;
  }
}

export function deleteSourcePhoto(id: string): void {
  run('readwrite', (s) => s.delete(id)).catch(() => {});
}

/** each kept cell's colour, so a later look can count what changed even if the palette was reordered */
export function baseOf(p: Pick<Pattern, 'cells' | 'mask' | 'palette'>): string[] {
  return p.cells.map((c, i) => (p.mask[i] === '2' && c >= 0 ? p.palette[c]?.hex.toLowerCase() ?? '' : ''));
}

/**
 * How many stitches differ from the last conversion: 0 = untouched, null = the grid has changed since
 * (resized or moved to another model), so the count can't be told.
 */
export function changesSince(rec: SourcePhoto, p: Pattern): number | null {
  if (rec.cols !== p.cols || rec.rows !== p.rows || rec.base.length !== p.cells.length) return null;
  const now = baseOf(p);
  let n = 0;
  for (let i = 0; i < now.length; i++) if (now[i] !== rec.base[i]) n++;
  return n;
}

/** a smaller copy for keeping: PNG when the photo has see-through parts (the converter uses them), else JPEG */
async function shrink(blob: Blob): Promise<Blob> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(blob); } catch { return blob; }
  const side = Math.max(bmp.width, bmp.height);
  if (side <= MAX_SIDE && blob.size <= MAX_BYTES) { bmp.close(); return blob; }
  const k = Math.min(1, MAX_SIDE / side);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  let clear = false;
  for (let i = 3; i < px.length; i += 4 * 7) if (px[i] < 250) { clear = true; break; }
  const type = clear ? 'image/png' : 'image/jpeg';
  return new Promise((resolve) => c.toBlob((b) => resolve(b ?? blob), type, 0.9));
}

/**
 * Keep (or update) the photo behind pattern `p`, as it is right after a conversion. Pass the photo again
 * when only the conversion changed; it is only scaled down the first time.
 */
export async function rememberPhoto(p: Pattern, blob: Blob, opts: ImportOpts): Promise<void> {
  try {
    const rec: SourcePhoto = {
      id: p.id, blob: await shrink(blob),
      // a redo always starts from an empty grid
      opts: { ...opts, keepExisting: false },
      cols: p.cols, rows: p.rows, base: baseOf(p), savedAt: Date.now(),
    };
    await run('readwrite', (s) => s.put(rec));
  } catch {
    /* private mode / storage full: the pattern still works, it just can't be redone from the photo */
  }
}

/** the same photo for a copy of a pattern ("keep the original as a copy") */
export async function copySourcePhoto(from: string, to: string): Promise<void> {
  const rec = await getSourcePhoto(from);
  if (!rec) return;
  try { await run('readwrite', (s) => s.put({ ...rec, id: to })); } catch { /* see rememberPhoto */ }
}
