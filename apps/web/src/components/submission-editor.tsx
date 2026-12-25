'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  checkFile, explain, type Problem, send, sizeOf, STATES, type SubmissionMetadata, type SubmissionView, TONES, transfer, type Upload, when,
} from '../lib/submissions';

interface Draft {
  title: string; subtitle: string; language: 'vi' | 'en'; year: string; orgUnit: string; program: string;
  keywords: string; vi: string; en: string; advisorEmail: string;
}
const toDraft = (view: SubmissionView): Draft => ({
  title: view.metadata.title, subtitle: view.metadata.subtitle ?? '', language: view.metadata.language, year: view.metadata.year?.toString() ?? '',
  orgUnit: view.metadata.orgUnit ?? '', program: view.metadata.program ?? '', keywords: view.metadata.keywords.join('; '),
  vi: view.metadata.abstract.vi ?? '', en: view.metadata.abstract.en ?? '', advisorEmail: view.advisor?.email ?? '',
});
const toMetadata = (d: Draft): SubmissionMetadata => ({
  title: d.title, subtitle: d.subtitle || null, language: d.language, year: /^\d{4}$/.test(d.year.trim()) ? Number(d.year) : null,
  abstract: { vi: d.vi || null, en: d.en || null }, keywords: d.keywords.split(/[;\n]/).map((k) => k.trim()).filter(Boolean),
  orgUnit: d.orgUnit || null, program: d.program || null,
});
const BUSY_UPLOADS: Upload['state'][] = ['receiving', 'queued', 'scanning', 'storing'];

/** Người nộp soạn, tải tệp và nộp; giảng viên hướng dẫn đọc và quyết. Cùng một trang, phần dưới đổi theo người xem. */
export function SubmissionEditor({ initial }: { initial: SubmissionView }) {
  const [view, setView] = useState(initial);
  const [draft, setDraft] = useState(() => toDraft(initial));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ good: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = JSON.stringify(draft) !== JSON.stringify(toDraft(view));
  const scanning = view.uploads.some(({ state }) => BUSY_UPLOADS.includes(state));

  // Tệp đang quét: hỏi lại máy chủ cho tới khi xong.
  useEffect(() => {
    if (!scanning) return;
    const timer = setInterval(async () => {
      const sent = await send<SubmissionView>('GET', view.id);
      if (sent.ok) setView((old) => ({ ...sent.data, version: Math.max(old.version, sent.data.version) }));
    }, 3_000);
    return () => clearInterval(timer);
  }, [scanning, view.id]);

  function took(problem: Problem) {
    if (problem.code === 'conflict' && problem.current) setView(problem.current as SubmissionView);
    setErrors(problem.fields ?? {});
    setMessage({ good: false, text: explain(problem) });
  }

  async function save(): Promise<SubmissionView | null> {
    const sent = await send<SubmissionView>('PUT', view.id, { metadata: toMetadata(draft), advisorEmail: draft.advisorEmail.trim(), version: view.version });
    if (!sent.ok) {
      took(sent.problem);
      return null;
    }
    setView(sent.data);
    setDraft(toDraft(sent.data));
    setErrors({});
    return sent.data;
  }

  async function run(job: () => Promise<string | null>) {
    setBusy(true);
    setMessage(null);
    const text = await job();
    setBusy(false);
    if (text) setMessage({ good: true, text });
  }

  const field = (key: keyof Draft, label: string, options: { hint?: string; rows?: number; errorKey?: string; type?: string; full?: boolean } = {}) => {
    const id = `lv-${key}`;
    const error = errors[options.errorKey ?? key];
    const aria = { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': [error && `${id}-loi`, options.hint && `${id}-y`].filter(Boolean).join(' ') || undefined };
    return (
      <div className={`lv-field${options.full ? ' lv-full' : ''}`}>
        <label htmlFor={id}>{label}</label>
        {options.rows
          ? <textarea {...aria} rows={options.rows} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
          : <input {...aria} type={options.type ?? 'text'} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />}
        {error && <p className="lv-error" id={`${id}-loi`}>{error}</p>}
        {options.hint && <p className="lv-hint" id={`${id}-y`}>{options.hint}</p>}
      </div>
    );
  };
  const latest = view.events.find(({ note }) => note);

  return (
    <>
      <div className="lv-head">
        <h1>{view.metadata.title || 'Luận văn đang soạn'}</h1>
        <span className={`tag ${TONES[view.state] ?? ''}`}>{STATES[view.state]}</span>
      </div>
      <p className="lv-state">{explainState(view)}</p>
      {latest && (view.state === 'changes_requested' || view.state === 'rejected') && (
        <p className="lv-note" role="status"><strong>{latest.by} ghi chú:</strong>{'\n'}{latest.note}</p>
      )}

      {view.can.edit ? (
        <section aria-labelledby="lv-thong-tin">
          <h2 id="lv-thong-tin">Thông tin luận văn</h2>
          <div className="lv-grid">
            {field('title', 'Nhan đề', { full: true })}
            {field('subtitle', 'Phụ đề', { full: true, hint: 'Không bắt buộc.' })}
            <div className="lv-field">
              <label htmlFor="lv-language">Ngôn ngữ viết</label>
              <select id="lv-language" value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value as 'vi' | 'en' })}>
                <option value="vi">Tiếng Việt</option>
                <option value="en">Tiếng Anh</option>
              </select>
            </div>
            {field('year', 'Năm bảo vệ', { type: 'text' })}
            {field('orgUnit', 'Khoa, viện', { hint: 'Lấy từ hồ sơ của trường. Sửa nếu chưa đúng.' })}
            {field('program', 'Ngành, chuyên ngành')}
            {field('keywords', 'Từ khoá', { full: true, hint: 'Cách nhau bằng dấu chấm phẩy, ví dụ: Học sâu; Nhận dạng chữ viết.' })}
            {field('vi', 'Tóm tắt tiếng Việt', { full: true, rows: 8, errorKey: 'abstract.vi' })}
            {field('en', 'Tóm tắt tiếng Anh', { full: true, rows: 6, errorKey: 'abstract.en', hint: 'Không bắt buộc, nhưng giúp bạn đọc quốc tế tìm thấy luận văn.' })}
            {field('advisorEmail', 'Email trường của giảng viên hướng dẫn', { full: true, type: 'email', hint: 'Giảng viên sẽ thấy luận văn ở trang tài khoản của mình sau khi bạn nộp.' })}
          </div>
          <div className="lv-row">
            <button type="button" disabled={busy || !changed} onClick={() => run(async () => ((await save()) ? 'Đã lưu bản nháp.' : null))}>Lưu bản nháp</button>
            {changed && <span className="muted">Có thay đổi chưa lưu.</span>}
          </div>
        </section>
      ) : (
        <section aria-labelledby="lv-thong-tin">
          <h2 id="lv-thong-tin">Thông tin luận văn</h2>
          <Read view={view} />
        </section>
      )}

      <section aria-labelledby="lv-tep">
        <h2 id="lv-tep">Toàn văn</h2>
        <Files view={view} editable={view.can.edit} error={errors.files} onChange={setView} />
      </section>

      {view.can.submit && (
        <section aria-labelledby="lv-nop">
          <h2 id="lv-nop">{view.state === 'changes_requested' ? 'Nộp lại' : 'Nộp'}</h2>
          <label className="lv-agree">
            <input type="checkbox" id="lv-agree" aria-describedby={errors.agree ? 'lv-agree-loi' : undefined} />
            <span>
              Tôi là tác giả của luận văn này và đồng ý để thư viện lưu giữ, bảo quản lâu dài và cho bạn đọc truy cập theo quy định của nhà trường.
              Thư viện quyết định ai được đọc toàn văn và từ ngày nào.
            </span>
          </label>
          {errors.agree && <p className="lv-error" id="lv-agree-loi">{errors.agree}</p>}
          <div className="lv-row">
            <button type="button" className="main" disabled={busy || scanning} onClick={() => run(async () => {
              const current = changed ? await save() : view;
              if (!current) return null;
              const agree = (document.getElementById('lv-agree') as HTMLInputElement).checked;
              const sent = await send<SubmissionView>('POST', `${view.id}/submit`, { agree, version: current.version });
              if (!sent.ok) {
                took(sent.problem);
                return null;
              }
              setView(sent.data);
              setDraft(toDraft(sent.data));
              setErrors({});
              return `Đã nộp. ${sent.data.advisor ? `Luận văn đã được gửi cho ${sent.data.advisor.name}.` : ''}`;
            })}>{view.state === 'changes_requested' ? 'Nộp lại' : 'Nộp luận văn'}</button>
            {scanning && <span className="muted">Chờ tệp quét xong rồi mới nộp được.</span>}
          </div>
        </section>
      )}

      {view.can.advise && <Advise view={view} onDone={(next) => { setView(next); setMessage({ good: true, text: next.state === 'library_review' ? 'Đã chuyển cho thư viện.' : 'Đã trả lại cho học viên.' }); }} onProblem={took} />}

      {message && <p className={message.good ? 'lv-ok' : 'lv-alert'} role={message.good ? 'status' : 'alert'}>{message.text}</p>}

      <section aria-labelledby="lv-lich-su">
        <h2 id="lv-lich-su">Lịch sử</h2>
        {view.events.length === 0 ? <p className="muted">Chưa nộp lần nào.</p> : (
          <ol className="lv-history">
            {view.events.map((event, i) => (
              <li key={i}>
                <strong>{event.by}</strong> · {STATES[event.to]} <span className="muted">{when(event.at)}</span>
                {event.note && <p>{event.note}</p>}
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

function explainState(view: SubmissionView): ReactNode {
  const advisor = view.advisor?.name ?? 'giảng viên hướng dẫn';
  const mine = view.viewer === 'submitter';
  switch (view.state) {
    case 'draft': return 'Chưa ai ngoài bạn thấy bản nháp này. Điền đủ thông tin, tải toàn văn rồi bấm Nộp.';
    case 'advisor_review': return mine ? `Đang chờ ${advisor} duyệt. Bạn chưa sửa được cho tới khi có trả lời.` : 'Học viên đã nộp và đang chờ bạn duyệt.';
    case 'library_review': return mine ? 'Giảng viên đã đồng ý. Thư viện đang kiểm tra thông tin và tệp.' : 'Bạn đã đồng ý. Thư viện đang kiểm tra.';
    case 'changes_requested': return mine ? 'Hãy sửa theo ghi chú rồi nộp lại. Bản nộp lại sẽ qua giảng viên hướng dẫn trước.' : 'Đã trả lại cho học viên sửa.';
    case 'approved': return 'Thư viện đã duyệt. Luận văn sẽ hiện trên cổng thư viện khi được công bố.';
    case 'published': return `Đã công bố${view.publishedAt ? ` ngày ${when(view.publishedAt).split(' ')[0]}` : ''}.${view.handle ? ` Liên kết cố định: ${view.handle}.` : ''}`;
    case 'rejected': return 'Thư viện đã từ chối bản nộp này. Xem lý do bên dưới.';
    default: return STATES[view.state];
  }
}

function Read({ view }: { view: SubmissionView }) {
  const { metadata: m } = view;
  const rows: [string, string | null][] = [
    ['Tác giả', `${view.submitter.name}${view.submitter.code ? ` (${view.submitter.code})` : ''}`], ['Loại', view.target.label],
    ['Phụ đề', m.subtitle], ['Năm bảo vệ', m.year?.toString() ?? null], ['Khoa, viện', m.orgUnit], ['Ngành', m.program],
    ['Từ khoá', m.keywords.join('; ') || null], ['Giảng viên hướng dẫn', view.advisor?.name ?? null],
    ['Tóm tắt tiếng Việt', m.abstract.vi], ['Tóm tắt tiếng Anh', m.abstract.en],
  ];
  return (
    <dl className="lv-read">
      {rows.filter(([, value]) => value).map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

function Files({ view, editable, error, onChange }: { view: SubmissionView; editable: boolean; error?: string; onChange: (view: SubmissionView) => void }) {
  const [progress, setProgress] = useState<{ name: string; done: number; total: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const replacing = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const fresh = async () => {
    const sent = await send<SubmissionView>('GET', view.id);
    if (sent.ok) onChange(sent.data);
  };

  async function pick(file: File) {
    setProblem(null);
    const wrong = await checkFile(file, view.limits.maxBytes);
    if (wrong) return setProblem(wrong);
    const objectId = replacing.current;
    const begun = await send<Upload>('POST', `${view.id}/uploads`, {
      fileName: file.name, size: file.size, ...(objectId ? { objectId } : { label: label.trim() || (view.files.length ? 'Phụ lục' : 'Toàn văn') }),
    });
    if (!begun.ok) return setProblem(begun.problem.fields ? Object.values(begun.problem.fields).join('. ') : explain(begun.problem));
    setProgress({ name: file.name, done: 0, total: file.size });
    const outcome = await transfer(begun.data, file, (done) => setProgress({ name: file.name, done, total: file.size }));
    setProgress(null);
    setLabel('');
    if ('problem' in outcome) setProblem(explain(outcome.problem));
    await fresh();
  }
  const choose = (objectId: string | null) => {
    replacing.current = objectId;
    input.current?.click();
  };
  const cancel = async (id: string) => {
    const sent = await send<Upload>('POST', `uploads/${id}/cancel`);
    if (!sent.ok) setProblem(explain(sent.problem));
    await fresh();
  };

  return (
    <>
      {view.files.length === 0 && view.uploads.length === 0 && <p className="muted">Chưa có tệp nào. Tải lên bản PDF cuối cùng, đúng bản đã bảo vệ hoặc đã sửa theo hội đồng.</p>}
      <ul className="lv-files">
        {view.files.map((file) => {
          const [last] = file.versions;
          return (
            <li key={file.objectId}>
              <div>
                <strong>{file.label}</strong>
                {last && <p>{last.pages ?? '?'} trang, {sizeOf(last.size)}, tải lúc {when(last.createdAt)}{file.versions.length > 1 && ` (bản thứ ${last.version})`}
                  {last.hasText === false && '. Bản quét không có lớp chữ: nên xuất lại từ tệp gốc để bạn đọc tìm được trong nội dung'}</p>}
              </div>
              {editable && <button type="button" disabled={!!progress} onClick={() => choose(file.objectId)}>Thay bằng tệp mới</button>}
              {view.can.advise && <a href={`/vi/doc/${file.objectId}`} aria-label={`Đọc ${file.label}`}>Đọc toàn văn</a>}
            </li>
          );
        })}
        {view.uploads.map((upload) => (
          <li key={upload.id}>
            <div>
              <strong>{upload.label}</strong>
              <p>{upload.fileName}: {uploadState(upload)}</p>
            </div>
            {editable && (upload.problem || upload.cancellable) && (
              <button type="button" onClick={() => cancel(upload.id)}>{upload.problem ? 'Cất lời báo' : 'Huỷ'}</button>
            )}
          </li>
        ))}
      </ul>
      {progress && (
        <div aria-live="polite">
          <p>Đang gửi {progress.name}: {Math.round((progress.done / progress.total) * 100)}%</p>
          <progress max={progress.total} value={progress.done} />
        </div>
      )}
      {editable && !progress && (
        <div className="lv-row">
          {view.files.length > 0 && (
            <div className="lv-field" style={{ flex: '1 1 240px', margin: 0 }}>
              <label htmlFor="lv-nhan">Tên tệp thêm</label>
              <input id="lv-nhan" value={label} maxLength={100} placeholder="Phụ lục" onChange={(e) => setLabel(e.target.value)} />
            </div>
          )}
          <button type="button" onClick={() => choose(null)} style={{ alignSelf: 'flex-end' }}>{view.files.length ? 'Thêm tệp' : 'Tải lên toàn văn'}</button>
          <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void pick(file);
          }} />
        </div>
      )}
      {editable && <p className="lv-hint">Chỉ nhận PDF, tối đa {view.limits.maxBytes / 1024 / 1024} MB mỗi tệp. Tệp được quét virus trước khi lưu.</p>}
      {problem && <p className="lv-error" role="alert">{problem}</p>}
      {error && <p className="lv-error" role="alert">{error}</p>}
    </>
  );
}

function uploadState(upload: Upload): string {
  if (upload.problem) return upload.problem;
  switch (upload.state) {
    case 'receiving': return 'gửi chưa xong. Chọn lại tệp để gửi tiếp, hoặc huỷ';
    case 'queued': case 'scanning': case 'storing': return 'đang quét virus và kiểm tra';
    default: return 'không lưu được';
  }
}

function Advise({ view, onDone, onProblem }: { view: SubmissionView; onDone: (view: SubmissionView) => void; onProblem: (problem: Problem) => void }) {
  const [decision, setDecision] = useState<'approve' | 'changes'>('approve');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    const sent = await send<SubmissionView>('POST', `${view.id}/advisor`, { decision, note, version: view.version });
    setBusy(false);
    if (sent.ok) return onDone(sent.data);
    setError(sent.problem.fields?.note ?? null);
    onProblem(sent.problem);
  }
  return (
    <section aria-labelledby="lv-duyet">
      <h2 id="lv-duyet">Ý kiến của giảng viên hướng dẫn</h2>
      <fieldset>
        <legend className="visually-hidden">Quyết định</legend>
        <label className="lv-choice">
          <input type="radio" name="lv-quyet" checked={decision === 'approve'} onChange={() => setDecision('approve')} />
          <span><strong>Đồng ý, chuyển cho thư viện</strong><span className="muted">Nội dung và tệp đúng bản cuối cùng.</span></span>
        </label>
        <label className="lv-choice">
          <input type="radio" name="lv-quyet" checked={decision === 'changes'} onChange={() => setDecision('changes')} />
          <span><strong>Trả lại để học viên sửa</strong><span className="muted">Học viên đọc được ghi chú của bạn.</span></span>
        </label>
      </fieldset>
      <div className="lv-field">
        <label htmlFor="lv-ghi-chu">{decision === 'changes' ? 'Cần sửa gì' : 'Ghi chú (không bắt buộc)'}</label>
        <textarea id="lv-ghi-chu" rows={4} maxLength={4000} value={note} aria-invalid={error ? true : undefined} onChange={(e) => setNote(e.target.value)} />
        {error && <p className="lv-error">{error}</p>}
      </div>
      <button type="button" className="main" disabled={busy} onClick={go}>{decision === 'approve' ? 'Đồng ý' : 'Trả lại'}</button>
    </section>
  );
}
