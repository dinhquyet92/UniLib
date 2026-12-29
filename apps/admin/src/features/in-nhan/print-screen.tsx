'use client';
import { EmptyState, Notice } from '@unilib/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Field } from '../../components/field';
import { code128Width, encodable } from '../../lib/nhan/code128';
import { explain, sendTo } from '../../lib/send';
import { Sheets } from './label-sheet';
import css from './in-nhan.module.css';
import { barcodeWidthMm, type LabelKind, MIN_MODULE_MM, paginate, TEMPLATES, templateOf } from './templates';
import type { CardLabel, ItemLabel, Label } from './types';

export interface Option { readonly id: string; readonly label: string }
interface Props {
  readonly kind: LabelKind;
  readonly canItem: boolean;
  readonly canCard: boolean;
  readonly libraries: readonly Option[];
  readonly sessions: readonly Option[];
  readonly school: string;
  /** Mã bản in chuyển từ trang biểu ghi. */
  readonly ids: readonly string[];
  readonly sessionId: string | null;
}
type ItemSource = 'ids' | 'shelf' | 'barcodes' | 'session';
type CardSource = 'search' | 'unit';
interface Loaded { labels: Label[]; missing: string[]; webBase: string | null }

const STORE = 'unilib.in-nhan';
interface Saved { item?: string; card?: string; x?: number; y?: number; start?: number }
const read = (): Saved => {
  try { return JSON.parse(localStorage.getItem(STORE) ?? '{}') as Saved; } catch { return {}; }
};
const num = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
};

export function PrintScreen(props: Props) {
  const [kind, setKind] = useState<LabelKind>(props.kind);
  const [source, setSource] = useState<ItemSource | CardSource>(props.ids.length ? 'ids' : props.sessionId ? 'session' : kind === 'card' ? 'search' : 'shelf');
  const [form, setForm] = useState({ libraryId: props.libraries[0]?.id ?? '', shelf: '', callFrom: '', callTo: '', barcodes: '', sessionId: props.sessionId ?? props.sessions[0]?.id ?? '', q: '', orgUnit: '' });
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Saved>({});
  const [ready, setReady] = useState(false);
  const [margin, setMargin] = useState(false);
  const [zoom, setZoom] = useState(0.6);

  useEffect(() => { setSaved(read()); setReady(true); }, []);
  const update = (change: Saved) => {
    const next = { ...saved, ...change };
    setSaved(next);
    try { localStorage.setItem(STORE, JSON.stringify(next)); } catch { /* ghi không được (chế độ riêng tư): vẫn dùng trong phiên */ }
  };

  const template = templateOf(kind === 'card' ? saved.card : saved.item, kind);
  const offset = { x: num(saved.x, -10, 10, 0), y: num(saved.y, -10, 10, 0) };
  const start = num(saved.start, 1, 1000, 1);

  const load = useCallback(async (from: ItemSource | CardSource, nextKind: LabelKind) => {
    const query = new URLSearchParams();
    if (nextKind === 'item') {
      if (from === 'ids') query.set('ids', props.ids.join(','));
      else if (from === 'barcodes') query.set('barcodes', form.barcodes);
      else if (from === 'session') query.set('sessionId', form.sessionId);
      else {
        query.set('libraryId', form.libraryId);
        for (const name of ['shelf', 'callFrom', 'callTo'] as const) if (form[name].trim()) query.set(name, form[name].trim());
      }
    } else if (from === 'unit') query.set('orgUnit', form.orgUnit.trim());
    else query.set('q', form.q.trim());
    setBusy(true);
    setProblem('');
    const sent = await sendTo<{ labels?: ItemLabel[]; cards?: CardLabel[]; missing?: string[]; webBase?: string | null }>('in-nhan', 'GET', `${nextKind === 'card' ? 'cards' : 'items'}?${query}`);
    setBusy(false);
    if (!sent.ok) {
      setLoaded(null);
      setProblem(sent.problem.status === 403 ? 'Bạn chưa được cấp vai trò cho việc này.' : sent.problem.code === 'too_many' ? `${sent.problem.message} Thu hẹp theo kệ hoặc khoảng số gọi.` : explain(sent.problem));
      return;
    }
    setLoaded({ labels: sent.data.labels ?? sent.data.cards ?? [], missing: sent.data.missing ?? [], webBase: sent.data.webBase ?? null });
  }, [form, props.ids]);

  // Từ trang biểu ghi hay trang kiểm kê sang: lấy luôn, khỏi bấm thêm.
  useEffect(() => {
    if (props.ids.length) void load('ids', 'item');
    else if (props.sessionId) void load('session', 'item');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const switchKind = (next: LabelKind) => {
    setKind(next);
    setLoaded(null);
    setProblem('');
    setMargin(false);
    setSource(next === 'card' ? 'search' : 'shelf');
  };

  const { printable, skipped } = useMemo(() => {
    const all = loaded?.labels ?? [];
    const key = (label: Label) => ('code' in label ? label.code : label.barcode);
    return { printable: all.filter((label) => encodable(key(label))), skipped: all.filter((label) => !encodable(key(label))).map(key) };
  }, [loaded]);
  const pages = useMemo(() => paginate<Label>(template, printable, start), [template, printable, start]);
  const thin = useMemo(() => {
    const widest = Math.max(0, ...printable.map((label) => code128Width('code' in label ? label.code : label.barcode)));
    const usable = barcodeWidthMm(template);
    return widest > 0 && usable / (widest + 8) < MIN_MODULE_MM;
  }, [printable, template]);
  const empty = printable.length === 0;
  const context = { template, offset, webBase: loaded?.webBase ?? null, school: props.school };

  return (
    <>
      <style>{`@page { size: ${template.page.w}mm ${template.page.h}mm; margin: 0; }`}</style>
      <div className={`${css.controls} ${css.screen}`}>
        {props.canItem && props.canCard && (
          <div className={css.row} role="group" aria-label="Loại in">
            <button type="button" className={kind === 'item' ? 'main' : undefined} aria-pressed={kind === 'item'} onClick={() => switchKind('item')}>Nhãn bản in</button>
            <button type="button" className={kind === 'card' ? 'main' : undefined} aria-pressed={kind === 'card'} onClick={() => switchKind('card')}>Thẻ bạn đọc</button>
          </div>
        )}

        <form className={css.source} onSubmit={(event) => { event.preventDefault(); void load(source, kind); }}>
          <fieldset>
            <legend>Chọn gì để in</legend>
            {(kind === 'item'
              ? ([...(props.ids.length ? [['ids', `Các bản đã chọn ở biểu ghi (${props.ids.length})`]] : []), ['shelf', 'Theo kệ và số gọi'], ['barcodes', 'Dán danh sách mã vạch'], ...(props.sessions.length || props.sessionId ? [['session', 'Theo đợt kiểm kê']] : [])] as const)
              : ([['search', 'Tìm bạn đọc'], ['unit', 'Theo khoa']] as const)
            ).map(([value, label]) => (
              <label key={value}><input type="radio" name="nguon" checked={source === value} onChange={() => setSource(value as ItemSource | CardSource)} /> {label}</label>
            ))}
          </fieldset>
          {source === 'shelf' && (
            <div className={css.row}>
              <Field id="nhan-co-so" label="Cơ sở">
                {(aria) => <select {...aria} value={form.libraryId} onChange={(e) => setForm({ ...form, libraryId: e.target.value })}>{props.libraries.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select>}
              </Field>
              <Field id="nhan-ke" label="Kệ">{(aria) => <input {...aria} value={form.shelf} maxLength={100} onChange={(e) => setForm({ ...form, shelf: e.target.value })} />}</Field>
              <Field id="nhan-tu" label="Số gọi từ">{(aria) => <input {...aria} value={form.callFrom} maxLength={100} onChange={(e) => setForm({ ...form, callFrom: e.target.value })} />}</Field>
              <Field id="nhan-den" label="đến">{(aria) => <input {...aria} value={form.callTo} maxLength={100} onChange={(e) => setForm({ ...form, callTo: e.target.value })} />}</Field>
            </div>
          )}
          {source === 'barcodes' && (
            <Field id="nhan-ma-vach" label="Mã vạch, mỗi dòng một bản" hint="Tối đa 500 mã.">
              {(aria) => <textarea {...aria} className={css.codes} rows={5} spellCheck={false} value={form.barcodes} onChange={(e) => setForm({ ...form, barcodes: e.target.value })} />}
            </Field>
          )}
          {source === 'session' && (
            <Field id="nhan-dot" label="Đợt kiểm kê" hint="In nhãn mới cho các cuốn đã quét trong đợt.">
              {(aria) => (
                <select {...aria} value={form.sessionId} onChange={(e) => setForm({ ...form, sessionId: e.target.value })}>
                  {props.sessionId && !props.sessions.some(({ id }) => id === props.sessionId) && <option value={props.sessionId}>Đợt đã chọn</option>}
                  {props.sessions.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              )}
            </Field>
          )}
          {source === 'search' && <Field id="nhan-tim" label="Tên hoặc mã bạn đọc" hint="Từ 2 ký tự.">{(aria) => <input {...aria} value={form.q} maxLength={100} autoComplete="off" onChange={(e) => setForm({ ...form, q: e.target.value })} />}</Field>}
          {source === 'unit' && <Field id="nhan-khoa" label="Mã khoa" hint="Mọi bạn đọc đang có quan hệ với khoa này.">{(aria) => <input {...aria} value={form.orgUnit} maxLength={50} autoComplete="off" onChange={(e) => setForm({ ...form, orgUnit: e.target.value })} />}</Field>}
          <div className={css.row}><button type="submit" className="main" disabled={busy}>{busy ? 'Đang lấy…' : 'Lấy danh sách'}</button></div>
        </form>

        {problem && <Notice tone="bad">{problem}</Notice>}
        {loaded && loaded.missing.length > 0 && <Notice tone="warn">Không có trong kho (hoặc ngoài cơ sở của bạn): {loaded.missing.join(', ')}.</Notice>}
        {skipped.length > 0 && <Notice tone="warn">Mã chứa ký tự Code 128 không mã hoá được (chữ có dấu), nên bỏ qua {skipped.length}: {skipped.slice(0, 20).join(', ')}{skipped.length > 20 && '…'}</Notice>}
        {thin && <Notice tone="warn">Mã vạch dài, vạch sẽ rất mảnh ở mẫu này, máy quét có thể không đọc được. Chọn mẫu rộng hơn hoặc rút ngắn mã.</Notice>}

        {ready && (
          <div className={css.row}>
            <Field id="nhan-mau" label="Mẫu">
              {(aria) => (
                <select {...aria} value={template.id} onChange={(e) => update({ [kind]: e.target.value })}>
                  {TEMPLATES.filter((t) => t.kind === kind).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              )}
            </Field>
            {template.sheet === 'a4' && (
              <Field id="nhan-bat-dau" label="Bắt đầu ở ô số" hint={`Bỏ các ô đã dùng, 1 đến ${template.cols * template.rows}`}>
                {(aria) => <input {...aria} type="number" min={1} max={template.cols * template.rows} value={start} onChange={(e) => update({ start: num(e.target.value, 1, 1000, 1) })} />}
              </Field>
            )}
            <Field id="nhan-lech-x" label="Lệch ngang (mm)" hint="Dương: sang phải">{(aria) => <input {...aria} type="number" step={0.1} min={-10} max={10} value={offset.x} onChange={(e) => update({ x: num(e.target.value, -10, 10, 0) })} />}</Field>
            <Field id="nhan-lech-y" label="Lệch dọc (mm)" hint="Dương: xuống dưới">{(aria) => <input {...aria} type="number" step={0.1} min={-10} max={10} value={offset.y} onChange={(e) => update({ y: num(e.target.value, -10, 10, 0) })} />}</Field>
            <Field id="nhan-zoom" label="Xem trước">
              {(aria) => (
                <select {...aria} value={zoom} onChange={(e) => setZoom(Number(e.target.value))}>
                  {[0.4, 0.6, 0.8, 1, 1.5].map((value) => <option key={value} value={value}>{Math.round(value * 100)}%</option>)}
                </select>
              )}
            </Field>
          </div>
        )}
        <div className={css.row}>
          <button type="button" className="main" disabled={empty && !margin} onClick={() => window.print()}>{margin ? 'In trang thử lề' : `In ${printable.length ? `${printable.length} ${kind === 'card' ? 'thẻ' : 'nhãn'}` : ''}`.trim()}</button>
          <button type="button" aria-pressed={margin} onClick={() => setMargin(!margin)}>{margin ? 'Quay lại xem nhãn' : 'Trang thử lề'}</button>
        </div>
        <p className={css.status} role="status">
          {margin ? 'Trang thử lề: chỉ có viền ô đầu và ô cuối. In ra, đặt lên tờ nhãn rồi soi dưới đèn; lệch thì chỉnh "Lệch ngang/dọc". In ở tỷ lệ 100%, không "vừa trang".'
            : `${printable.length.toLocaleString('vi')} ${kind === 'card' ? 'thẻ' : 'nhãn'}, ${pages.length} trang.`}
        </p>
      </div>

      {!margin && empty ? (
        <EmptyState title="Chưa chọn gì để in">Chọn nguồn ở trên rồi bấm "Lấy danh sách". Có thể mở màn hình này từ nút "In nhãn" ở trang biểu ghi.</EmptyState>
      ) : (
        <div className={css.preview} style={{ '--zoom': zoom } as React.CSSProperties}>
          <Sheets context={context} pages={pages} mode={margin ? 'margin' : 'labels'} />
        </div>
      )}
    </>
  );
}
