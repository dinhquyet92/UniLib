'use client';

import { useState } from 'react';
import { when } from '../lib/cataloging';
import { type OnlineSection, sizeOf } from '../lib/online';
import { explain, type Problem, sendTo } from '../lib/send';
import { DEGREES, STATES, type SubmissionMetadata, type SubmissionView, TONES } from '../lib/submissions';
import { Field } from './field';
import { SimilarityPanel } from './similarity';
import { draftOf, type PolicyDraft, PolicyFields, toPolicy } from './policy-fields';
import { OpenPeriod, RestrictionPanel } from './submission-compliance';

type Decision = 'approve' | 'changes' | 'reject';
const DECISIONS: Record<Decision, { label: string; hint: string }> = {
  approve: { label: 'Duyệt', hint: 'Đặt quyền đọc toàn văn. Sau đó bấm Công bố khi trường cho phép.' },
  changes: { label: 'Trả lại để sửa', hint: 'Người nộp thấy ghi chú, sửa rồi nộp lại; bản nộp lại qua giảng viên hướng dẫn.' },
  reject: { label: 'Từ chối hẳn', hint: 'Ví dụ nộp nhầm hoặc trùng. Không làm lại được.' },
};
interface Draft { title: string; subtitle: string; year: string; vi: string; en: string; keywords: string; program: string; orgUnit: string; language: 'vi' | 'en' }

const toDraft = (m: SubmissionMetadata): Draft => ({
  title: m.title, subtitle: m.subtitle ?? '', year: m.year?.toString() ?? '', vi: m.abstract.vi ?? '', en: m.abstract.en ?? '',
  keywords: m.keywords.join('; '), program: m.program ?? '', orgUnit: m.orgUnit ?? '', language: m.language,
});
const toMetadata = (d: Draft) => ({
  title: d.title, subtitle: d.subtitle || null, language: d.language, year: d.year.trim() ? Number(d.year) : null,
  abstract: { vi: d.vi || null, en: d.en || null }, keywords: d.keywords.split(/[;\n]/).map((k) => k.trim()).filter(Boolean),
  orgUnit: d.orgUnit || null, program: d.program || null,
});

/** Thủ thư kho số xem, sửa siêu dữ liệu, rồi trả lại, từ chối, hoặc duyệt kèm quyền đọc và công bố. */
export function SubmissionReview({ initial }: { initial: SubmissionView }) {
  const [view, setView] = useState(initial);
  const [draft, setDraft] = useState(() => toDraft(initial.metadata));
  const [decision, setDecision] = useState<Decision>('approve');
  const [note, setNote] = useState('');
  const [policy, setPolicy] = useState<PolicyDraft>(() => ({ ...draftOf(initial.access?.settings ?? null, initial.limits.today), choice: 'online', basis: 'author_grant', licenceName: 'Thoả thuận nộp luận văn' }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ good: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState<number | null>(null);
  const metadataChanged = JSON.stringify(toMetadata(draft)) !== JSON.stringify(toMetadata(toDraft(view.metadata)));
  const section: OnlineSection = { editable: true, today: view.limits.today, maxBytes: 0, partBytes: 0, onsiteReady: false, documents: [], uploads: [] };

  async function act(path: string, method: 'POST' | 'PUT', body: object, done: string) {
    setBusy(true);
    setMessage(null);
    const sent = await sendTo<SubmissionView>('luan-van', method, `${view.id}${path}`, { ...body, version: view.version });
    setBusy(false);
    if (sent.ok) {
      setView(sent.data);
      setDraft(toDraft(sent.data.metadata));
      setErrors({});
      setNote('');
      setMessage({ good: true, text: done });
      return;
    }
    const problem: Problem = sent.problem;
    if (problem.code === 'conflict' && problem.current) {
      setView(problem.current as SubmissionView);
      setDraft(toDraft((problem.current as SubmissionView).metadata));
    }
    setErrors(problem.fields ?? {});
    setMessage({ good: false, text: explain(problem) });
  }

  /** Trình đọc ở cổng bạn đọc: cho phép đọc thử rồi chuyển sang đó; nút quay lại của trình duyệt đưa về đây. */
  async function preview(objectId: string) {
    setBusy(true);
    setMessage(null);
    const sent = await sendTo<{ urls: Record<string, string> }>('luan-van', 'POST', `${view.id}/preview`, {});
    setBusy(false);
    const url = sent.ok ? sent.data.urls[objectId] : undefined;
    if (url) window.location.assign(url);
    else setMessage({ good: false, text: sent.ok ? 'Không còn tìm thấy tệp này.' : explain(sent.problem) });
  }

  const decide = () => act('/decision', 'POST', {
    decision, note, ...(decision === 'approve' && { access: toPolicy(policy, view.access?.settings ?? null) }),
  }, decision === 'approve' ? 'Đã duyệt. Bấm Công bố khi trường cho phép.' : decision === 'changes' ? 'Đã trả lại cho người nộp.' : 'Đã từ chối bản nộp.');
  const accessErrors = Object.fromEntries(Object.entries(errors).filter(([key]) => key.startsWith('access.')).map(([key, value]) => [key.slice(7), value]));
  const latest = view.events.find(({ note: text }) => text);
  const field = (key: keyof Draft, label: string, options: { hint?: string; area?: boolean; errorKey?: string } = {}) => (
    <Field id={`lv-${key}`} label={label} hint={options.hint} error={errors[options.errorKey ?? key]}>
      {(aria) => options.area
        ? <textarea {...aria} rows={6} value={draft[key]} disabled={!view.can.decide} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
        : <input {...aria} value={draft[key]} disabled={!view.can.decide} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />}
    </Field>
  );

  if (stopped !== null) return (
    <>
      <div className="head"><h1>Đã ngừng phát</h1></div>
      <p className="panel tinted" role="status">
        Biểu ghi đã ẩn, mọi tệp đã khoá, không xoá gì. {stopped ? `Đã báo ${stopped} người phụ trách.` : 'Trường chưa có ai giữ vai trò “Tài liệu hạn chế” nên chưa báo được cho ai. Hãy báo quản trị trường.'}
      </p>
    </>
  );
  return (
    <>
      <div className="head">
        <h1>{view.metadata.title || 'Luận văn chưa có nhan đề'}</h1>
        <span className={`tag ${TONES[view.state] ?? ''}`}>{STATES[view.state]}</span>
      </div>
      <p className="muted">
        {view.submitter.name}{view.submitter.code && ` (${view.submitter.code})`} · {view.target.label}
        {view.target.degree && `, bậc ${DEGREES[view.target.degree] ?? view.target.degree}`}
        {view.advisor && ` · GVHD: ${view.advisor.name}`}
        {view.submittedAt && ` · Nộp lần đầu ${when(view.submittedAt)}`}
      </p>
      {view.unit && (
        <p className="muted">
          {view.unit.name} duyệt trước thư viện. Người duyệt: {view.unit.reviewers?.join(', ') || 'chưa có'}.
          {view.state === 'unit_review' && !view.unit.reviewers?.length && <strong className="bad"> Bản nộp đang chờ mà khoa không còn người duyệt. Hãy khai người khác ở mục “Người duyệt theo khoa”.</strong>}
        </p>
      )}
      {latest && view.state === 'changes_requested' && (
        <p className="alert" role="status"><strong>Ghi chú gần nhất của {latest.by}:</strong> {latest.note}</p>
      )}
      {view.state === 'published' && (
        <p className="panel tinted">
          Đã công bố {view.publishedAt && when(view.publishedAt)}. {view.handle ? `Liên kết cố định: ${view.handle}.` : 'Trường chưa có tiền tố handle nên chưa cấp liên kết cố định.'}{' '}
          <a href={`/bien-muc/${view.instanceId}`}>Mở biểu ghi trong biên mục</a>
        </p>
      )}

      <section className="panel">
        <h2>Thông tin luận văn</h2>
        {!view.can.decide && <p className="muted">Chỉ sửa được khi bản nộp đang chờ thư viện duyệt.</p>}
        <div className="grid">
          <div className="full">{field('title', 'Nhan đề')}</div>
          <div className="full">{field('subtitle', 'Phụ đề')}</div>
          {field('year', 'Năm bảo vệ')}
          {field('orgUnit', 'Khoa, viện')}
          {field('program', 'Ngành, chuyên ngành')}
          <div className="full">{field('keywords', 'Từ khoá', { hint: 'Cách nhau bằng dấu chấm phẩy. Thành đề mục khi công bố.' })}</div>
          <div className="full">{field('vi', 'Tóm tắt tiếng Việt', { area: true, errorKey: 'abstract.vi' })}</div>
          <div className="full">{field('en', 'Tóm tắt tiếng Anh', { area: true, errorKey: 'abstract.en' })}</div>
        </div>
        {view.can.decide && (
          <div className="row-buttons">
            <button type="button" disabled={busy || !metadataChanged} onClick={() => act('', 'PUT', { metadata: toMetadata(draft) }, 'Đã lưu thông tin luận văn.')}>Lưu thông tin</button>
          </div>
        )}
      </section>

      <section className="panel">
        <h2>Tệp đã nộp</h2>
        {view.files.length === 0 ? <p className="muted">Chưa có tệp nào.</p> : (
          <ul className="online">
            {view.files.map((file) => {
              const [last] = file.versions;
              return (
                <li key={file.objectId}>
                  <h3>{file.label}</h3>
                  {last && (
                    <p className="muted">
                      Phiên bản {last.version}, {last.pages ?? '?'} trang, {sizeOf(last.size)}, tải lúc {when(last.createdAt)}.
                      {last.hasText === false && <strong className="bad"> Bản quét, không có lớp chữ: bạn đọc không tìm được trong nội dung.</strong>}
                    </p>
                  )}
                  {(view.state === 'library_review' || view.state === 'approved') && (
                    <button type="button" disabled={busy} aria-label={`Đọc thử ${file.label}`} onClick={() => void preview(file.objectId)}>Đọc thử</button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="hint">Đã quét virus và kiểm tra PDF. “Đọc thử” mở trình đọc ở cổng bạn đọc, đăng nhập bằng tài khoản của bạn.</p>
      </section>

      {view.similarity && <SimilarityPanel view={view} onSaved={setView} />}

      {view.can.decide && (
        <section className="panel">
          <h2>Quyết định của thư viện</h2>
          <fieldset className="choices">
            <legend>Thư viện</legend>
            {(Object.keys(DECISIONS) as Decision[]).map((value) => (
              <label key={value}>
                <input type="radio" name="quyet-dinh" checked={decision === value} onChange={() => setDecision(value)} />
                <span><strong>{DECISIONS[value].label}</strong><span>{DECISIONS[value].hint}</span></span>
              </label>
            ))}
          </fieldset>
          {decision === 'approve' && (
            <PolicyFields prefix="lv" recordId={view.instanceId} draft={policy} saved={null} errors={accessErrors} section={section} published onChange={(change) => setPolicy({ ...policy, ...change })} />
          )}
          {decision === 'approve' && view.period && view.period.status !== 'not_applicable' && policy.choice !== 'open' && (
            <p className="panel tinted" role="note">Với quyền đọc này, khách không đăng nhập chưa đọc được toàn văn nên thời gian công khai chưa được tính.</p>
          )}
          <Field id="lv-ghi-chu" label={decision === 'approve' ? 'Ghi chú cho người nộp (không bắt buộc)' : 'Ghi chú cho người nộp'} error={errors.note}
            hint={decision === 'approve' ? undefined : 'Ghi rõ điều cần sửa hoặc lý do. Người nộp đọc được.'}>
            {(aria) => <textarea {...aria} rows={4} maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <div className="actions">
            <button type="button" className="main" disabled={busy || metadataChanged} onClick={decide}>{DECISIONS[decision].label}</button>
            {metadataChanged && <p className="muted">Hãy lưu thông tin luận văn trước.</p>}
          </div>
        </section>
      )}

      {view.can.publish && (
        <section className="panel tinted">
          <h2>Công bố</h2>
          <p>
            Biểu ghi sẽ hiện trên cổng bạn đọc, tìm được, có liên kết cố định và vào bộ sưu tập {view.target.label}.
            Toàn văn đọc được theo quyền đã đặt: {view.access?.settings ? describe(view.access.settings.embargoUntil) : 'chưa cho ai đọc'}.
          </p>
          <div className="actions">
            <button type="button" className="main" disabled={busy} onClick={() => act('/publish', 'POST', {}, 'Đã công bố.')}>Công bố</button>
          </div>
        </section>
      )}

      <RestrictionPanel restriction={view.restriction} instanceId={view.instanceId} onStopped={setStopped} />
      {view.period && (
        <OpenPeriod key={view.period.admissionNoticeOn} period={view.period} error={errors.admissionNoticeOn} busy={busy || metadataChanged}
          onSave={(admissionNoticeOn) => void act('/admission-notice', 'PUT', { admissionNoticeOn }, 'Đã lưu ngày thông báo tuyển sinh.')} />
      )}

      {message && <p className={message.good ? 'good' : 'alert'} role={message.good ? 'status' : 'alert'}>{message.text}</p>}

      <section className="panel">
        <h2>Lịch sử duyệt</h2>
        {view.events.length === 0 && <p className="muted">Chưa có.</p>}
        <ol className="history">
          {view.events.map((event, i) => (
            <li key={i}>
              <p><strong>{event.by}</strong> chuyển sang “{STATES[event.to]}” <span className="muted">{when(event.at)}</span></p>
              {event.note && <p style={{ whiteSpace: 'pre-wrap' }}>{event.note}</p>}
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

const describe = (embargo: string | null) => (embargo ? `chờ tới ngày ${embargo.split('-').reverse().join('/')} mới mở toàn văn` : 'mở ngay khi công bố');
