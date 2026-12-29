'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { sendTo } from '../../lib/send';
import { type Library, LOAN_TYPES, MEDIUM, type Subscription, todayVn, type VendorLite } from './types';
import { Result, useAction } from './use-action';

interface Journal { readonly id: string; readonly title: string; readonly issn: string | null }

/** Số nguyên từ ô nhập; ô trống là null, chữ lạ là NaN để API báo lỗi đúng ô. */
const num = (value: string) => (value.trim() === '' ? null : /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN);
const money = (value: string) => (value.trim() === '' ? null : /^[\d.\s]+$/.test(value.trim()) ? Number(value.replace(/\D/g, '')) : Number.NaN);

/**
 * Thêm hay sửa một đăng ký (docs/dac-ta/serials-bo-sung.md, mục 4.1). Thêm thì chọn biểu ghi tạp chí có sẵn bằng ô tìm;
 * muốn biểu ghi mới thì lập ở màn hình biên mục rồi quay lại.
 */
export function SubscriptionForm({ libraries, vendors, current }: { libraries: readonly Library[]; vendors: readonly VendorLite[]; current?: Subscription }) {
  const router = useRouter();
  const { busy, problem, errors, run, setProblem } = useAction();
  const [journal, setJournal] = useState<Journal | null>(null);
  const [term, setTerm] = useState('');
  const [found, setFound] = useState<readonly Journal[] | null>(null);
  const [f, setF] = useState({
    libraryId: current?.libraryId ?? libraries[0]?.id ?? '',
    vendorId: current?.vendorId ?? '',
    medium: current?.medium ?? 'print',
    startsOn: current?.startsOn ?? todayVn(),
    endsOn: current?.endsOn ?? '',
    status: current?.status === 'paused' ? 'paused' : 'active',
    callNumber: current?.callNumber ?? '',
    loanType: current?.loanType ?? 'reference',
    loanAfterDays: current?.loanAfterDays ? String(current.loanAfterDays) : '',
    createItem: current?.createItem ?? true,
    barcodePrefix: current?.barcodePrefix ?? '',
    graceDays: String(current?.graceDays ?? 7),
    claimAfterDays: String(current?.claimAfterDays ?? 21),
    maxClaims: String(current?.maxClaims ?? 3),
    url: current?.url ?? '',
    price: current?.price ? String(current.price) : '',
  });
  const set = <K extends keyof typeof f>(key: K, value: (typeof f)[K]) => setF((old) => ({ ...old, [key]: value }));

  const search = async () => {
    setFound(null);
    const reply = await sendTo<{ journals: Journal[] }>('tap-chi', 'GET', `journals?q=${encodeURIComponent(term)}`);
    if (reply.ok) setFound(reply.data.journals);
    else setProblem('Không tìm được. Thử lại sau ít phút.');
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = {
      ...(current ? { status: f.status } : { instanceId: journal?.id ?? '' }),
      libraryId: f.libraryId, vendorId: f.vendorId || null, medium: f.medium, startsOn: f.startsOn, endsOn: f.endsOn || null,
      callNumber: f.callNumber || null, loanType: f.loanType, loanAfterDays: num(f.loanAfterDays), createItem: f.createItem,
      barcodePrefix: f.barcodePrefix || null, graceDays: num(f.graceDays), claimAfterDays: num(f.claimAfterDays), maxClaims: num(f.maxClaims),
      url: f.url || null, price: money(f.price),
    };
    await run<{ id: string }>(current ? 'PUT' : 'POST', current ? `subscriptions/${current.id}` : 'subscriptions', body, current ? 'Đã lưu đăng ký.' : 'Đã thêm đăng ký.', (data) => {
      if (!current) router.push(`/tap-chi/${data.id}`);
    });
  };
  const e: Record<string, string | undefined> = { ...errors, journal: errors.instanceId };

  return (
    <form onSubmit={submit} noValidate aria-label={current ? 'Sửa đăng ký' : 'Thêm đăng ký'}>
      {!current && (
        <section className="panel" aria-labelledby="tc-bieu-ghi">
          <h2 id="tc-bieu-ghi">Biểu ghi tạp chí</h2>
          <div className="grid">
            <Field id="tc-tim" label="Tìm theo nhan đề hoặc ISSN" error={e.journal}>
              {(aria) => (
                <input {...aria} value={term} onChange={(ev) => setTerm(ev.target.value)} autoComplete="off"
                  onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.preventDefault(); void search(); } }} />
              )}
            </Field>
          </div>
          <button type="button" onClick={search} disabled={!term.trim()}>Tìm</button>
          {found && found.length === 0 && (
            <p className="empty">Không có biểu ghi tạp chí nào khớp. Lập biểu ghi mới ở <a href="/bien-muc/moi">màn hình biên mục</a> (chọn loại “Tạp chí”) rồi quay lại đây.</p>
          )}
          {found && found.length > 0 && (
            <fieldset>
              <legend>Chọn một biểu ghi</legend>
              {found.map((item) => (
                <label key={item.id} style={{ display: 'block' }}>
                  <input type="radio" name="tap-chi" checked={journal?.id === item.id} onChange={() => setJournal(item)} /> {item.title}{item.issn ? `, ISSN ${item.issn}` : ''}
                </label>
              ))}
            </fieldset>
          )}
          {journal && <p role="status" className="good">Đã chọn: {journal.title}</p>}
        </section>
      )}
      <section className="panel" aria-labelledby="tc-chung">
        <h2 id="tc-chung">Đăng ký</h2>
        <div className="grid">
          <Field id="tc-coso" label="Cơ sở nhận số" error={e.libraryId}>
            {(aria) => <select {...aria} value={f.libraryId} onChange={(ev) => set('libraryId', ev.target.value)}>{libraries.map((l) => <option key={l.id} value={l.id}>{l.name.vi}</option>)}</select>}
          </Field>
          <Field id="tc-ncc" label="Nhà cung cấp" error={e.vendorId} hint={vendors.length === 0 ? 'Chưa có nhà cung cấp nào; có thể chọn sau.' : undefined}>
            {(aria) => (
              <select {...aria} value={f.vendorId} onChange={(ev) => set('vendorId', ev.target.value)}>
                <option value="">Chưa chọn</option>
                {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            )}
          </Field>
          <Field id="tc-loai" label="Loại" error={e.medium}>
            {(aria) => <select {...aria} value={f.medium} onChange={(ev) => set('medium', ev.target.value as typeof f.medium)}>{Object.entries(MEDIUM).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
          </Field>
          <Field id="tc-tu" label="Từ ngày" error={e.startsOn}>
            {(aria) => <input {...aria} type="date" value={f.startsOn} onChange={(ev) => set('startsOn', ev.target.value)} />}
          </Field>
          <Field id="tc-den" label="Đến ngày (để trống nếu chưa hết hạn)" error={e.endsOn}>
            {(aria) => <input {...aria} type="date" value={f.endsOn} onChange={(ev) => set('endsOn', ev.target.value)} />}
          </Field>
          <Field id="tc-gia" label="Giá cả năm (đồng)" error={e.price}>
            {(aria) => <input {...aria} inputMode="numeric" value={f.price} onChange={(ev) => set('price', ev.target.value)} autoComplete="off" />}
          </Field>
          <Field id="tc-url" label="Địa chỉ bản điện tử" error={e.url}>
            {(aria) => <input {...aria} value={f.url} onChange={(ev) => set('url', ev.target.value)} autoComplete="off" />}
          </Field>
          {current && (
            <Field id="tc-tt" label="Trạng thái" error={e.status}>
              {(aria) => (
                <select {...aria} value={f.status} onChange={(ev) => set('status', ev.target.value as typeof f.status)}>
                  <option value="active">Đang hoạt động</option><option value="paused">Tạm dừng</option>
                </select>
              )}
            </Field>
          )}
        </div>
      </section>
      <section className="panel" aria-labelledby="tc-nhan">
        <h2 id="tc-nhan">Nhận số và đòi số</h2>
        <div className="grid">
          <Field id="tc-gay" label="Số gáy" error={e.callNumber}>
            {(aria) => <input {...aria} value={f.callNumber} onChange={(ev) => set('callNumber', ev.target.value)} autoComplete="off" />}
          </Field>
          <Field id="tc-mv" label="Tiền tố mã vạch" error={e.barcodePrefix} hint="Mã vạch gợi ý khi nhận số: tiền tố, gạch ngang, số thứ tự.">
            {(aria) => <input {...aria} value={f.barcodePrefix} onChange={(ev) => set('barcodePrefix', ev.target.value)} autoComplete="off" />}
          </Field>
          <Field id="tc-muon" label="Loại mượn của số mới" error={e.loanType}>
            {(aria) => <select {...aria} value={f.loanType} onChange={(ev) => set('loanType', ev.target.value as typeof f.loanType)}>{Object.entries(LOAN_TYPES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
          </Field>
          <Field id="tc-sau" label="Cho mượn sau (ngày)" error={e.loanAfterDays} hint="Để trống: số cũ không tự chuyển sang mượn được.">
            {(aria) => <input {...aria} inputMode="numeric" value={f.loanAfterDays} onChange={(ev) => set('loanAfterDays', ev.target.value)} autoComplete="off" />}
          </Field>
          <Field id="tc-cho" label="Chờ trước khi tính là chậm (ngày)" error={e.graceDays}>
            {(aria) => <input {...aria} inputMode="numeric" value={f.graceDays} onChange={(ev) => set('graceDays', ev.target.value)} autoComplete="off" />}
          </Field>
          <Field id="tc-doi" label="Đợi trả lời sau mỗi lần đòi (ngày)" error={e.claimAfterDays}>
            {(aria) => <input {...aria} inputMode="numeric" value={f.claimAfterDays} onChange={(ev) => set('claimAfterDays', ev.target.value)} autoComplete="off" />}
          </Field>
          <Field id="tc-lan" label="Số lần đòi tối đa" error={e.maxClaims}>
            {(aria) => <input {...aria} inputMode="numeric" value={f.maxClaims} onChange={(ev) => set('maxClaims', ev.target.value)} autoComplete="off" />}
          </Field>
        </div>
        <label><input type="checkbox" checked={f.createItem} onChange={(ev) => set('createItem', ev.target.checked)} /> Tạo bản in khi nhận số (bỏ chọn với tạp chí chỉ có bản điện tử)</label>
      </section>
      <Result problem={problem} done="" />
      <button type="submit" className="main" disabled={busy || (!current && !journal)}>{current ? 'Lưu đăng ký' : 'Thêm đăng ký'}</button>
    </form>
  );
}
