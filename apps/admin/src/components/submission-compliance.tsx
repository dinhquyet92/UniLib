'use client';

import { useState } from 'react';
import { when } from '../lib/cataloging';
import { day, INTERRUPTIONS, KINDS, PERIOD_REASONS, PERIOD_STATES, PERIOD_TONES, type PeriodView, RESTRICTION_STATES, spanOf, type SubmissionRestriction } from '../lib/restrictions';
import { explain, type Problem, sendTo } from '../lib/send';
import { Field } from './field';

/** Phần "Công khai toàn văn": bộ đếm và ngày thông báo tuyển sinh của khoá. */
export function OpenPeriod({ period, error, busy, onSave }: { period: PeriodView; error?: string; busy: boolean; onSave: (admissionNoticeOn: string | null) => void }) {
  const [notice, setNotice] = useState(period.admissionNoticeOn ?? '');
  const { rule } = period;
  return (
    <section className="panel" aria-labelledby="lv-cong-khai">
      <h2 id="lv-cong-khai">Công khai toàn văn <span className={`tag ${PERIOD_TONES[period.status]}`}>{PERIOD_STATES[period.status]}</span></h2>
      <p>{PERIOD_REASONS[period.reason]}</p>
      {rule && (
        <p className="muted">
          Quy tắc: {spanOf(rule)}. Căn cứ: {rule.basis}.{!rule.verified && <strong> Quy tắc này chưa xác minh.</strong>}
        </p>
      )}
      {period.openedAt && (
        <p>
          Bắt đầu tính {when(period.openedAt)}.{' '}
          {period.metAt ? `Đủ thời gian ${when(period.metAt)}.` : period.dueAt && `Đủ thời gian vào ${when(period.dueAt)}, còn ${period.daysLeft} ngày.`}
        </p>
      )}
      {period.interruptions.length > 0 && (
        <>
          <h3>Các lần bị gián đoạn</h3>
          <ul>{period.interruptions.map((gap) => <li key={gap.openedAt}>{when(gap.openedAt)} tới {when(gap.closedAt)}: {INTERRUPTIONS[gap.reason]}</li>)}</ul>
        </>
      )}
      <Field id="lv-tuyen-sinh" label="Ngày thông báo tuyển sinh của khoá" error={error} hint="Lấy theo thông báo của trường. Chưa biết thì để trống.">
        {(aria) => <input {...aria} type="date" value={notice} onChange={(e) => setNotice(e.target.value)} />}
      </Field>
      <div className="row-buttons">
        <button type="button" disabled={busy || notice === (period.admissionNoticeOn ?? '')} onClick={() => onSave(notice || null)}>Lưu ngày thông báo</button>
      </div>
    </section>
  );
}

/** Phần "Hạn chế công bố": tình trạng và nút ngừng phát khẩn cấp. */
export function RestrictionPanel({ restriction, instanceId, onStopped }: { restriction: SubmissionRestriction | null; instanceId: string; onStopped: (notified: number) => void }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const active = restriction?.state === 'active';
  async function stop() {
    setBusy(true);
    setProblem(null);
    const sent = await sendTo<{ notified: number }>('han-che', 'POST', 'stop', { instanceId, reason });
    setBusy(false);
    if (sent.ok) onStopped(sent.data.notified);
    else setProblem(sent.problem);
  }
  return (
    <section className="panel" aria-labelledby="lv-han-che">
      <h2 id="lv-han-che">Hạn chế công bố {restriction && <span className={`tag ${active ? 'error' : ''}`}>{RESTRICTION_STATES[restriction.state]}</span>}</h2>
      {restriction ? (
        <>
          <p>{KINDS[restriction.kind].label}.{restriction.documentRef && ` Văn bản: ${restriction.documentRef}.`}{restriction.reviewOn && ` Xét lại ngày ${day(restriction.reviewOn)}.`}</p>
          {restriction.basis && <p style={{ whiteSpace: 'pre-wrap' }}>Căn cứ: {restriction.basis}</p>}
          {restriction.note && <p style={{ whiteSpace: 'pre-wrap' }}>Ghi chú: {restriction.note}</p>}
          {(restriction.state === 'proposed' || restriction.state === 'confirmed') && (
            <p className="hint">Người có vai trò “Tài liệu hạn chế” quyết ở mục Hạn chế công bố. Nên chờ quyết định trước khi công bố.</p>
          )}
        </>
      ) : <p className="muted">Không có hạn chế nào.</p>}
      {!(active && restriction.kind === 'hidden') && (asking ? (
        <>
          <Field id="lv-ngung" label="Lý do ngừng phát" error={problem?.fields?.reason} hint="Không chép nội dung bí mật vào đây.">
            {(aria) => <textarea {...aria} rows={3} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          <div className="row-buttons">
            <button type="button" className="main" disabled={busy} onClick={() => void stop()}>Xác nhận ngừng phát</button>
            <button type="button" disabled={busy} onClick={() => { setAsking(false); setProblem(null); }}>Thôi</button>
          </div>
        </>
      ) : (
        <>
          <p className="hint">Khi nghi tài liệu không được phép công bố: ẩn ngay biểu ghi, khoá mọi tệp và báo người phụ trách. Không xoá gì.</p>
          <div className="row-buttons"><button type="button" onClick={() => setAsking(true)}>Ngừng phát và báo người phụ trách</button></div>
        </>
      ))}
      {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
    </section>
  );
}
