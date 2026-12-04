import { useEffect, useMemo, useRef, useState } from 'react';
import type { Pattern, ThreadColor } from '../types';
import { DEFAULT_IMPORT, convertImage, loadSourceImage, type ImportOpts, type ImportResult, type SourceImage } from '../lib/imageImport';
import { contrastText } from '../lib/threads';
import { Thumb } from './Thumb';
import { Icon } from './Icon';
import { t } from '../lib/i18n';
import { DefaultTag, FieldHead } from './DefaultTag';
import { ownsThread, useStash } from '../lib/stash';
import { changesSince, type SourcePhoto } from '../lib/sourcePhoto';

interface Props {
  pattern: Pattern;
  initialFile?: File | null;
  /** the photo this pattern was made from (kept on this device): opens with it and its settings */
  photo?: SourcePhoto | null;
  /** `source`: the photo and settings used, so the pattern can be made again from them later */
  onApply: (cells: number[], palette: ThreadColor[], summary: string, source: { blob: Blob; opts: ImportOpts }) => void;
  onClose: () => void;
  /** "change the grid size" link: closes this and opens Size and model */
  onResize?: () => void;
}

export function ImageImportDialog({ pattern, initialFile, photo, onApply, onClose, onResize }: Props) {
  const [src, setSrc] = useState<SourceImage | null>(null);
  /** the image file in use (kept with the pattern on apply) */
  const [blob, setBlob] = useState<Blob | null>(null);
  /** showing the pattern's own photo, with the settings it was made with */
  const [fromSaved, setFromSaved] = useState(false);
  const [srcUrl, setSrcUrl] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [opts, setOpts] = useState<ImportOpts>(DEFAULT_IMPORT);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  /** options area has more content below the fold (phones: the whole body scrolls) */
  const [more, setMore] = useState(false);
  const [atTop, setAtTop] = useState(true);
  // phones: secondary sections start folded so the important ones fit; desktop shows everything as before
  const [isPhone] = useState(() => window.matchMedia('(max-width: 900px)').matches);
  const { codes: stash } = useStash();
  const stashMode = opts.paletteMode === 'stash';
  /** what actually goes into convertImage: the owned codes are added in 'stash' mode */
  const convOpts = useMemo<ImportOpts>(() => (stashMode ? { ...opts, stash: [...stash], stashExtra: opts.stashExtra ?? 0 } : opts), [opts, stashMode, stash]);
  const set = (patch: Partial<ImportOpts>) => setOpts((o) => ({ ...o, ...patch }));
  const reset = <K extends keyof ImportOpts>(k: K, v: ImportOpts[K] = DEFAULT_IMPORT[k]) => () => set({ [k]: v } as Partial<ImportOpts>);

  // "skip background" is switched on per image when a plain or transparent background is found
  const autoSkip = !!src && (!!src.bg || src.hasAlpha);
  const bgChanged = (!!src?.bg && opts.skipBackground !== autoSkip) || opts.bgTolerance !== DEFAULT_IMPORT.bgTolerance || opts.cleanup !== DEFAULT_IMPORT.cleanup;
  const dither = opts.dither ?? 0;
  const photoChanged = !!opts.denoise || dither > 0;
  const applyChanged = opts.keepExisting !== DEFAULT_IMPORT.keepExisting || opts.pruneUnused !== DEFAULT_IMPORT.pruneUnused;

  const open = async (f: Blob, saved?: ImportOpts) => {
    setErr('');
    setBusy(true);
    try {
      const s = await loadSourceImage(f);
      setSrc((old) => { old?.bitmap.close(); return s; });
      setSrcUrl((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(f); });
      setBlob(f);
      setFromSaved(!!saved);
      // the pattern's own photo comes back with the settings it was made with (but never on top of what's there)
      setOpts((o) => (saved ? { ...DEFAULT_IMPORT, ...saved, keepExisting: false }
        : { ...o, skipBackground: !!s.bg || s.hasAlpha, offsetX: 0, offsetY: 0, scale: 1 }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (initialFile) open(initialFile);
    else if (photo) open(photo.blob, photo.opts);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // what applying would replace: edits made since the photo was last converted, or a hand-made design
  const loss = useMemo(() => {
    if (opts.keepExisting) return null;
    const stitched = pattern.cells.filter((c, i) => c >= 0 && pattern.mask[i] === '2').length;
    if (!stitched) return null;
    const edits = photo ? changesSince(photo, pattern) : null;
    const done = pattern.progress?.done.split('').filter((c) => c === '1').length ?? 0;
    if (photo && edits === 0 && !done) return null;
    return { stitched, edits: photo ? edits : undefined, done };
  }, [opts.keepExisting, pattern, photo]);
  useEffect(() => () => { if (srcUrl) URL.revokeObjectURL(srcUrl); }, [srcUrl]);

  // live preview (debounced)
  useEffect(() => {
    if (!src) return;
    const t = setTimeout(() => setResult(convertImage(src, pattern, convOpts)), 90);
    return () => clearTimeout(t);
  }, [src, convOpts, pattern]);

  // edge fade + "more options" cue while there is more to scroll to
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const check = () => {
      setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 8);
      setAtTop(el.scrollTop < 24);
    };
    check();
    el.addEventListener('scroll', check, { passive: true });
    const ro = new ResizeObserver(check);
    ro.observe(el);
    [...el.children].forEach((c) => ro.observe(c));
    return () => { el.removeEventListener('scroll', check); ro.disconnect(); };
  }, [src]);
  const scrollMore = () => bodyRef.current?.scrollBy({ top: bodyRef.current.clientHeight * 0.7, behavior: 'smooth' });

  // Escape closes, paste replaces the image
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const paste = (e: ClipboardEvent) => {
      const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
      if (f) { e.preventDefault(); open(f); }
    };
    window.addEventListener('keydown', key);
    window.addEventListener('paste', paste);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('paste', paste); };
  }, [onClose]); // eslint-disable-line react-hooks/exhaustive-deps

  const preview = useMemo(() => (result ? { ...pattern, cells: result.cells, palette: result.palette } : pattern), [result, pattern]);
  const used = useMemo(() => {
    if (!result) return [];
    const counts = new Map<number, number>();
    result.cells.forEach((v, i) => { if (v >= 0 && pattern.mask[i] === '2') counts.set(v, (counts.get(v) ?? 0) + 1); });
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([i, n]) => ({ t: result.palette[i], n }));
  }, [result, pattern.mask]);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
    if (f) open(f);
  };

  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={'modal import' + (src && more ? ' more-below' : '')} role="dialog" aria-label={t('แปลงรูปภาพเป็นลายปัก', 'Image to pattern')}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={() => setDragOver(false)} onDrop={onDrop}>
        <header className="modal-head">
          <h3><Icon name="image" /> {t('แปลงรูปภาพเป็นลายปัก', 'Image to pattern')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('ปิด (Esc)', 'Close (Esc)')}><Icon name="close" /></button>
        </header>
        <input ref={fileRef} type="file" accept="image/*" hidden
          onChange={(e) => { const f = e.target.files?.[0]; if (f) open(f); e.target.value = ''; }} />

        {!src ? (
          <button className={'drop-zone' + (dragOver ? ' over' : '')} onClick={() => fileRef.current?.click()}>
            <Icon name="upload" size={36} />
            <b>{busy ? t('กำลังเปิดรูป…', 'Opening image…') : t('เลือกรูป ลากมาวาง หรือกด Ctrl/⌘+V เพื่อวางรูป', 'Choose an image, drag it here, or paste with Ctrl/⌘+V')}</b>
            <span>{t('PNG / JPG / WebP · รูปพื้นหลังโปร่งใสหรือพื้นสีเรียบ ภาพการ์ตูน โลโก้ ให้ผลดีที่สุด', 'PNG / JPG / WebP · works best with transparent or plain backgrounds, cartoons and logos')}</span>
            {err && <span className="error">{err}</span>}
          </button>
        ) : (
          <div className="modal-body" ref={bodyRef}>
            <div className="import-controls">
              <div className="src-row">
                <img src={srcUrl} alt={t('รูปต้นฉบับ', 'Original image')} className="src-img" />
                <div>
                  {fromSaved && <small className="src-saved"><Icon name="check" size={13} /> {t('รูปที่ใช้สร้างลายนี้ · ตั้งค่าเดิม', 'The photo this pattern was made from · same settings')}</small>}
                  <small className="muted">{src.width}×{src.height} px</small>
                  <button className="btn sm" onClick={() => fileRef.current?.click()}><Icon name="upload" size={14} /> {t('เปลี่ยนรูป', 'Change image')}</button>
                </div>
              </div>

              <section className="imp-sec">
                <h4 className="imp-sec-title">{t('สีด้าย', 'Thread colors')}</h4>
                <label><FieldHead label={<>{t('จำนวนสีสูงสุด:', 'Max colors:')} <b>{opts.colors}</b></>}>
                  {opts.paletteMode !== 'current' && <DefaultTag value={opts.colors} def={DEFAULT_IMPORT.colors} onReset={reset('colors')} />}
                </FieldHead>
                  <input type="range" min={2} max={24} value={opts.colors} disabled={opts.paletteMode === 'current'}
                    onChange={(e) => set({ colors: +e.target.value })} />
                </label>
                <label><FieldHead label={t('เลือกสีด้ายจาก', 'Thread colors from')}><DefaultTag value={opts.paletteMode} def={DEFAULT_IMPORT.paletteMode} onReset={reset('paletteMode')} /></FieldHead>
                  <div className="seg full seg-grid">
                    {([['dmc', t('ด้าย DMC', 'DMC threads')], ['stash', t('ด้ายที่ฉันมี', 'My threads')], ['exact', t('สีตามรูป', 'Image colors')], ['current', t('จานสีปัจจุบัน', 'Current palette')]] as const).map(([v, l]) => (
                      <button key={v} className={opts.paletteMode === v ? 'on' : ''} onClick={() => set({ paletteMode: v })}>{l}</button>
                    ))}
                  </div>
                </label>
                <p className="hint">
                  {opts.paletteMode === 'dmc' && t('จับคู่กับด้าย DMC ที่ใกล้ที่สุด พร้อมรหัสสำหรับซื้อด้าย', 'Matches the closest DMC threads, with codes for buying')}
                  {opts.paletteMode === 'exact' && t('ใช้สีเฉลี่ยจากรูปตรงๆ (ต้องหาด้ายสีใกล้เคียงเอง)', 'Uses the image’s colors as they are (you find matching threads yourself)')}
                  {stashMode && stash.size > 0 && t(`ใช้เฉพาะด้าย ${stash.size} สีที่คุณมี`, `Uses only the ${stash.size} ${stash.size === 1 ? 'thread' : 'threads'} you own`)}
                  {opts.paletteMode === 'current' && t(`ใช้เฉพาะ ${pattern.palette.length} สีที่มีในจานสีตอนนี้`, `Uses only the ${pattern.palette.length} ${pattern.palette.length === 1 ? 'color' : 'colors'} in your current palette`)}
                </p>
                {stashMode && stash.size === 0 && (
                  <p className="stash-hint">
                    {t('ยังไม่ได้บันทึกด้ายที่คุณมี ตอนนี้จึงใช้ด้าย DMC ทั้งหมดไปก่อน', 'You haven’t recorded any threads yet, so all DMC threads are used for now.')}{' '}
                    <a href="#/threads">{t('เพิ่มด้ายที่คุณมีก่อน', 'Add the threads you own first')} →</a>
                  </p>
                )}
                {stashMode && stash.size > 0 && (
                  <div className="stash-extra" role="group" aria-label={t('จำนวนด้ายใหม่ที่ยอมให้ซื้อเพิ่ม', 'New threads allowed')}><FieldHead label={<>{t('ให้เพิ่มด้ายใหม่ที่ต้องซื้อได้:', 'Allow new threads to buy:')} <b>{t(`ไม่เกิน ${opts.stashExtra ?? 0} สี`, `up to ${opts.stashExtra ?? 0}`)}</b></>}>
                    <DefaultTag value={opts.stashExtra ?? 0} def={0} onReset={() => set({ stashExtra: 0 })} />
                  </FieldHead>
                    <div className="seg full">
                      {[0, 1, 2, 3].map((n) => (
                        <button key={n} type="button" className={(opts.stashExtra ?? 0) === n ? 'on' : ''} onClick={() => set({ stashExtra: n })}>{n}</button>
                      ))}
                    </div>
                  </div>
                )}
                {stashMode && stash.size > 0 && !!result?.poorMatches && (
                  <p className="stash-warn" role="status">
                    {t(`มี ${result.poorMatches} สีในรูปที่ไม่มีด้ายใกล้เคียงในด้ายของคุณ`, `${result.poorMatches} image ${result.poorMatches === 1 ? 'color has' : 'colors have'} no close match in your threads.`)}{' '}
                    {(opts.stashExtra ?? 0) < 3
                      ? t('ลองให้เพิ่มด้ายใหม่ได้ 1–2 สี เพื่อให้สีใกล้รูปมากขึ้น', 'Try allowing 1–2 new threads for closer colors.')
                      : t('สีในลายอาจต่างจากรูปบ้าง', 'Some colors may differ from the image.')}
                  </p>
                )}
              </section>

              <section className="imp-sec">
                <h4 className="imp-sec-title">{t('ขนาดและตำแหน่ง', 'Size and position')}</h4>
                <label><FieldHead label={<>{t('ขนาดรูป:', 'Image size:')} <b>{Math.round(opts.scale * 100)}%</b></>}><DefaultTag value={opts.scale} def={DEFAULT_IMPORT.scale} onReset={reset('scale')} /></FieldHead>
                  <input type="range" min={0.3} max={2} step={0.05} value={opts.scale} onChange={(e) => set({ scale: +e.target.value })} />
                </label>
                <p className="hint">
                  {t(`ขนาดรูปในตาราง ${pattern.cols} × ${pattern.rows} ช่อง`, `Picture size inside the ${pattern.cols} × ${pattern.rows} grid`)}
                  {onResize && <>{' · '}<button type="button" className="link-btn inline" onClick={onResize}>{t('อยากได้ลายใหญ่หรือเล็กลง? เปลี่ยนขนาดตาราง', 'Want a bigger or smaller pattern? Change the grid size')}</button></>}
                </p>
                <div className="row2">
                  <label><FieldHead label={t('เลื่อนซ้าย-ขวา', 'Move left-right')}><DefaultTag value={opts.offsetX} def={DEFAULT_IMPORT.offsetX} reason={t('กึ่งกลาง', 'centered')} onReset={reset('offsetX')} /></FieldHead>
                    <input type="range" min={-0.5} max={0.5} step={0.01} value={opts.offsetX} onChange={(e) => set({ offsetX: +e.target.value })} />
                  </label>
                  <label><FieldHead label={t('เลื่อนขึ้น-ลง', 'Move up-down')}><DefaultTag value={opts.offsetY} def={DEFAULT_IMPORT.offsetY} reason={t('กึ่งกลาง', 'centered')} onReset={reset('offsetY')} /></FieldHead>
                    <input type="range" min={-0.5} max={0.5} step={0.01} value={opts.offsetY} onChange={(e) => set({ offsetY: +e.target.value })} />
                  </label>
                </div>
                <label className="check">
                  <input type="checkbox" checked={opts.autoCrop} onChange={(e) => set({ autoCrop: e.target.checked })} />
                  <FieldHead label={t(<>ตัดขอบว่างรอบรูปออก <small>(ให้ลายเต็มพื้นที่)</small></>, <>Trim empty edges <small>(fill the whole area)</small></>)}>
                    <DefaultTag value={opts.autoCrop} def={DEFAULT_IMPORT.autoCrop} onReset={reset('autoCrop')} />
                  </FieldHead>
                </label>
              </section>

              <details className="imp-sec fold" open={!isPhone || photoChanged}>
                <summary className="imp-sec-title">
                  {t('รูปถ่าย: แสงเงาและเม็ดสี', 'Photos: shading and grain')}
                  {photoChanged && <small className="imp-sec-note">{t('ปรับแล้ว', 'Changed')}</small>}
                </summary>
                <label className="check">
                  <input type="checkbox" checked={!!opts.denoise} onChange={(e) => set({ denoise: e.target.checked })} />
                  <FieldHead label={t(<>ลดเม็ดสีรบกวนในรูปถ่าย <small>(ขอบยังคม)</small></>, <>Smooth out photo grain <small>(edges stay sharp)</small></>)}>
                    <DefaultTag value={!!opts.denoise} def={false} onReset={() => set({ denoise: false })} />
                  </FieldHead>
                </label>
                <label><FieldHead label={<>{t('ไล่แสงเงาให้นุ่ม (กระจายจุดสี):', 'Soft shading (mix thread dots):')} <b>{dither ? `${Math.round(dither * 100)}%` : t('ปิด', 'off')}</b></>}>
                  <DefaultTag value={dither} def={0} onReset={() => set({ dither: 0 })} />
                </FieldHead>
                  <input type="range" min={0} max={1} step={0.05} value={dither} onChange={(e) => set({ dither: +e.target.value })} />
                </label>
                <p className="hint">
                  {dither > 0
                    ? t('ด้ายสีใกล้กันจะสลับกันเป็นจุดๆ ให้แสงเงาไล่นุ่มขึ้น แต่ต้องเปลี่ยนด้ายบ่อยขึ้น ปักยากขึ้น ระหว่างนี้จะไม่ลดจุดเศษ', 'Neighbouring threads alternate in dots so light and shade blend more smoothly, but you change thread more often, so it takes longer to stitch. Stray stitches aren’t tidied while this is on.')
                    : t('เหมาะกับรูปถ่ายที่มีแสงเงา เช่น หน้าคน ท้องฟ้า ส่วนการ์ตูนหรือโลโก้ไม่ต้องใช้', 'For photos with light and shade, like faces or skies. Cartoons and logos don’t need it.')}
                </p>
              </details>

              <details className="imp-sec fold" open={!isPhone}>
                <summary className="imp-sec-title">
                  {t('พื้นหลังและความเรียบร้อย', 'Background and cleanup')}
                  {bgChanged && <small className="imp-sec-note">{t('ปรับแล้ว', 'Changed')}</small>}
                </summary>
                <label className="check">
                  <input type="checkbox" checked={opts.skipBackground} disabled={!src.bg}
                    onChange={(e) => set({ skipBackground: e.target.checked })} />
                  <FieldHead label={<>{t('ไม่ปักพื้นหลัง', 'Skip the background')}
                    {src.bgHex ? <i className="bg-swatch" style={{ background: src.bgHex }} role="img" title={t(`สีพื้นหลังที่พบ ${src.bgHex}`, `Background colour found: ${src.bgHex}`)} aria-label={t(`สีพื้นหลังที่พบ ${src.bgHex}`, `Background colour found: ${src.bgHex}`)} /> : <small>{t(` (ไม่พบพื้นสีเรียบ${src.hasAlpha ? ' · ใช้ความโปร่งใสแทน' : ''})`, ` (no plain background found${src.hasAlpha ? ' · using transparency instead' : ''})`)}</small>}</>}>
                    {src.bg && <DefaultTag kind="suggested" value={opts.skipBackground} def={autoSkip}
                      reason={t('พบพื้นหลังสีเรียบในรูปนี้', 'this image has a plain background')} onReset={reset('skipBackground', autoSkip)} />}
                  </FieldHead>
                </label>
                {src.bg && opts.skipBackground && (
                  <label><FieldHead label={t('ความไวในการตัดพื้นหลัง', 'Background removal sensitivity')}><DefaultTag value={opts.bgTolerance} def={DEFAULT_IMPORT.bgTolerance} onReset={reset('bgTolerance')} /></FieldHead>
                    <input type="range" min={3} max={45} value={opts.bgTolerance} onChange={(e) => set({ bgTolerance: +e.target.value })} />
                  </label>
                )}
                <label className="check">
                  <input type="checkbox" checked={opts.cleanup} disabled={dither > 0} onChange={(e) => set({ cleanup: e.target.checked })} />
                  <FieldHead label={t('ลดจุดเศษ ให้ปักง่ายขึ้น', 'Tidy up stray stitches')}><DefaultTag value={opts.cleanup} def={DEFAULT_IMPORT.cleanup} onReset={reset('cleanup')} /></FieldHead>
                </label>
              </details>

              <details className="imp-sec fold" open={!isPhone}>
                <summary className="imp-sec-title">
                  {t('เมื่อนำไปใช้กับลาย', 'When applying to the pattern')}
                  {applyChanged && <small className="imp-sec-note">{t('ปรับแล้ว', 'Changed')}</small>}
                </summary>
                <label className="check">
                  <input type="checkbox" checked={!opts.keepExisting} onChange={(e) => set({ keepExisting: !e.target.checked })} />
                  <FieldHead label={t(<>ล้างลายเดิมก่อน <small>(ไม่ติ๊ก = เติมเฉพาะช่องที่ยังว่าง)</small></>, <>Clear the current pattern first <small>(unticked = fill empty cells only)</small></>)}>
                    <DefaultTag value={opts.keepExisting} def={DEFAULT_IMPORT.keepExisting} onReset={reset('keepExisting')} />
                  </FieldHead>
                </label>
                <label className="check">
                  <input type="checkbox" checked={opts.pruneUnused} onChange={(e) => set({ pruneUnused: e.target.checked })} />
                  <FieldHead label={t('ลบสีที่ไม่ได้ใช้ออกจากจานสี', 'Remove unused colors from the palette')}><DefaultTag value={opts.pruneUnused} def={DEFAULT_IMPORT.pruneUnused} onReset={reset('pruneUnused')} /></FieldHead>
                </label>
              </details>
            </div>

            <div className="import-preview">
              <div className="import-canvas"><Thumb pattern={preview} max={440} view="stitch" /></div>
              {result && (
                <>
                  <p className="muted">{t(<>{result.colorsUsed} สี · {result.stitched.toLocaleString()} ฝีเข็ม · ตาราง {pattern.cols}×{pattern.rows}</>, <>{result.colorsUsed} {result.colorsUsed === 1 ? 'color' : 'colors'} · {result.stitched.toLocaleString()} {result.stitched === 1 ? 'stitch' : 'stitches'} · grid {pattern.cols}×{pattern.rows}</>)}</p>
                  <div className="chips">
                    {used.map(({ t: tc, n }) => {
                      const buy = stashMode && stash.size > 0 && !ownsThread(stash, tc);
                      return (
                        <span key={tc.id} className={'sym-chip' + (buy ? ' to-buy' : '')}
                          title={t(`${n} ฝีเข็ม`, `${n} ${n === 1 ? 'stitch' : 'stitches'}`) + (buy ? t(' · ต้องซื้อ', ' · to buy') : '')}>
                          <span className="sym sm" style={{ background: tc.hex, color: contrastText(tc.hex) }}>{tc.symbol}</span>
                          {tc.code || tc.hex}
                          {buy && <small>{t('ต้องซื้อ', 'buy')}</small>}
                        </span>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        <footer className="modal-foot">
          {src && more && atTop && (
            <button type="button" className="more-cue" onClick={scrollMore}>{t('มีตัวเลือกเพิ่มเติมด้านล่าง', 'More options below')} ↓</button>
          )}
          {src && loss ? (
            <span className="imp-loss" role="status">
              <Icon name="info" size={15} />
              <span>
                {loss.edits === undefined
                  ? t(`ลายเดิม ${loss.stitched.toLocaleString()} ฝีเข็มจะถูกแทนที่`, `The current ${loss.stitched.toLocaleString()} stitches will be replaced`)
                  : loss.edits === null
                    ? t('งานที่แก้ไว้หลังแปลงจากรูปจะถูกแทนที่', 'What you changed since the photo was converted will be replaced')
                    : loss.edits > 0 && t(`งานที่แก้ไว้หลังแปลงจากรูป ${loss.edits.toLocaleString()} ช่องจะถูกแทนที่`, `${loss.edits.toLocaleString()} cells you changed since the conversion will be replaced`)}
                {loss.done > 0 && <>{(loss.edits === undefined || loss.edits !== 0) && ' · '}{t('ช่องที่ติ๊กว่าปักแล้วอาจถูกล้าง', 'stitched marks may be cleared')}</>}
                {' · '}{t('กดเลิกทำได้', 'you can undo')}
              </span>
            </span>
          ) : (
            <span className="hint hide-xs">{t('ปรับรายละเอียดต่อได้ด้วยเครื่องมือวาด และกดเลิกทำ (Ctrl/⌘+Z) ได้หากไม่ชอบ', 'Refine it with the drawing tools afterwards, or undo (Ctrl/⌘+Z) if you don’t like it')}</span>
          )}
          <div className="spacer" />
          <button className="btn ghost" onClick={onClose}>{t('ยกเลิก', 'Cancel')}</button>
          <button className="btn primary" disabled={!result || !result.stitched}
            onClick={() => result && blob && onApply(result.cells, result.palette, t(`นำเข้ารูปแล้ว: ${result.colorsUsed} สี, ${result.stitched.toLocaleString()} ฝีเข็ม`, `Image imported: ${result.colorsUsed} ${result.colorsUsed === 1 ? 'color' : 'colors'}, ${result.stitched.toLocaleString()} ${result.stitched === 1 ? 'stitch' : 'stitches'}`), { blob, opts: convOpts })}>
            <Icon name="check" size={16} /> {t('ใช้ลายนี้', 'Use pattern')}
          </button>
        </footer>
      </div>
    </div>
  );
}
