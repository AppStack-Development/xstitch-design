import { useEffect, useState } from 'react';
import { t } from './i18n';

/**
 * Sizes can be given in cells, centimetres or inches. Cells are what the pattern stores; the other two go
 * through the cell spacing (pitchMm), so the same 10 cm is more cells on finer fabric.
 */
export type SizeUnit = 'cells' | 'cm' | 'in';
export const SIZE_UNITS: SizeUnit[] = ['cells', 'cm', 'in'];

export const unitLabel = (u: SizeUnit) => (u === 'cells' ? t('ช่อง', 'cells') : u === 'cm' ? t('ซม.', 'cm') : t('นิ้ว', 'in'));

const MM: Record<Exclude<SizeUnit, 'cells'>, number> = { cm: 10, in: 25.4 };

export function fromCells(cells: number, pitchMm: number, u: SizeUnit): number {
  return u === 'cells' ? cells : (cells * pitchMm) / MM[u];
}

export function toCells(v: number, pitchMm: number, u: SizeUnit): number {
  return u === 'cells' ? v : (v * MM[u]) / pitchMm;
}

/** "40", "7.3", "2.9" */
export const fmtSize = (v: number, u: SizeUnit) => (u === 'cells' ? String(Math.round(v)) : String(Math.round(v * 10) / 10));

/** "40 × 40 ช่อง", "7.3 × 7.3 ซม." */
export const sizeText = (cols: number, rows: number, pitchMm: number, u: SizeUnit) =>
  `${fmtSize(fromCells(cols, pitchMm, u), u)} × ${fmtSize(fromCells(rows, pitchMm, u), u)} ${unitLabel(u)}`;

const KEY = 'sbs:size-unit';
const EVENT = 'sbs:size-unit';

function readUnit(): SizeUnit {
  try {
    const u = localStorage.getItem(KEY);
    if (u === 'cells' || u === 'cm' || u === 'in') return u;
  } catch { /* storage blocked */ }
  return 'cm';
}

/** The unit the person last chose, remembered across pages (Quick create, Design your own, resize). */
export function useSizeUnit(): [SizeUnit, (u: SizeUnit) => void] {
  const [unit, setUnit] = useState<SizeUnit>(readUnit);
  useEffect(() => {
    const on = () => setUnit(readUnit());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  const set = (u: SizeUnit) => {
    setUnit(u);
    try { localStorage.setItem(KEY, u); } catch { /* only this page remembers it */ }
    window.dispatchEvent(new Event(EVENT));
  };
  return [unit, set];
}
