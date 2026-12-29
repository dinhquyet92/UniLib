'use client';

import { type FormEvent, useState } from 'react';
import { when } from '../lib/cataloging';
import { EXCEPTION_KINDS, EXCEPTION_STATES, EXCEPTION_TABS, type ExceptionKind, type ExceptionList, type ExceptionTab, type LicenceException, type RecordDocuments } from '../lib/exceptions';
import { CHOICES, type Level } from '../lib/online';
import { day } from '../lib/restrictions';
import { explain, type Problem, sendTo } from '../lib/send';
import { Field, Options } from './field';

const PATH = '/ngoai-le-ban-quyen';
const LEVELS: Partial<Record<Level, string>> = {
  controlled_loan: CHOICES.loan.label, read_online: CHOICES.online.label, authenticated: CHOICES.download.label, open: CHOICES.open.label,
};
const linkOf = (tab: ExceptionTab) => (tab === 'pending' ? PATH : `${PATH}?muc=${tab}`);
type Mode = { readonly kind: 'decide' | 'revoke'; readonly row: LicenceException };

export function LicenceExceptions({ initial, initialTab, record, cataloger, propose }: {
  initial: ExceptionList; initialTab: ExceptionTab; record: RecordDocuments | null; cataloger: boolean; propose: boolean;
}) {
  const [view, setView] = useState(initial);
  const [tab, setTab] = useState(initialTab);
  const [mode, setMode] = useState<Mode | null>(null);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(method: 'POST' | 'PUT', path: string, body: object, shown: ExceptionTab, done: string): Promise<Problem | null> {
    if (busy) return null;
    setBusy(true);
    setProblem(null);
    setMessage('');
    const sent = await sendTo<ExceptionList>('ngoai-le-ban-quyen', method, path, body);
    setBusy(false);
    if (!sent.ok) return sent.problem;
    setView(sent.data);
    setTab(shown);
    window.history.replaceState(null, '', linkOf(shown));
    setMode(null);
    setNote('');
    setMessage(done);
    return null;
  }
  const act = async (row: LicenceException, decision: 'approve' | 'decline' | 'revoke') => setProblem(await (decision === 'revoke'
    ? run('POST', `${row.id}/revoke`, { reason: note, version: row.version }, 'approved', 'Đã thu hồi. Tài liệu nào mở nhờ căn cứ này đã đóng lại.')
    : run('POST', `${row.id}/decision`, { decision, note, version: row.version }, 'pending', decision === 'approve' ? 'Đã duyệt căn cứ. Muốn mở, người biên mục đặt quyền đọc cho tài liệu.' : 'Đã ghi là không duyệt.')));
  function open(next: Mode) {
    setMode(next);
    setNote('');
    setProblem(null);
  }

  return (
    <>
      <ul className="filters" aria-label="Lọc căn cứ">
        {(Object.keys(EXCEPTION_TABS) as ExceptionTab[]).map((value) => (
          <li key={value}><a href={linkOf(value)} aria-current={value === tab ? 'true' : undefined}>{EXCEPTION_TABS[value]} ({view.counts[value]})</a></li>
        ))}
      </ul>
      <p role="status" className="good">{message}</p>
      {tab === 'review' && <p className="notice">Các tài liệu này đang mở theo ngoại lệ bản quyền nhưng chưa có căn cứ đủ điều kiện, thường do khai từ trước. Hệ thống không tự đóng. Hãy khai căn cứ, đổi sang căn cứ khác, hoặc ngừng cho đọc.</p>}
      {(tab === 'review' ? view.review : view.exceptions).length === 0 ? <p className="empty">Không có mục nào.</p> : tab === 'review' ? (
        <ul className="records">
          {view.review.map((row) => (
            <li key={row.objectId}>
              <div>
                <h2>{cataloger ? <a href={`/bien-muc/${row.instanceId}`}>{row.title}</a> : row.title}</h2>
                <p>{[row.label, LEVELS[row.level as Level] ?? row.level, row.concurrentLimit && `tối đa ${row.concurrentLimit} người cùng lúc`, row.licenceName].filter(Boolean).join(' · ')}</p>
              </div>
              {propose && <div className="record-side"><a href={`${PATH}?bieu-ghi=${row.instanceId}`} aria-label={`Khai căn cứ cho ${row.title}`}>Khai căn cứ</a></div>}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="records">
          {view.exceptions.map((row) => (
            <li key={row.id}>
              <div>
                <h2>{cataloger ? <a href={`/bien-muc/${row.instanceId}`}>{row.title}</a> : row.title}</h2>
                <p>{[row.label, EXCEPTION_KINDS[row.kind].label, row.copies !== null && `${row.copies} bản nắm giữ`].filter(Boolean).join(' · ')}</p>
                {row.evidence && <p style={{ whiteSpace: 'pre-wrap' }}>Tra thị trường: {row.evidence}</p>}
                <p className="muted">
                  {[`${row.checkedBy} tra ngày ${day(row.checkedOn)}`, row.decidedBy && row.decidedAt && `${row.decidedBy} quyết ${when(row.decidedAt)}`,
                    row.revokedBy && row.revokedAt && `${row.revokedBy} thu hồi ${when(row.revokedAt)}`].filter(Boolean).join(' · ')}
                </p>
                {row.decisionNote && <p style={{ whiteSpace: 'pre-wrap' }}>Ghi chú: {row.decisionNote}</p>}
                {row.revokeReason && <p style={{ whiteSpace: 'pre-wrap' }}>Lý do thu hồi: {row.revokeReason}</p>}
                {mode?.row.id === row.id ? (
                  <>
                    <Field id="nl-ghi-chu" label={mode.kind === 'revoke' ? 'Lý do thu hồi' : 'Ghi chú (bắt buộc khi không duyệt)'} error={problem?.fields?.note ?? problem?.fields?.reason}>
                      {(aria) => <textarea {...aria} rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}
                    </Field>
                    {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
                    <div className="row-buttons">
                      {mode.kind === 'revoke' ? <button type="button" className="main" disabled={busy} onClick={() => void act(row, 'revoke')}>Thu hồi căn cứ</button> : (
                        <>
                          <button type="button" className="main" disabled={busy} onClick={() => void act(row, 'approve')}>Duyệt</button>
                          <button type="button" disabled={busy} onClick={() => void act(row, 'decline')}>Không duyệt</button>
                        </>
                      )}
                      <button type="button" onClick={() => setMode(null)}>Thôi</button>
                    </div>
                  </>
                ) : (row.can.decide || row.can.revoke) && (
                  <div className="row-buttons">
                    {row.can.decide && <button type="button" aria-label={`Quyết căn cứ của ${row.title}`} onClick={() => open({ kind: 'decide', row })}>Quyết</button>}
                    {row.can.revoke && <button type="button" aria-label={`Thu hồi căn cứ của ${row.title}`} onClick={() => open({ kind: 'revoke', row })}>Thu hồi</button>}
                  </div>
                )}
              </div>
              <div className="record-side"><span className={`tag ${row.state === 'approved' ? 'public' : row.state === 'proposed' ? 'staff' : ''}`}>{EXCEPTION_STATES[row.state]}</span></div>
            </li>
          ))}
        </ul>
      )}
      {propose && <Propose view={view} record={record} busy={busy} onSend={(body) => run('POST', 'new', body, 'pending', 'Đã khai căn cứ. Cần một người phụ trách bản quyền khác duyệt.')} />}
      <Kinds view={view} busy={busy} onSend={(kind, body) => run('PUT', `kinds/${kind}`, body, tab, 'Đã lưu loại ngoại lệ.')} />
    </>
  );
}

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;

function Propose({ view, record: initial, busy, onSend }: { view: ExceptionList; record: RecordDocuments | null; busy: boolean; onSend: (body: object) => Promise<Problem | null> }) {
  const [record, setRecord] = useState(initial);
  const [address, setAddress] = useState('');
  const first = { objectId: initial?.documents.length === 1 ? initial.documents[0]!.objectId : '', kind: '', checkedOn: '', evidence: '', copies: '', confirmed: false };
  const [values, setValues] = useState(first);
  const [problem, setProblem] = useState<Problem | null>(null);
  const errors = problem?.fields ?? {};
  const set = (change: Partial<typeof first>) => setValues({ ...values, ...change });
  const usable = view.kinds.filter(({ active }) => active);

  async function find(event: FormEvent) {
    event.preventDefault();
    const id = UUID.exec(address)?.[0];
    if (!id) return setProblem({ status: 422, fields: { instanceId: 'Hãy dán đúng mã hoặc địa chỉ biểu ghi' } });
    const sent = await sendTo<RecordDocuments>('ngoai-le-ban-quyen', 'GET', `records/${id}`);
    if (!sent.ok) return setProblem(sent.problem.status === 404 ? { status: 422, fields: { instanceId: 'Không tìm thấy biểu ghi này' } } : sent.problem);
    setProblem(null);
    setRecord(sent.data);
    set({ objectId: sent.data.documents.length === 1 ? sent.data.documents[0]!.objectId : '' });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    const failed = await onSend({ ...values, copies: values.kind !== 'library_network' ? null : /^\d+$/.test(values.copies.trim()) ? Number(values.copies) : 0 });
    setProblem(failed);
    if (failed) return;
    setValues({ ...first, objectId: '' });
    setRecord(null);
    setAddress('');
  }
  return (
    <section className="panel tinted" aria-labelledby="nl-khai">
      <h2 id="nl-khai">Khai căn cứ cho một tài liệu</h2>
      {usable.length === 0 ? <p className="muted">Pháp chế của trường chưa duyệt loại ngoại lệ nào, nên chưa khai được.</p> : !record ? (
        <form onSubmit={find} noValidate>
          <Field id="nl-bieu-ghi" label="Mã hoặc địa chỉ biểu ghi" error={errors.instanceId} hint="Dán địa chỉ trang biểu ghi trong biên mục hoặc trên cổng bạn đọc.">
            {(aria) => <input {...aria} value={address} maxLength={500} autoComplete="off" onChange={(e) => setAddress(e.target.value)} />}
          </Field>
          {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
          <button type="submit">Tìm biểu ghi</button>
        </form>
      ) : (
        <form onSubmit={submit} noValidate>
          <p><strong>{record.title}</strong></p>
          {record.documents.length === 0 && <p className="notice">Biểu ghi này chưa có tệp nào. Hãy tải tệp lên trong biên mục, để mức “Chưa cho ai đọc”, rồi quay lại đây.</p>}
          <Field id="nl-tai-lieu" label="Tài liệu" error={errors.objectId}>
            {(aria) => (
              <select {...aria} value={values.objectId} onChange={(e) => set({ objectId: e.target.value })}>
                <option value="">Chọn tài liệu</option>
                <Options from={Object.fromEntries(record.documents.map(({ objectId, label }) => [objectId, label]))} />
              </select>
            )}
          </Field>
          <fieldset className="choices">
            <legend>Loại ngoại lệ</legend>
            {usable.map(({ kind }) => (
              <label key={kind}>
                <input type="radio" name="nl-loai" checked={values.kind === kind} onChange={() => set({ kind })} />
                <span><strong>{EXCEPTION_KINDS[kind].label}</strong><span>{EXCEPTION_KINDS[kind].hint}</span></span>
              </label>
            ))}
            {errors.kind && <p className="error">{errors.kind}</p>}
          </fieldset>
          <div className="grid">
            {values.kind === 'library_network' && (
              <Field id="nl-so-ban" label="Số bản các thư viện nắm giữ" error={errors.copies} hint="Số người đọc cùng lúc không được quá số này.">
                {(aria) => <input {...aria} value={values.copies} inputMode="numeric" maxLength={6} autoComplete="off" onChange={(e) => set({ copies: e.target.value })} />}
              </Field>
            )}
            <Field id="nl-ngay" label="Ngày tra thị trường" error={errors.checkedOn}>
              {(aria) => <input {...aria} type="date" max={view.today} value={values.checkedOn} onChange={(e) => set({ checkedOn: e.target.value })} />}
            </Field>
            <div className="full">
              <Field id="nl-tra" label="Đã tra ở đâu, thấy gì" error={errors.evidence} hint="Bạn được ghi là người tra. Tác phẩm đã có bản số trên thị trường thì không áp dụng ngoại lệ.">
                {(aria) => <textarea {...aria} rows={3} maxLength={2000} value={values.evidence} onChange={(e) => set({ evidence: e.target.value })} />}
              </Field>
            </div>
          </div>
          <div className="checks">
            <label>
              <input type="checkbox" checked={values.confirmed} aria-describedby={errors.confirmed && 'nl-xac-nhan-loi'} onChange={(e) => set({ confirmed: e.target.checked })} />
              Tôi xác nhận: dùng phi thương mại, có ghi tác giả và nguồn, tác phẩm chưa có bản kỹ thuật số trên thị trường
            </label>
            {errors.confirmed && <p className="error" id="nl-xac-nhan-loi">{errors.confirmed}</p>}
          </div>
          {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
          <div className="row-buttons">
            <button type="submit" className="main" disabled={busy}>Khai căn cứ</button>
            <button type="button" onClick={() => { setRecord(null); setProblem(null); }}>Chọn biểu ghi khác</button>
          </div>
        </form>
      )}
    </section>
  );
}

function Kinds({ view, busy, onSend }: { view: ExceptionList; busy: boolean; onSend: (kind: ExceptionKind, body: object) => Promise<Problem | null> }) {
  return (
    <section className="panel" aria-labelledby="nl-loai">
      <h2 id="nl-loai">Loại ngoại lệ pháp chế đã duyệt</h2>
      <p className="muted">{view.officer ? 'Chỉ ghi khi đã có văn bản duyệt của pháp chế.' : 'Người có vai trò “Phụ trách bản quyền” ghi phần này.'}</p>
      <ul className="online">
        {view.kinds.map((row) => (
          <li key={`${row.kind}-${row.approvedAt}`}>
            <div className="online-head">
              <h3>{EXCEPTION_KINDS[row.kind].label}</h3>
              <span className={`tag ${row.active ? 'public' : ''}`}>{row.active ? 'Đang dùng' : row.documentRef ? 'Ngừng dùng' : 'Chưa duyệt'}</span>
            </div>
            <p className="muted">{EXCEPTION_KINDS[row.kind].hint}{row.documentRef && ` Văn bản: ${row.documentRef}.`}</p>
            {view.officer && <KindForm kind={row.kind} documentRef={row.documentRef ?? ''} active={row.active} busy={busy} onSend={onSend} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function KindForm({ kind, documentRef, active, busy, onSend }: { kind: ExceptionKind; documentRef: string; active: boolean; busy: boolean; onSend: (kind: ExceptionKind, body: object) => Promise<Problem | null> }) {
  const [value, setValue] = useState(documentRef);
  const [problem, setProblem] = useState<Problem | null>(null);
  const { label } = EXCEPTION_KINDS[kind];
  return (
    <form noValidate onSubmit={async (event) => { event.preventDefault(); setProblem(await onSend(kind, { documentRef: value, active: !active })); }}>
      <Field id={`nl-vb-${kind}`} label={`Số văn bản duyệt loại “${label}”`} error={problem?.fields?.documentRef}>
        {(aria) => <input {...aria} value={value} maxLength={200} autoComplete="off" onChange={(e) => setValue(e.target.value)} />}
      </Field>
      {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
      <button type="submit" disabled={busy} aria-label={`${active ? 'Ngừng dùng' : 'Cho dùng'} loại ${label}`}>{active ? 'Ngừng dùng' : 'Cho dùng'}</button>
    </form>
  );
}
