import { useEffect, useMemo, useRef, useState } from 'react';
import type { Pattern } from '../types';
import { renderWallpaper, type WallpaperOpts } from '../lib/render';
import { downloadBlob, safeFilename } from '../lib/share';
import { Icon } from './Icon';
import { t } from '../lib/i18n';

interface Props {
  pattern: Pattern;
  onClose: () => void;
}

/** screen sizes in pixels: a wallpaper this size fills the screen without being cropped much */
const PHONES = [
  { id: 'iphone', label: 'iPhone', w: 1179, h: 2556 },
  { id: 'android', label: 'Android', w: 1080, h: 2400 },
] as const;

const BACKGROUNDS = [
  { hex: '#f4efe6', name: () => t('ครีม', 'Cream') },
  { hex: '#ffffff', name: () => t('ขาว', 'White') },
  { hex: '#f6dfe3', name: () => t('ชมพูอ่อน', 'Soft pink') },
  { hex: '#dfe8dc', name: () => t('เขียวอ่อน', 'Sage') },
  { hex: '#1f2a44', name: () => t('กรมท่า', 'Navy') },
  { hex: '#111317', name: () => t('ดำ', 'Black') },
];

/** the last choices, remembered on this device: {phone, style, background, clockSpace} */
const KEY = 'sbs:wallpaper';

type Choices = Omit<WallpaperOpts, 'width' | 'height'> & { phone: (typeof PHONES)[number]['id'] };

/** "Phone wallpaper": the pattern on a phone-screen-sized image, as X stitches or as colour squares. */
export function WallpaperDialog({ pattern, onClose }: Props) {
  const [o, setO] = useState<Choices>(() => {
    const base: Choices = { phone: 'iphone', style: 'stitch', background: BACKGROUNDS[0].hex, clockSpace: true };
    try { return { ...base, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return base; }
  });
  const set = (patch: Partial<Choices>) => setO((cur) => {
    const next = { ...cur, ...patch };
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* remembered for this visit only */ }
    return next;
  });
  const phone = PHONES.find((x) => x.id === o.phone) ?? PHONES[0];
  const out = useMemo(() => renderWallpaper(pattern, { ...o, width: phone.w, height: phone.h }), [pattern, o, phone]);
  const holder = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { holder.current?.replaceChildren(out.canvas); }, [out]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  const fname = `${safeFilename(pattern.name)}-wallpaper.png`;
  const toBlob = () => new Promise<Blob>((res, rej) => out.canvas.toBlob((b) => (b ? res(b) : rej(new Error('PNG failed'))), 'image/png'));
  const asFile = (b: Blob) => new File([b], fname, { type: 'image/png' });
  // phones: the share sheet has "Save image", which puts it in Photos (a download lands in Files instead)
  const canShareFiles = useMemo(() => {
    try { return typeof navigator.canShare === 'function' && navigator.canShare({ files: [asFile(new Blob([], { type: 'image/png' }))] }); } catch { return false; }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (how: 'share' | 'download') => {
    setBusy(true);
    try {
      const b = await toBlob();
      if (how === 'share') await navigator.share({ files: [asFile(b)], title: pattern.name }).catch(() => {});
      else downloadBlob(b, fname);
    } finally {
      setBusy(false);
    }
  };
  const now = new Date();
  const clock = `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}`;
  const dark = o.background === '#1f2a44' || o.background === '#111317';

  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal wallpaper" role="dialog" aria-label={t('ภาพหน้าจอมือถือ', 'Phone wallpaper')}>
        <header className="modal-head">
          <h3><Icon name="phone" /> {t('ภาพหน้าจอมือถือ', 'Phone wallpaper')}</h3>
          <button className="icon-btn" onClick={onClose} title={t('ปิด (Esc)', 'Close (Esc)')}><Icon name="close" /></button>
        </header>
        <div className="wp-body">
          <div className={'wp-phone' + (dark ? ' dark' : '')} style={{ aspectRatio: `${phone.w} / ${phone.h}` }}>
            <div className="wp-screen" ref={holder} />
            {o.clockSpace && <div className="wp-clock" aria-hidden="true">{clock}</div>}
          </div>
          <div className="wp-opts">
            <div className="wp-field">
              <span className="wp-label">{t('แสดงฝีเข็มเป็น', 'Show stitches as')}</span>
              <div className="seg full" role="group" aria-label={t('แสดงฝีเข็มเป็น', 'Show stitches as')}>
                <button className={o.style === 'stitch' ? 'on' : ''} aria-pressed={o.style === 'stitch'} onClick={() => set({ style: 'stitch' })}>{t('แบบ X', 'X stitches')}</button>
                <button className={o.style === 'color' ? 'on' : ''} aria-pressed={o.style === 'color'} onClick={() => set({ style: 'color' })}>{t('สีเต็มช่อง', 'Colour squares')}</button>
              </div>
              <p className={'hint' + (o.style === 'stitch' && out.cell < 6 ? ' warn' : '')}>
                {o.style === 'stitch'
                  ? out.cell < 6
                    ? t('ลายนี้ใหญ่เกินกว่าจะเห็นตัว X บนจอมือถือ จึงแสดงเป็นสีเต็มช่อง', 'This pattern is too big to show its X stitches on a phone screen, so it shows colour squares')
                    : t('ฝีเข็มเป็นตัว X บนผ้า เหมือนงานที่ปักเสร็จแล้ว', 'Each stitch is an X on the fabric, like the finished piece')
                  : t('แต่ละฝีเข็มเป็นช่องสี วางบนพื้นหลังที่เลือก', 'Each stitch is a square of colour on the background you pick')}
              </p>
            </div>
            <div className="wp-field">
              <span className="wp-label">{t('สีพื้นหลัง', 'Background')}</span>
              <div className="wp-swatches" role="group" aria-label={t('สีพื้นหลัง', 'Background')}>
                {BACKGROUNDS.map((b) => (
                  <button key={b.hex} className={'wp-swatch' + (o.background === b.hex ? ' on' : '')} style={{ background: b.hex }}
                    aria-pressed={o.background === b.hex} title={b.name()} aria-label={b.name()} onClick={() => set({ background: b.hex })} />
                ))}
              </div>
            </div>
            <div className="wp-field">
              <span className="wp-label">{t('ขนาดจอ', 'Screen')}</span>
              <div className="seg full" role="group" aria-label={t('ขนาดจอ', 'Screen')}>
                {PHONES.map((x) => (
                  <button key={x.id} className={o.phone === x.id ? 'on' : ''} aria-pressed={o.phone === x.id} onClick={() => set({ phone: x.id })}>{x.label}</button>
                ))}
              </div>
            </div>
            <label className="check wp-check">
              <input type="checkbox" checked={o.clockSpace} onChange={(e) => set({ clockSpace: e.target.checked })} />
              <span>{t('เว้นที่ให้นาฬิกาด้านบน', 'Leave room for the clock at the top')}</span>
            </label>
            <p className="hint">{t(`ภาพขนาด ${phone.w} × ${phone.h} px · บันทึกรูปลงมือถือ แล้วตั้งเป็นภาพพื้นหลังในการตั้งค่า`, `${phone.w} × ${phone.h} px · Save it to your phone, then set it as your wallpaper in Settings`)}</p>
          </div>
        </div>
        <footer className="modal-foot">
          <div className="spacer" />
          {canShareFiles && (
            <button className="btn" onClick={() => save('share')} disabled={busy}><Icon name="share" size={16} /> {t('บันทึกรูป / แชร์…', 'Save image / share…')}</button>
          )}
          <button className="btn primary" onClick={() => save('download')} disabled={busy}><Icon name="download" size={16} /> {t('ดาวน์โหลด PNG', 'Download PNG')}</button>
        </footer>
      </div>
    </div>
  );
}
