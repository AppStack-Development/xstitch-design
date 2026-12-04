import { useEffect, useMemo, useRef, useState } from 'react';
import { askConfirm } from './ConfirmDialog';
import type { Pattern, ThreadColor } from '../types';
import { DMC_SORTED, SYMBOLS, contrastText, hasNoCode, makeThread } from '../lib/threads';
import { colorSortKey } from '../lib/dmc';
import { nearestDmc } from '../lib/imageImport';
import { computeStats } from '../lib/stats';
import { ownsThread, useStash } from '../lib/stash';
import { Icon } from './Icon';
import { t } from '../lib/i18n';

const FAMILIES: { id: string; label: string; buckets: number[] | 'neutral' }[] = [
  { id: 'all', label: t('ทั้งหมด', 'All'), buckets: [] },
  { id: 'red', label: t('แดง/ชมพู', 'Red/pink'), buckets: [0, 11] },
  { id: 'orange', label: t('ส้ม/น้ำตาล', 'Orange/brown'), buckets: [1] },
  { id: 'yellow', label: t('เหลือง/ทอง', 'Yellow/gold'), buckets: [2] },
  { id: 'green', label: t('เขียว', 'Green'), buckets: [3, 4, 5] },
  { id: 'blue', label: t('ฟ้า/น้ำเงิน', 'Blue'), buckets: [6, 7, 8] },
  { id: 'purple', label: t('ม่วง', 'Purple'), buckets: [9, 10] },
  { id: 'neutral', label: t('ขาว/เทา/ดำ', 'White/gray/black'), buckets: 'neutral' },
];

function inFamily(hex: string, fam: (typeof FAMILIES)[number]): boolean {
  if (fam.id === 'all') return true;
  const [neutral, bucket] = colorSortKey(hex);
  if (fam.buckets === 'neutral') return neutral === 1;
  return neutral === 0 && fam.buckets.includes(bucket);
}

interface Props {
  pattern: Pattern;
  active: number;
  setActive: (i: number) => void;
  /** replace palette; optional remap(oldIndex) -> newIndex for cells */
  onPalette: (palette: ThreadColor[], remap?: (i: number) => number) => void;
}

type Dmc = { hex: string; name: string; code: string };

/** Two palette colours with the same key are the same thread: same brand + code, or (no code) the same colour. */
const threadKey = (c: ThreadColor) => (c.code.trim()
  ? `${(c.brand.trim() || 'DMC').toUpperCase()}:${c.code.trim().toUpperCase()}`
  : `#${c.hex.toLowerCase()}`);
const threadLabel = (c: ThreadColor) => [c.brand, c.code].filter(Boolean).join(' ') || c.name;

/** How close a DMC thread is to a colour, in words (CIEDE2000: about 1 is the smallest difference people notice). */
function closeness(dE: number): { word: string; tone: 'same' | 'near' | 'far' } {
  if (dE <= 2.5) return { word: t('แทบเหมือนกัน', 'almost the same'), tone: 'same' };
  if (dE <= 6) return { word: t('ใกล้เคียง', 'close'), tone: 'near' };
  return { word: t('ต่างกันพอสมควร', 'noticeably different'), tone: 'far' };
}

/** A DMC code typed by hand that doesn't match the swatch: offer that thread's real colour and name. */
function TypedCodeFix({ color, onApply }: { color: ThreadColor; onApply: (d: Dmc) => void }) {
  const typed = useMemo(() => {
    if (color.brand.trim().toUpperCase() !== 'DMC') return undefined;
    const code = color.code.trim().toUpperCase();
    return DMC_SORTED.find((d) => d.code.toUpperCase() === code);
  }, [color.brand, color.code]);
  if (!typed || (typed.hex.toLowerCase() === color.hex.toLowerCase() && typed.name === color.name)) return null;
  return (
    <div className="dmc-suggest">
      <span className="dot" style={{ background: typed.hex }} />
      <span>{t('รหัสนี้คือ', 'This code is')} <b>DMC {typed.code}</b> {typed.name}</span>
      <button className="btn sm" onClick={() => onApply(typed)}>{t('ใช้สีตามรหัส', 'Use its colour')}</button>
    </div>
  );
}

/**
 * A custom colour (no thread code) can't be bought by number: offer the closest DMC threads, each one tap
 * away, or keep the colour as it is. Shown right under the colour after it's picked or changed.
 */
function DmcHint({ color, onApply, onKeep }: { color: ThreadColor; onApply: (d: Dmc) => void; onKeep?: () => void }) {
  const near = useMemo(() => nearestDmc(color.hex, 3), [color.hex]);
  const best = closeness(near[0].dE);
  return (
    <div className={'dmc-hint ' + best.tone} role="status">
      <p>
        {best.tone === 'far'
          ? t('สีนี้ไม่มีรหัสด้าย และไม่มีด้าย DMC ที่ตรง สีที่ใกล้ที่สุดคือ', 'This colour has no thread code and no DMC thread matches it. The closest are')
          : t('สีนี้ไม่มีรหัสด้าย จึงหาซื้อยาก ใช้ด้าย DMC ที่ใกล้เคียงแทนไหม?', 'This colour has no thread code, so it’s hard to buy. Use a close DMC thread instead?')}
      </p>
      <div className="dmc-hint-opts">
        {near.map((d) => {
          const c = closeness(d.dE);
          return (
            <button key={d.code} type="button" className={'dmc-opt ' + c.tone} onClick={() => onApply(d)}
              title={t(`เปลี่ยนเป็น DMC ${d.code} ${d.name}`, `Change to DMC ${d.code} ${d.name}`)}>
              <span className="pair" aria-hidden="true"><i style={{ background: color.hex }} /><i style={{ background: d.hex }} /></span>
              <span className="txt"><b>DMC {d.code}</b><small>{c.word}</small></span>
            </button>
          );
        })}
      </div>
      {onKeep && <button type="button" className="link-btn dmc-keep" onClick={onKeep}>{t('ใช้สีเดิม', 'Keep my colour')}</button>}
    </div>
  );
}

/** "+ Custom colour": the picker's own button. Adds once, when the picker closes (not on every drag). */
function ColorAdd({ onPick }: { onPick: (hex: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    const el = ref.current!;
    const on = () => pick.current(el.value);
    el.addEventListener('change', on);
    return () => el.removeEventListener('change', on);
  }, []);
  return (
    <label className="btn sm ghost color-add">
      <Icon name="plus" size={15} /> {t('สีกำหนดเอง', 'Custom color')}
      <input ref={ref} type="color" defaultValue="#c8507a" />
    </label>
  );
}

export function PalettePanel({ pattern: p, active, setActive, onPalette }: Props) {
  const [editing, setEditing] = useState<number | null>(null);
  const [lib, setLib] = useState(false);
  const [q, setQ] = useState('');
  const [family, setFamily] = useState('all');
  const [probe, setProbe] = useState('#c8507a');
  const stats = useMemo(() => computeStats(p), [p]);
  const { codes: stash } = useStash();
  /** custom colours just picked or changed: their DMC hint is open under them */
  const [hinted, setHinted] = useState<Set<string>>(() => new Set());
  const hint = (id: string, on: boolean) => setHinted((h) => {
    if (h.has(id) === on) return h;
    const n = new Set(h);
    if (on) n.add(id); else n.delete(id);
    return n;
  });
  const toDmc = (i: number, d: Dmc) => {
    update(i, { hex: d.hex, name: d.name, code: d.code, brand: 'DMC' });
    hint(p.palette[i].id, false);
  };
  const noCode = p.palette.filter(hasNoCode).length;

  /** for each colour, an earlier colour that is the same thread (index), or -1 */
  const dupOf = useMemo(() => {
    const first = new Map<string, number>();
    return p.palette.map((c, i) => {
      const k = threadKey(c), j = first.get(k);
      if (j === undefined) { first.set(k, i); return -1; }
      return j;
    });
  }, [p.palette]);
  /** pairs the person chose to keep apart ("แยกไว้"), by colour id */
  const [apart, setApart] = useState<Set<string>>(() => new Set());
  const pairKey = (a: ThreadColor, b: ThreadColor) => [a.id, b.id].sort().join('|');

  /** colour `from` joins colour `into`: its stitches (and their stitched marks) count as `into` from now on */
  const merge = (from: number, into: number) => {
    onPalette(p.palette.filter((_, j) => j !== from), (k) => {
      const m = k === from ? into : k;
      return m > from ? m - 1 : m;
    });
    const nextActive = active === from ? into : active;
    setActive(nextActive > from ? nextActive - 1 : nextActive);
    setEditing(null);
  };
  const askMerge = async (from: number, into: number) => {
    const a = p.palette[from], b = p.palette[into];
    const n = stats.colors[from]?.count ?? 0;
    if (!(await askConfirm({
      title: t(`รวม ${threadLabel(a)} เข้ากับ ${threadLabel(b)}?`, `Merge ${threadLabel(a)} into ${threadLabel(b)}?`),
      message: (
        <>
          <p className="merge-pair">
            <i style={{ background: a.hex }} /><span>→</span><i style={{ background: b.hex }} />
            <b>{threadLabel(b)}</b> <span className="muted">{b.name}</span>
          </p>
          <p>{t(`${n} ช่องที่ใช้ ${threadLabel(a)} จะเปลี่ยนเป็น ${threadLabel(b)} และนับรวมเป็นสีเดียว รวมถึงช่องที่ติ๊กว่าปักแล้ว · กดเลิกทำได้`,
            `The ${n} ${n === 1 ? 'stitch' : 'stitches'} in ${threadLabel(a)} become ${threadLabel(b)} and count as one colour, stitched marks included · You can undo this`)}</p>
        </>
      ),
      ok: t('รวมเป็นสีเดียว', 'Merge'),
      icon: 'palette',
    }))) return;
    merge(from, into);
  };

  /** every custom colour to its closest DMC thread; colours that land on the same thread become one */
  const allToDmc = async () => {
    const target = p.palette.map((c) => (hasNoCode(c) ? nearestDmc(c.hex, 1)[0] : null));
    const codeOf = (i: number) => target[i]?.code ?? (p.palette[i].brand.toUpperCase() === 'DMC' ? p.palette[i].code : '');
    // which colour keeps each thread: an existing DMC colour wins over a converted one
    const owner = new Map<string, number>();
    p.palette.forEach((_, i) => {
      const code = codeOf(i);
      if (!code) return;
      const o = owner.get(code);
      if (o === undefined || (target[o] && !target[i])) owner.set(code, i);
    });
    const keep = p.palette.map((_, i) => {
      const code = codeOf(i), o = owner.get(code);
      // two DMC colours that were already the same thread stay apart: only conversions merge
      return !code || o === i || (!target[i] && !target[o!]);
    });
    const idx: number[] = [];
    let n = 0;
    keep.forEach((k, i) => { if (k) idx[i] = n++; });
    keep.forEach((k, i) => { if (!k) idx[i] = idx[owner.get(codeOf(i))!]; });
    const merged = keep.filter((k) => !k).length;
    const changes = p.palette.map((c, i) => ({ c, d: target[i] })).filter((x) => x.d);
    if (!(await askConfirm({
      title: t(`เปลี่ยน ${changes.length} สีเป็นด้าย DMC ที่ใกล้ที่สุด?`, `Change ${changes.length} ${changes.length === 1 ? 'colour' : 'colours'} to the closest DMC thread?`),
      message: (
        <>
          <ul className="dmc-swap-list">
            {changes.map(({ c, d }) => (
              <li key={c.id}>
                <i style={{ background: c.hex }} /><span>→</span><i style={{ background: d!.hex }} />
                <b>DMC {d!.code}</b> <span className="muted">{d!.name} · {closeness(d!.dE).word}</span>
              </li>
            ))}
          </ul>
          <p>
            {merged > 0 && t(`${merged} สีจะรวมกับด้ายสีเดียวกันที่มีอยู่แล้ว · `, `${merged} will join a thread already in the palette · `)}
            {t('กดเลิกทำได้', 'You can undo this')}
          </p>
        </>
      ),
      ok: t('เปลี่ยนเป็น DMC', 'Change to DMC'),
      icon: 'palette',
    }))) return;
    const next = p.palette
      .map((c, i) => (target[i] ? { ...c, hex: target[i]!.hex, name: target[i]!.name, code: target[i]!.code, brand: 'DMC' } : c))
      .filter((_, i) => keep[i]);
    onPalette(next, (i) => idx[i]);
    setActive(idx[active] ?? 0);
    setHinted(new Set());
  };

  const update = (i: number, patch: Partial<ThreadColor>) =>
    onPalette(p.palette.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  const remove = async (i: number) => {
    const count = stats.colors[i]?.count ?? 0;
    if (count > 0 && !(await askConfirm({
      title: t('ลบสีนี้?', 'Delete this color?'),
      message: <p>{t(`สีนี้ใช้อยู่ ${count} ช่อง ช่องเหล่านั้นจะกลายเป็นช่องว่าง`, `It’s used in ${count} ${count === 1 ? 'cell' : 'cells'}, which will be cleared.`)}</p>,
      ok: t('ลบสี', 'Delete color'),
      tone: 'danger',
    }))) return;
    onPalette(p.palette.filter((_, j) => j !== i), (k) => (k === i ? -1 : k > i ? k - 1 : k));
    setEditing(null);
    if (active >= p.palette.length - 1) setActive(Math.max(0, p.palette.length - 2));
  };

  const add = (th: Partial<ThreadColor> & { hex: string }) => {
    const exists = p.palette.findIndex((c) => c.code && c.code === th.code && c.brand === th.brand);
    if (exists >= 0) {
      setActive(exists);
      return null;
    }
    const made = makeThread(th, p.palette);
    onPalette([...p.palette, made]);
    setActive(p.palette.length);
    return made;
  };

  const fam = FAMILIES.find((f) => f.id === family)!;
  const ql = q.trim().toLowerCase();
  const filtered = DMC_SORTED.filter(
    (d) => inFamily(d.hex, fam) && (!ql || d.code.toLowerCase().includes(ql) || d.name.toLowerCase().includes(ql)),
  );
  const inPalette = new Set(p.palette.filter((c) => c.brand === 'DMC').map((c) => c.code));
  const probeMatches = useMemo(() => nearestDmc(probe, 6), [probe]);

  return (
    <div className="panel-body">
      {noCode > 0 && (
        <div className="nocode-bar">
          <span>{t(`${noCode} สีไม่มีรหัสด้าย หาซื้อยาก`, `${noCode} ${noCode === 1 ? 'colour has' : 'colours have'} no thread code, so ${noCode === 1 ? 'it’s' : 'they’re'} hard to buy`)}</span>
          <button className="btn sm" onClick={allToDmc}><Icon name="palette" size={14} /> {t('เปลี่ยนเป็น DMC ที่ใกล้ที่สุด', 'Change to closest DMC')}</button>
        </div>
      )}
      <div className="palette-list">
        {p.palette.map((c, i) => (
          <div key={c.id} className={'palette-row' + (i === active ? ' active' : '')}>
            <button className="swatch" style={{ background: c.hex, color: contrastText(c.hex) }}
              onClick={() => setActive(i)} title={t(`เลือกสี (${i < 9 ? 'กด ' + (i + 1) : ''})`, `Select color (${i < 9 ? 'press ' + (i + 1) : ''})`)}>
              {c.symbol}
            </button>
            <button className="palette-label" onClick={() => setActive(i)}>
              <span className="pl-code">
                {[c.brand, c.code].filter(Boolean).join(' ') || t('กำหนดเอง', 'Custom')}
                {hasNoCode(c) && <span className="nocode-badge">{t('ไม่มีรหัส', 'No code')}</span>}
                {ownsThread(stash, c) && (
                  <span className="have-badge" title={t('อยู่ใน “ด้ายของฉัน” แล้ว', 'In “My threads”')}>
                    <Icon name="check" size={11} /><span>{t('มีแล้ว', 'Have')}</span>
                  </span>
                )}
              </span>
              <span className="pl-name">{c.name}</span>
            </button>
            <span className="pl-count" title={t('จำนวนฝีเข็ม', 'Stitches')}>{stats.colors[i]?.count ?? 0}</span>
            <button className="icon-btn sm" onClick={() => setEditing(editing === i ? null : i)} title={t('แก้ไขสี', 'Edit color')}>
              <Icon name="edit" size={15} />
            </button>
            {hasNoCode(c) && hinted.has(c.id) && editing !== i && (
              <DmcHint color={c} onApply={(d) => toDmc(i, d)} onKeep={() => hint(c.id, false)} />
            )}
            {dupOf[i] >= 0 && !apart.has(pairKey(c, p.palette[dupOf[i]])) && (
              <div className="dup-hint" role="status">
                <p>
                  {t(<>ด้ายเดียวกับ <b>{threadLabel(p.palette[dupOf[i]])}</b> ที่มีอยู่แล้ว รวมเป็นสีเดียวไหม? จะได้นับฝีเข็มและความคืบหน้ารวมกัน</>,
                    <>Same thread as <b>{threadLabel(p.palette[dupOf[i]])}</b> already in the list. Merge them, so stitches and progress count together?</>)}
                </p>
                <div className="dup-actions">
                  <button type="button" className="btn sm primary" onClick={() => merge(i, dupOf[i])}>
                    <span className="pair" aria-hidden="true"><i style={{ background: c.hex }} /><i style={{ background: p.palette[dupOf[i]].hex }} /></span>
                    {t('รวมเป็นสีเดียว', 'Merge')}
                  </button>
                  <button type="button" className="link-btn" onClick={() => setApart((s) => new Set(s).add(pairKey(c, p.palette[dupOf[i]])))}>{t('แยกไว้', 'Keep apart')}</button>
                </div>
              </div>
            )}
            {editing === i && (
              <div className="palette-edit">
                <label>{t('สี', 'Color')}<input type="color" value={c.hex} onChange={(e) => { update(i, { hex: e.target.value }); if (hasNoCode(c)) hint(c.id, true); }} /></label>
                <label>{t('ชื่อสี', 'Color name')}<input value={c.name} onChange={(e) => update(i, { name: e.target.value })} /></label>
                <div className="row2">
                  <label>{t('ยี่ห้อ', 'Brand')}<input value={c.brand} onChange={(e) => update(i, { brand: e.target.value })} placeholder="DMC, Anchor…" /></label>
                  <label>{t('รหัสสี', 'Code')}<input value={c.code} onChange={(e) => update(i, { code: e.target.value })} /></label>
                </div>
                <label>{t('สัญลักษณ์ในแผนผัง', 'Chart symbol')}
                  <select value={c.symbol} onChange={(e) => update(i, { symbol: e.target.value })}>
                    {SYMBOLS.map((s) => (
                      <option key={s} value={s} disabled={s !== c.symbol && p.palette.some((o) => o.symbol === s)}>{s}</option>
                    ))}
                  </select>
                </label>
                {p.palette.length > 1 && (
                  <label>{t('รวมเข้ากับสีอื่น', 'Merge into another colour')}
                    <select value="" onChange={(e) => { if (e.target.value !== '') askMerge(i, +e.target.value); }}>
                      <option value="">{t('เลือกสีที่จะรวมด้วย…', 'Choose a colour…')}</option>
                      {p.palette.map((o, j) => j !== i && (
                        <option key={o.id} value={j}>{o.symbol} {threadLabel(o)}{o.code ? ` · ${o.name}` : ''}</option>
                      ))}
                    </select>
                  </label>
                )}
                <TypedCodeFix color={c} onApply={(d) => toDmc(i, d)} />
                {hasNoCode(c) && <DmcHint color={c} onApply={(d) => toDmc(i, d)} />}
                <button className="btn danger sm" onClick={() => remove(i)}><Icon name="trash" size={15} /> {t('ลบสีนี้', 'Delete color')}</button>
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="palette-add">
        <button className="btn sm" onClick={() => setLib(!lib)}><Icon name="palette" size={15} /> {t('เลือกจากด้าย DMC', 'Pick DMC thread')}</button>
        <ColorAdd onPick={(hex) => {
          const made = add({ hex, name: t('สีกำหนดเอง ', 'Custom ') + hex });
          if (made) hint(made.id, true);
        }} />
      </div>
      {lib && (
        <div className="lib">
          <div className="probe">
            <label className="probe-pick" title={t('เลือกสีที่ต้องการ แล้วระบบจะหาด้าย DMC ที่ใกล้ที่สุด', 'Pick any color and we’ll find the closest DMC threads')}>
              <input type="color" value={probe} onChange={(e) => setProbe(e.target.value)} />
            </label>
            <div className="probe-body">
              <b>{t('หาด้ายที่ใกล้สีนี้', 'Find threads close to this color')}</b>
              <div className="probe-list">
                {probeMatches.map((d) => (
                  <button key={d.code} className="lib-chip" title={t(`DMC ${d.code} ${d.name} · ต่างกัน ΔE ${d.dE.toFixed(1)}`, `DMC ${d.code} ${d.name} · difference ΔE ${d.dE.toFixed(1)}`)}
                    onClick={() => add({ hex: d.hex, name: d.name, code: d.code, brand: 'DMC' })}>
                    <span style={{ background: d.hex }} />{d.code}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <input className="lib-search" placeholder={t('ค้นหารหัสหรือชื่อสี เช่น 310, red, rose', 'Search code or name, e.g. 310, red, rose')} value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="fam-row">
            {FAMILIES.map((f) => (
              <button key={f.id} className={'chip sm' + (family === f.id ? ' on' : '')} onClick={() => setFamily(f.id)}>{f.label}</button>
            ))}
          </div>
          <div className="lib-grid">
            {filtered.map((d) => (
              <button key={d.code} className={'lib-chip' + (inPalette.has(d.code) ? ' have' : '') + (stash.has(d.code) ? ' own' : '')}
                title={`DMC ${d.code} ${d.name}` + (stash.has(d.code) ? t(' · มีแล้ว', ' · you have it') : '')}
                onClick={() => add({ hex: d.hex, name: d.name, code: d.code, brand: 'DMC' })}>
                <span style={{ background: d.hex }} />
                {d.code}
              </button>
            ))}
            {!filtered.length && <p className="muted">{t('ไม่พบสีที่ค้นหา', 'No matching colors')}</p>}
          </div>
          <p className="hint">{t(<>แสดง {filtered.length} จาก {DMC_SORTED.length} สี · ขีดเส้นใต้ = มีในจานสีแล้ว{stash.size > 0 && <> · จุดเขียว = มีด้ายนี้แล้ว</>} · สีบนจอเป็นค่าประมาณ ควรเทียบกับการ์ดสีจริงก่อนซื้อด้าย</>, <>Showing {filtered.length} of {DMC_SORTED.length} colors · underlined = already in palette{stash.size > 0 && <> · green dot = you have this thread</>} · screen colors are approximate, so check a real color card before buying thread</>)}</p>
        </div>
      )}
    </div>
  );
}
