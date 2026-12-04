import { useEffect, useRef, useState } from 'react';
import { t } from '../lib/i18n';
import { SIZE_UNITS, fmtSize, fromCells, sizeText, toCells, unitLabel, useSizeUnit, type SizeUnit } from '../lib/units';

/**
 * Width × height of a design area, typed in cells, cm or inches (the unit is remembered across pages).
 * Used by Quick create's "own size" fabric option and by Design your own (NewPattern).
 *
 * A size typed in cm or inches stays that size when the cell spacing changes (another fabric count),
 * so the number of cells follows; a size typed in cells keeps its cells.
 */
const PRESETS: Record<SizeUnit, [number, number][]> = {
  cells: [[20, 20], [30, 30], [40, 40], [60, 60], [80, 60], [100, 100]],
  cm: [[5, 5], [7, 7], [10, 10], [15, 15], [20, 20], [20, 30]],
  in: [[2, 2], [3, 3], [4, 4], [5, 7], [6, 6], [8, 10]],
};

function NumBox({ value, onCommit, label, step }: { value: string; onCommit: (v: number) => void; label: string; step: number }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const v = parseFloat(draft.replace(',', '.'));
    if (Number.isFinite(v) && v > 0) onCommit(v);
    else setDraft(value);
  };
  return (
    <input className="sz-num" type="number" inputMode="decimal" min={0} step={step} value={draft} aria-label={label}
      onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />
  );
}

export function SizeFields({ cols, rows, pitchMm, onChange, min = 4, max = 200, presets = false, lockable = true, title, note }: {
  cols: number;
  rows: number;
  /** cell spacing in mm: what turns cm / inches into cells */
  pitchMm: number;
  onChange: (cols: number, rows: number) => void;
  min?: number;
  max?: number;
  /** quick picks for the chosen unit */
  presets?: boolean;
  /** show "lock ratio" */
  lockable?: boolean;
  title?: string;
  /** an extra line under the fields */
  note?: string;
}) {
  const [unit, setUnit] = useSizeUnit();
  const [lock, setLock] = useState(false);
  /** the size as last typed, in the unit it was typed in */
  const typed = useRef<{ u: SizeUnit; w: number; h: number } | null>(null);
  const [capped, setCapped] = useState(false);

  const clamp = (v: number) => Math.max(min, Math.min(max, Math.round(v)));
  const apply = (u: SizeUnit, w: number, h: number) => {
    typed.current = { u, w, h };
    const cw = Math.round(toCells(w, pitchMm, u)), ch = Math.round(toCells(h, pitchMm, u));
    setCapped(cw > max || ch > max || cw < min || ch < min);
    onChange(clamp(cw), clamp(ch));
  };

  // another fabric count: a size typed in cm / inches keeps its size, so the cells change
  const lastPitch = useRef(pitchMm);
  useEffect(() => {
    if (lastPitch.current === pitchMm) return;
    lastPitch.current = pitchMm;
    const tp = typed.current;
    if (tp && tp.u !== 'cells' && tp.u === unit) apply(tp.u, tp.w, tp.h);
  }, [pitchMm]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = (cells: number, which: 'w' | 'h') => {
    const tp = typed.current;
    // keep what was typed (10, not 9.98) while it still describes these cells
    if (tp && tp.u === unit && Math.round(toCells(tp[which], pitchMm, unit)) === cells) return fmtSize(tp[which], unit);
    return fmtSize(fromCells(cells, pitchMm, unit), unit);
  };
  const w = shown(cols, 'w'), h = shown(rows, 'h');

  // the side not typed in keeps its exact size (not the rounded number on screen, which would drift a cell)
  const exact = (which: 'w' | 'h') => {
    const tp = typed.current;
    return tp && tp.u === unit ? tp[which] : fromCells(which === 'w' ? cols : rows, pitchMm, unit);
  };
  const setW = (v: number) => { const ew = exact('w'), eh = exact('h'); apply(unit, v, lock ? eh * (v / ew) : eh); };
  const setH = (v: number) => { const ew = exact('w'), eh = exact('h'); apply(unit, lock ? ew * (v / eh) : ew, v); };
  const pickUnit = (u: SizeUnit) => { typed.current = null; setCapped(false); setUnit(u); };

  const others = SIZE_UNITS.filter((u) => u !== unit);
  const step = unit === 'cells' ? 1 : 0.1;

  return (
    <div className="sz">
      <div className="sz-head">
        <span className="sz-title">{title ?? t('ขนาดพื้นที่ออกแบบ', 'Design area')}</span>
        <div className="seg" role="group" aria-label={t('หน่วย', 'Unit')}>
          {SIZE_UNITS.map((u) => (
            <button key={u} type="button" className={unit === u ? 'on' : ''} aria-pressed={unit === u} onClick={() => pickUnit(u)}>{unitLabel(u)}</button>
          ))}
        </div>
      </div>
      <div className="sz-row">
        <label className="sz-field"><span>{t('กว้าง', 'Width')}</span><NumBox value={w} step={step} label={t(`กว้าง (${unitLabel(unit)})`, `Width (${unitLabel(unit)})`)} onCommit={setW} /></label>
        <span className="sz-x" aria-hidden="true">×</span>
        <label className="sz-field"><span>{t('สูง', 'Height')}</span><NumBox value={h} step={step} label={t(`สูง (${unitLabel(unit)})`, `Height (${unitLabel(unit)})`)} onCommit={setH} /></label>
        <span className="sz-unit">{unitLabel(unit)}</span>
        {lockable && (
          <button type="button" className={'chip sz-lock' + (lock ? ' on' : '')} aria-pressed={lock} onClick={() => setLock(!lock)}>{t('ล็อกสัดส่วน', 'Lock ratio')}</button>
        )}
      </div>
      {presets && (
        <div className="sz-presets">
          {PRESETS[unit].map(([pw, ph]) => {
            const on = +w === pw && +h === ph;
            return (
              <button key={pw + 'x' + ph} type="button" className={'chip' + (on ? ' on' : '')} aria-pressed={on} onClick={() => apply(unit, pw, ph)}>
                {pw}×{ph}{unit === 'cells' ? '' : ` ${unitLabel(unit)}`}
              </button>
            );
          })}
        </div>
      )}
      <p className={'hint sz-hint' + (capped ? ' warn' : '')}>
        {others.map((u) => (u === 'cells' ? '= ' : '≈ ') + sizeText(cols, rows, pitchMm, u)).join(' · ')}
        {capped && t(` · แต่ละด้านได้ ${min}–${max} ช่อง จึงปรับให้แล้ว`, ` · each side can be ${min}–${max} cells, so it was adjusted`)}
      </p>
      {note && <p className="hint sz-note">{note}</p>}
    </div>
  );
}
