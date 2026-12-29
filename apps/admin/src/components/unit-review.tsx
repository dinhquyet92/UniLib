'use client';

import { useState } from 'react';
import { when } from '../lib/cataloging';
import { sizeOf } from '../lib/online';
import { explain, sendTo } from '../lib/send';
import { DEGREES, STATES, type SubmissionView, TONES } from '../lib/submissions';
import { Field } from './field';
import { SimilarityList } from './similarity';

type Decision = 'approve' | 'changes';
const DECISIONS: Record<Decision, { label: string; hint: string }> = {
  approve: { label: 'Đồng ý', hint: 'Chuyển sang thư viện kiểm tra và công bố.' },
  changes: { label: 'Trả lại để sửa', hint: 'Người nộp thấy ghi chú, sửa rồi nộp lại; bản nộp lại qua giảng viên hướng dẫn và khoa.' },
};

/** Người duyệt của khoa đọc thông tin, đọc thử tệp rồi đồng ý hoặc trả lại. Không sửa được gì trong bản nộp. */
export function UnitReview({ initial }: { initial: SubmissionView }) {
  const [view, setView] = useState(initial);
  const [decision, setDecision] = useState<Decision>('approve');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<{ good: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { metadata: m } = view;

  async function decide() {
    setBusy(true);
    setMessage(null);
    const sent = await sendTo<SubmissionView>('duyet-khoa', 'POST', `${view.id}/decision`, { decision, note, version: view.version });
    setBusy(false);
    if (sent.ok) {
      setView(sent.data);
      setError(undefined);
      return setMessage({ good: true, text: decision === 'approve' ? 'Đã đồng ý và chuyển cho thư viện.' : 'Đã trả lại cho người nộp.' });
    }
    if (sent.problem.code === 'conflict' && sent.problem.current) setView(sent.problem.current as SubmissionView);
    setError(sent.problem.fields?.note);
    setMessage({ good: false, text: explain(sent.problem) });
  }
  async function preview(objectId: string) {
    setBusy(true);
    setMessage(null);
    const sent = await sendTo<{ urls: Record<string, string> }>('duyet-khoa', 'POST', `${view.id}/preview`, {});
    setBusy(false);
    const url = sent.ok ? sent.data.urls[objectId] : undefined;
    if (url) window.location.assign(url);
    else setMessage({ good: false, text: sent.ok ? 'Không còn tìm thấy tệp này.' : explain(sent.problem) });
  }

  const facts: [string, string | null][] = [
    ['Phụ đề', m.subtitle], ['Năm bảo vệ', m.year?.toString() ?? null], ['Ngành, chuyên ngành', m.program], ['Từ khoá', m.keywords.join('; ') || null],
    ['Tóm tắt tiếng Việt', m.abstract.vi], ['Tóm tắt tiếng Anh', m.abstract.en],
  ];
  return (
    <>
      <div className="head">
        <h1>{m.title || 'Luận văn chưa có nhan đề'}</h1>
        <span className={`tag ${TONES[view.state] ?? ''}`}>{STATES[view.state]}</span>
      </div>
      <p className="muted">
        {view.submitter.name}{view.submitter.code && ` (${view.submitter.code})`} · {view.target.label}
        {view.target.degree && `, bậc ${DEGREES[view.target.degree] ?? view.target.degree}`}
        {view.unit && ` · ${view.unit.name}`}{view.advisor && ` · GVHD: ${view.advisor.name}`}
      </p>

      <section className="panel" aria-labelledby="dk-thong-tin">
        <h2 id="dk-thong-tin">Thông tin luận văn</h2>
        {facts.filter(([, value]) => value).map(([name, value]) => (
          <div key={name}><h3>{name}</h3><p style={{ whiteSpace: 'pre-wrap' }}>{value}</p></div>
        ))}
      </section>

      <section className="panel" aria-labelledby="dk-tep">
        <h2 id="dk-tep">Tệp đã nộp</h2>
        {view.files.length === 0 ? <p className="muted">Chưa có tệp nào.</p> : (
          <ul className="online">
            {view.files.map((file) => {
              const [last] = file.versions;
              return (
                <li key={file.objectId}>
                  <h3>{file.label}</h3>
                  {last && <p className="muted">{last.pages ?? '?'} trang, {sizeOf(last.size)}, tải lúc {when(last.createdAt)}.</p>}
                  {view.can.decideUnit && <button type="button" disabled={busy} aria-label={`Đọc thử ${file.label}`} onClick={() => void preview(file.objectId)}>Đọc thử</button>}
                </li>
              );
            })}
          </ul>
        )}
        <p className="hint">“Đọc thử” mở trình đọc ở cổng bạn đọc, đăng nhập bằng tài khoản của bạn.</p>
      </section>

      {view.similarity && view.similarity.length > 0 && (
        <section className="panel" aria-labelledby="dk-trung-lap">
          <h2 id="dk-trung-lap">Kết quả kiểm trùng lặp</h2>
          <p className="muted">Do thư viện nhập. Tỷ lệ chỉ để xem xét.</p>
          <SimilarityList checks={view.similarity} />
        </section>
      )}

      {view.can.decideUnit && (
        <section className="panel" aria-labelledby="dk-quyet">
          <h2 id="dk-quyet">Quyết định của khoa</h2>
          <fieldset className="choices">
            <legend>Khoa</legend>
            {(Object.keys(DECISIONS) as Decision[]).map((value) => (
              <label key={value}>
                <input type="radio" name="quyet-dinh-khoa" checked={decision === value} onChange={() => setDecision(value)} />
                <span><strong>{DECISIONS[value].label}</strong><span>{DECISIONS[value].hint}</span></span>
              </label>
            ))}
          </fieldset>
          <Field id="dk-ghi-chu" label={decision === 'approve' ? 'Ghi chú cho người nộp (không bắt buộc)' : 'Cần sửa gì'} error={error} hint="Người nộp đọc được.">
            {(aria) => <textarea {...aria} rows={4} maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <div className="actions"><button type="button" className="main" disabled={busy} onClick={() => void decide()}>{decision === 'approve' ? 'Đồng ý' : 'Trả lại'}</button></div>
        </section>
      )}
      {message && <p className={message.good ? 'good' : 'alert'} role={message.good ? 'status' : 'alert'}>{message.text}</p>}

      <section className="panel" aria-labelledby="dk-lich-su">
        <h2 id="dk-lich-su">Lịch sử duyệt</h2>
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
