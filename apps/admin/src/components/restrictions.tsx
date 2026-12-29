'use client';

import { type FormEvent, useState } from 'react';
import { when } from '../lib/cataloging';
import { day, type Kind, KINDS, type Restriction, RESTRICTION_STATES, type RestrictionList, type Tab, TABS } from '../lib/restrictions';
import { explain, type Problem, sendTo } from '../lib/send';
import { Field } from './field';

interface Draft { instance: string; kind: Kind; basis: string; documentRef: string; reviewOn: string }
const empty: Draft = { instance: '', kind: 'fulltext', basis: '', documentRef: '', reviewOn: '' };
type Mode = { readonly kind: 'create' } | { readonly kind: 'decide' | 'change' | 'lift'; readonly row: Restriction };
const CREATE: Mode = { kind: 'create' };
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;

/** Hàng chờ và danh sách hạn chế; một biểu mẫu dùng chung cho đặt mới, quyết đề nghị, sửa và đề nghị gỡ. */
export function RestrictionsEditor({ initial, initialTab, manager }: { initial: RestrictionList; initialTab: Tab; manager: boolean }) {
  const [view, setView] = useState(initial);
  const [tab, setTab] = useState(initialTab);
  const [mode, setMode] = useState<Mode>(CREATE);
  const [draft, setDraft] = useState(empty);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const errors = problem?.fields ?? {};
  const set = (change: Partial<Draft>) => setDraft({ ...draft, ...change });

  function open(next: Mode) {
    setMode(next);
    setProblem(null);
    setNote('');
    setDraft(next.kind === 'create' ? empty : {
      instance: next.row.instanceId, kind: next.row.kind, basis: next.row.basis, documentRef: next.row.documentRef ?? '', reviewOn: next.row.reviewOn ?? '',
    });
    if (next.kind !== 'create') document.getElementById('hc-bieu-mau')?.focus();
  }

  async function run(method: 'POST' | 'PUT', path: string, body: object, shown: Tab, done: string) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setMessage('');
    const sent = await sendTo<RestrictionList>('han-che', method, path, body);
    setBusy(false);
    if (!sent.ok) return setProblem(sent.problem);
    setView(sent.data);
    setTab(shown);
    window.history.replaceState(null, '', shown === 'pending' ? '/luan-van/han-che' : `/luan-van/han-che?muc=${shown}`);
    open(CREATE);
    setMessage(done);
  }
  const fields = { kind: draft.kind, basis: draft.basis, documentRef: draft.documentRef, reviewOn: draft.reviewOn };

  function submit(event: FormEvent) {
    event.preventDefault();
    if (mode.kind === 'create') {
      const instanceId = UUID.exec(draft.instance)?.[0] ?? draft.instance;
      return void run('POST', 'new', { ...fields, instanceId }, 'active', 'Đã đặt hạn chế và đóng quyền đọc.');
    }
    const { row } = mode;
    if (mode.kind === 'decide') return void run('POST', `${row.id}/decision`, { ...fields, decision: 'approve', note, version: row.version }, 'pending', 'Đã đặt hạn chế và đóng quyền đọc.');
    if (mode.kind === 'change') return void run('PUT', row.id, { ...fields, version: row.version }, 'active', 'Đã sửa hạn chế.');
    void run('POST', `${row.id}/lift-request`, { reason: note, version: row.version }, 'active', 'Đã ghi đề nghị gỡ. Cần một người khác có cùng vai trò duyệt.');
  }
  const decline = (row: Restriction) => run('POST', `${row.id}/decision`, { decision: 'decline', note, version: row.version }, 'pending', 'Đã từ chối đề nghị hạn chế.');
  const lift = (row: Restriction, decision: 'approve' | 'decline') => run('POST', `${row.id}/lift`, { decision, version: row.version }, 'active',
    decision === 'approve' ? 'Đã gỡ hạn chế. Quyền đọc vẫn đóng, muốn mở phải đặt lại quyền đọc.' : 'Đã giữ hạn chế.');

  async function preview(row: Restriction) {
    setBusy(true);
    setProblem(null);
    const sent = await sendTo<{ urls: Record<string, string> }>('luan-van', 'POST', `${row.submissionId}/preview`, {});
    setBusy(false);
    if (!sent.ok) return setProblem(sent.problem);
    const [url] = Object.values(sent.data.urls);
    if (url) window.location.assign(url);
    else setMessage('Bản nộp này chưa có tệp nào.');
  }

  const title = mode.kind === 'create' ? 'Đặt hạn chế cho một biểu ghi'
    : `${{ decide: 'Quyết đề nghị', change: 'Sửa hạn chế', lift: 'Đề nghị gỡ hạn chế' }[mode.kind]}: ${mode.row.title}`;
  return (
    <>
      {view.counts.overdue > 0 && (
        <p className="alert" role="status">Có {view.counts.overdue} hạn chế đã đến ngày xét lại. Tài liệu vẫn đóng cho tới khi có người xử lý.</p>
      )}
      <ul className="filters" aria-label="Lọc hạn chế">
        {(Object.keys(TABS) as Tab[]).map((value) => (
          <li key={value}>
            <a href={value === 'pending' ? '/luan-van/han-che' : `/luan-van/han-che?muc=${value}`} aria-current={value === tab ? 'true' : undefined}>
              {TABS[value]} ({view.counts[value]})
            </a>
          </li>
        ))}
      </ul>
      <p role="status" className="good">{message}</p>
      {view.restrictions.length === 0 ? <p className="empty">Không có mục nào.</p> : (
        <ul className="records">
          {view.restrictions.map((row) => (
            <li key={row.id}>
              <div>
                <h2>{manager && row.submissionId ? <a href={`/luan-van/${row.submissionId}`}>{row.title}</a> : row.title}</h2>
                <p>{KINDS[row.kind].label}{row.documentRef && ` · Văn bản: ${row.documentRef}`}{row.reviewOn && ` · Xét lại ngày ${day(row.reviewOn)}`}</p>
                <p style={{ whiteSpace: 'pre-wrap' }}>Căn cứ: {row.basis}</p>
                <p className="muted">
                  {[`${row.requestedBy} ${row.stopped ? 'ngừng phát' : 'đề nghị'} ${when(row.requestedAt)}`, row.confirmedBy && `${row.confirmedBy} xác nhận`,
                    row.decidedBy && row.decidedAt && !row.stopped && `${row.decidedBy} quyết ${when(row.decidedAt)}`,
                    row.liftRequestedBy && `${row.liftRequestedBy} đề nghị gỡ`,
                    row.liftedBy && row.liftedAt && `${row.liftedBy} duyệt gỡ ${when(row.liftedAt)}`].filter(Boolean).join(' · ')}
                </p>
                {row.decisionNote && <p style={{ whiteSpace: 'pre-wrap' }}>Ghi chú: {row.decisionNote}</p>}
                {row.liftReason && <p style={{ whiteSpace: 'pre-wrap' }}>Lý do gỡ: {row.liftReason}</p>}
                <div className="row-buttons">
                  {row.can.decide && <button type="button" disabled={busy} aria-label={`Quyết đề nghị ${row.title}`} onClick={() => open({ kind: 'decide', row })}>Quyết đề nghị</button>}
                  {row.can.change && <button type="button" disabled={busy} aria-label={`Sửa hạn chế ${row.title}`} onClick={() => open({ kind: 'change', row })}>Sửa</button>}
                  {row.can.requestLift && <button type="button" disabled={busy} aria-label={`Đề nghị gỡ ${row.title}`} onClick={() => open({ kind: 'lift', row })}>Đề nghị gỡ</button>}
                  {row.can.lift && <button type="button" disabled={busy} aria-label={`Duyệt gỡ ${row.title}`} onClick={() => void lift(row, 'approve')}>Duyệt gỡ</button>}
                  {row.liftRequestedBy && row.state === 'active' && (
                    <button type="button" disabled={busy || !row.can.lift} aria-label={`Giữ hạn chế ${row.title}`} onClick={() => void lift(row, 'decline')}>Giữ hạn chế</button>
                  )}
                  {row.submissionId && row.state === 'active' && (
                    <button type="button" disabled={busy} aria-label={`Đọc thử ${row.title}`} onClick={() => void preview(row)}>Đọc thử</button>
                  )}
                </div>
                {row.liftRequestedBy && row.state === 'active' && !row.can.lift && <p className="hint">Bạn đã đề nghị gỡ, cần người khác duyệt.</p>}
              </div>
              <div className="record-side">
                <span className={`tag ${row.state === 'active' ? 'error' : row.state === 'confirmed' ? 'staff' : ''}`}>{RESTRICTION_STATES[row.state]}</span>
                {row.overdue && <span className="tag staff">Đến ngày xét lại</span>}
              </div>
            </li>
          ))}
        </ul>
      )}

      <section className="panel tinted" aria-labelledby="hc-bieu-mau">
        <h2 id="hc-bieu-mau" tabIndex={-1}>{title}</h2>
        <form onSubmit={submit} noValidate>
          {mode.kind === 'lift' ? (
            <Field id="hc-ly-do" label="Lý do gỡ" error={errors.reason} hint="Người thứ hai có cùng vai trò sẽ duyệt. Gỡ xong quyền đọc vẫn đóng.">
              {(aria) => <textarea {...aria} rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}
            </Field>
          ) : (
            <>
              {mode.kind === 'create' && (
                <Field id="hc-bieu-ghi" label="Mã hoặc địa chỉ biểu ghi" error={errors.instanceId} hint="Dán địa chỉ trang biểu ghi trong biên mục hoặc trên cổng bạn đọc.">
                  {(aria) => <input {...aria} value={draft.instance} maxLength={500} autoComplete="off" onChange={(e) => set({ instance: e.target.value })} />}
                </Field>
              )}
              <fieldset className="choices">
                <legend>Mức hạn chế</legend>
                {(Object.keys(KINDS) as Kind[]).map((value) => (
                  <label key={value}>
                    <input type="radio" name="hc-muc" checked={draft.kind === value} onChange={() => set({ kind: value })} />
                    <span><strong>{KINDS[value].label}</strong><span>{KINDS[value].hint}</span></span>
                  </label>
                ))}
                {errors.kind && <p className="error">{errors.kind}</p>}
              </fieldset>
              <div className="grid">
                <div className="full">
                  <Field id="hc-can-cu" label="Căn cứ" error={errors.basis} hint="Vì sao chưa công bố được. Không chép nội dung bí mật vào đây.">
                    {(aria) => <textarea {...aria} rows={3} maxLength={2000} value={draft.basis} onChange={(e) => set({ basis: e.target.value })} />}
                  </Field>
                </div>
                <Field id="hc-van-ban" label="Số văn bản" error={errors.documentRef}>
                  {(aria) => <input {...aria} value={draft.documentRef} maxLength={200} autoComplete="off" onChange={(e) => set({ documentRef: e.target.value })} />}
                </Field>
                <Field id="hc-xet-lai" label="Ngày xét lại" error={errors.reviewOn} hint="Tới ngày này hệ thống chỉ nhắc, không tự mở.">
                  {(aria) => <input {...aria} type="date" min={view.today} value={draft.reviewOn} onChange={(e) => set({ reviewOn: e.target.value })} />}
                </Field>
                {mode.kind === 'decide' && (
                  <div className="full">
                    <Field id="hc-ghi-chu" label="Ghi chú cho người nộp" error={errors.note} hint="Bắt buộc khi từ chối.">
                      {(aria) => <textarea {...aria} rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}
                    </Field>
                  </div>
                )}
              </div>
            </>
          )}
          {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
          <div className="row-buttons">
            <button type="submit" className="main" disabled={busy}>{{ create: 'Đặt hạn chế', decide: 'Chấp nhận, đặt hạn chế', change: 'Lưu', lift: 'Gửi đề nghị gỡ' }[mode.kind]}</button>
            {mode.kind === 'decide' && <button type="button" disabled={busy} onClick={() => void decline(mode.row)}>Từ chối đề nghị</button>}
            {mode.kind !== 'create' && <button type="button" onClick={() => open(CREATE)}>Thôi</button>}
          </div>
        </form>
      </section>
    </>
  );
}
