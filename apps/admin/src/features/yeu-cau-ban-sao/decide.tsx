'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, type Problem, sendTo } from '../../lib/send';
import styles from './yeu-cau-ban-sao.module.css';
import type { CopyRequest, Defaults } from './types';

function useAct(id: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const act = async (action: 'approve' | 'decline' | 'revoke', body?: object) => {
    setBusy(true);
    setProblem(null);
    const reply = await sendTo('yeu-cau-ban-sao', 'POST', `${id}/${action}`, body);
    setBusy(false);
    if (reply.ok) router.refresh();
    else setProblem(reply.problem);
  };
  return { busy, problem, setProblem, act };
}

/** Duyệt hoặc từ chối một yêu cầu đang chờ. */
export function Decide({ request, defaults }: { request: CopyRequest; defaults: Defaults }) {
  const { id, person } = request;
  const { busy, problem, setProblem, act } = useAct(id);
  const [open, setOpen] = useState<'approve' | 'decline' | null>(null);
  const fields = problem?.fields ?? {};
  const known = ['days', 'downloads', 'reason'].some((name) => name in fields);
  const toggle = (which: 'approve' | 'decline') => {
    setProblem(null);
    setOpen(open === which ? null : which);
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (open === 'approve') void act('approve', { days: Number(form.get('days')), downloads: Number(form.get('downloads')) });
    else void act('decline', { reason: String(form.get('reason') ?? '') });
  };
  return (
    <div className={styles.decide}>
      <div className="row-buttons">
        <button type="button" aria-expanded={open === 'approve'} onClick={() => toggle('approve')} aria-label={`Duyệt yêu cầu của ${person.name}`}>Duyệt</button>
        <button type="button" aria-expanded={open === 'decline'} onClick={() => toggle('decline')} aria-label={`Từ chối yêu cầu của ${person.name}`}>Từ chối</button>
      </div>
      {open && (
        <form onSubmit={submit} noValidate className={styles.form} aria-label={open === 'approve' ? 'Duyệt yêu cầu' : 'Từ chối yêu cầu'}>
          {open === 'approve' ? (
            <>
              {request.readOnly && (
                <p className="notice">Tài liệu này được đặt chỉ đọc trên cổng. Duyệt là đưa cả tệp cho người xin.</p>
              )}
              <div className="grid">
                <Field id={`han-${id}`} label="Tải được trong (ngày)" hint={`Từ 1 đến ${defaults.maxDays}`} error={fields.days}>
                  {(aria) => <input {...aria} name="days" type="number" min={1} max={defaults.maxDays} defaultValue={defaults.days} />}
                </Field>
                <Field id={`lan-${id}`} label="Số lần tải tối đa" hint={`Từ 1 đến ${defaults.maxDownloads}`} error={fields.downloads}>
                  {(aria) => <input {...aria} name="downloads" type="number" min={1} max={defaults.maxDownloads} defaultValue={defaults.downloads} />}
                </Field>
              </div>
            </>
          ) : (
            <Field id={`ly-do-${id}`} label="Lý do từ chối" hint="Bạn đọc sẽ thấy lý do này. Tối đa 1.000 ký tự." error={fields.reason}>
              {(aria) => <textarea {...aria} name="reason" rows={3} maxLength={1000} required />}
            </Field>
          )}
          <div className="row-buttons">
            <button type="submit" className="main" disabled={busy}>{open === 'approve' ? 'Duyệt và báo bạn đọc' : 'Gửi lời từ chối'}</button>
            <button type="button" disabled={busy} onClick={() => toggle(open)}>Thôi</button>
          </div>
        </form>
      )}
      {problem && !known && <p className="bad" role="alert">{explain(problem)}</p>}
    </div>
  );
}

export function Revoke({ id, name }: { id: string; name: string }) {
  const { busy, problem, act } = useAct(id);
  const revoke = () => {
    if (window.confirm(`Thu hồi bản sao đã duyệt cho ${name}? Họ sẽ không tải thêm được nữa. Tệp đã tải về máy thì không lấy lại được.`)) void act('revoke');
  };
  return (
    <div>
      <button type="button" disabled={busy} onClick={revoke} aria-label={`Thu hồi bản sao của ${name}`}>Thu hồi</button>
      {problem && <p className="bad" role="alert">{explain(problem)}</p>}
    </div>
  );
}
