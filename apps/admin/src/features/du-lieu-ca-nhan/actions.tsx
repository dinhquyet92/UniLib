'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Field } from '../../components/field';
import { explain, type Problem, sendTo } from '../../lib/send';
import styles from './du-lieu-ca-nhan.module.css';
import { ErasePreview } from './erase-preview';
import type { Detail } from './types';

type Form = 'respond' | 'extend' | 'complete' | 'refuse';
const FORMS: Record<Form, { open: string; field: string; label: string; hint: string; submit: string }> = {
  respond: { open: 'Phản hồi người gửi', field: 'message', label: 'Nội dung phản hồi', hint: 'Người gửi thấy nội dung này. Phải phản hồi trong 2 ngày làm việc.', submit: 'Gửi phản hồi' },
  extend: { open: 'Gia hạn', field: 'reason', label: 'Lý do gia hạn', hint: 'Chỉ gia hạn được một lần, đến mức tối đa của loại yêu cầu. Người gửi thấy lý do.', submit: 'Gia hạn' },
  complete: { open: 'Hoàn tất', field: 'outcome', label: 'Kết quả đã làm', hint: 'Người gửi thấy nội dung này.', submit: 'Hoàn tất yêu cầu' },
  refuse: { open: 'Từ chối', field: 'outcome', label: 'Căn cứ từ chối', hint: 'Nêu căn cứ pháp lý hay lý do. Người gửi thấy nội dung này.', submit: 'Gửi lời từ chối' },
};

/** Các nút xử lý một yêu cầu, theo trạng thái. Mọi lời gọi kèm `version`: người khác vừa sửa thì nạp lại bản mới. */
export function Actions({ detail }: { detail: Detail }) {
  const router = useRouter();
  const { request, person } = detail;
  const [open, setOpen] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [stale, setStale] = useState(false);
  const [dialog, setDialog] = useState<'propose' | 'approve' | null>(null);
  if (request.closedAt) return null;

  const act = async (path: string, body: object = {}) => {
    setBusy(true);
    setProblem(null);
    setStale(false);
    const reply = await sendTo('du-lieu-ca-nhan', 'POST', `requests/${request.id}/${path}`, { version: request.version, ...body });
    setBusy(false);
    if (reply.ok) {
      setOpen(null);
      setDialog(null);
      router.refresh();
      return;
    }
    if (reply.problem.status === 409 && 'current' in reply.problem) {
      setStale(true);
      setOpen(null);
      setDialog(null);
      router.refresh();
    } else setProblem(reply.problem);
  };
  const submit = (form: Form) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void act(form, { [FORMS[form].field]: String(new FormData(event.currentTarget).get(FORMS[form].field) ?? '').trim() });
  };
  const toggle = (form: Form) => {
    setProblem(null);
    setStale(false);
    setOpen(open === form ? null : form);
  };
  const isErase = request.kind === 'erase';
  const forms: Form[] = [
    ...(request.state === 'received' ? ['respond' as const] : []),
    ...(!request.extendedUntil ? ['extend' as const] : []),
    ...(isErase ? [] : ['complete' as const]),
    'refuse',
  ];
  const fields = problem?.fields ?? {};
  const waiting = isErase && request.eraseRequestedBy && !request.eraseApprovedBy;
  return (
    <section className={styles.panel} aria-labelledby="xu-ly">
      <h2 id="xu-ly">Xử lý</h2>
      {stale && <p className="notice" role="alert">Người khác vừa sửa yêu cầu này. Trang đã nạp bản mới; hãy xem lại rồi làm lại việc của bạn.</p>}
      <div className={styles.actions}>
        {!request.assigneeId && <button type="button" disabled={busy} onClick={() => void act('assign')}>Nhận việc</button>}
        {forms.map((form) => (
          <button key={form} type="button" aria-expanded={open === form} onClick={() => toggle(form)}>{FORMS[form].open}</button>
        ))}
        {isErase && !request.eraseRequestedBy && <button type="button" className="main" onClick={() => setDialog('propose')}>Xin duyệt xoá</button>}
        {waiting && <button type="button" className="main" onClick={() => setDialog('approve')}>Duyệt và xoá</button>}
      </div>
      {waiting && <p className={styles.sub}>Đã có người xin duyệt xoá. Việc duyệt phải do một người khác với người xin; hệ thống từ chối nếu cùng một người.</p>}
      {open && (
        <form onSubmit={submit(open)} noValidate className={styles.form} aria-label={FORMS[open].open}>
          <Field id={`xl-${open}`} label={FORMS[open].label} hint={FORMS[open].hint} error={fields[FORMS[open].field]}>
            {(aria) => <textarea {...aria} name={FORMS[open].field} rows={4} maxLength={2000} required />}
          </Field>
          <div className="row-buttons">
            <button type="submit" className="main" disabled={busy}>{FORMS[open].submit}</button>
            <button type="button" disabled={busy} onClick={() => toggle(open)}>Thôi</button>
          </div>
        </form>
      )}
      {problem && !Object.keys(fields).length && <p className="bad" role="alert">{explain(problem)}</p>}
      {dialog && (
        <EraseDialog
          step={dialog}
          detail={detail}
          name={person?.name ?? 'người này'}
          busy={busy}
          problem={problem}
          onCancel={() => { setDialog(null); setProblem(null); }}
          onConfirm={() => void act(dialog === 'propose' ? 'erase/propose' : 'erase/approve')}
        />
      )}
    </section>
  );
}

/** Hộp xác nhận xoá, hai bước do hai người khác nhau: xin duyệt, rồi duyệt và xoá. */
function EraseDialog({ step, detail, name, busy, problem, onCancel, onConfirm }: {
  step: 'propose' | 'approve'; detail: Detail; name: string; busy: boolean; problem: Problem | null; onCancel: () => void; onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [sure, setSure] = useState(false);
  useEffect(() => ref.current?.showModal(), []);
  const approve = step === 'approve';
  return (
    <dialog ref={ref} aria-labelledby="xoa-tieu-de" onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}>
      <h2 id="xoa-tieu-de">{approve ? `Duyệt và xoá dữ liệu của ${name}` : `Xin duyệt xoá dữ liệu của ${name}`}</h2>
      <p className="bad">Việc xoá không hoàn tác được.</p>
      <ErasePreview detail={detail} />
      {approve ? (
        <label className={styles.sub}>
          <input type="checkbox" checked={sure} onChange={(event) => setSure(event.target.checked)} />{' '}
          Tôi hiểu dữ liệu sẽ bị xoá ngay và không khôi phục được. Nếu một nguồn dữ liệu lỗi, toàn bộ việc xoá được hoàn tác.
        </label>
      ) : (
        <p className={styles.sub}>Bước này chưa xoá gì. Một người phụ trách khác phải duyệt ở bước sau; bạn không tự duyệt việc mình xin được.</p>
      )}
      {problem && <p className="bad" role="alert">{explain(problem)}</p>}
      <div className="row-buttons">
        <button type="button" className="main" disabled={busy || (approve && !sure)} onClick={onConfirm}>{approve ? 'Duyệt và xoá, không hoàn tác' : 'Xin duyệt xoá'}</button>
        <button type="button" disabled={busy} onClick={onCancel}>Thôi, không xoá</button>
      </div>
    </dialog>
  );
}
