'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, type Problem, sendTo } from '../../lib/send';
import styles from './bao-quan.module.css';
import { ACTION_LABEL, type Action, type Failure } from './types';

/** Kiểm lại ngay và ghi cách đã xử lý một tệp hỏng. Kết quả kiểm lại do worker ghi, nên trang chỉ báo "đã xếp hàng". */
export function FailureActions({ file }: { file: Failure }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [done, setDone] = useState('');
  const failed = file.state === 'mismatch' || file.state === 'missing';
  const actions = (Object.keys(ACTION_LABEL) as Action[]).filter((action) => action !== 'reprocessed' || file.role === 'reading');
  const fields = problem?.fields ?? {};

  const recheck = async () => {
    setBusy(true);
    setProblem(null);
    setDone('');
    const reply = await sendTo('bao-quan', 'POST', `fixity/files/${file.id}/recheck`);
    setBusy(false);
    if (!reply.ok) return setProblem(reply.problem);
    setDone('Đã xếp hàng kiểm lại; kết quả có sau ít phút.');
    router.refresh();
  };
  const resolve = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setProblem(null);
    const reply = await sendTo('bao-quan', 'POST', `fixity/files/${file.id}/resolve`, { action: form.get('action'), reason: form.get('reason') });
    setBusy(false);
    if (!reply.ok) return setProblem(reply.problem);
    setOpen(false);
    router.refresh();
  };
  if (file.state === 'lost') return <span>—</span>;
  const name = `${file.title}, ${file.role === 'original' ? 'bản gốc' : 'bản đọc'}`;
  return (
    <div className={styles.actions}>
      <div className="row-buttons">
        <button type="button" disabled={busy || file.recheckPending} onClick={recheck} aria-label={`Kiểm lại ${name}`}>Kiểm lại</button>
        {failed && (
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} aria-label={`Ghi cách xử lý ${name}`}>Ghi cách xử lý</button>
        )}
      </div>
      {open && (
        <form onSubmit={resolve} noValidate className={styles.form} aria-label={`Cách xử lý ${name}`}>
          <Field id={`cach-${file.id}`} label="Cách đã xử lý" error={fields.action}>
            {(aria) => (
              <select {...aria} name="action" defaultValue={actions[0]}>
                {actions.map((action) => <option key={action} value={action}>{ACTION_LABEL[action]}</option>)}
              </select>
            )}
          </Field>
          <Field id={`ly-do-${file.id}`} label="Lý do hoặc cách đã làm" hint="Bắt buộc, tối đa 1.000 ký tự. Được ghi vào nhật ký." error={fields.reason}>
            {(aria) => <textarea {...aria} name="reason" rows={3} maxLength={1000} required />}
          </Field>
          <p className="hint">Đã khôi phục hoặc đã dựng lại thì tệp vẫn báo hỏng cho tới khi việc kiểm lại thấy đúng. Chấp nhận mất thì không kiểm nữa.</p>
          <div className="row-buttons">
            <button type="submit" className="main" disabled={busy}>Lưu cách xử lý</button>
            <button type="button" disabled={busy} onClick={() => setOpen(false)}>Thôi</button>
          </div>
        </form>
      )}
      {done && <p role="status" className="good">{done}</p>}
      {problem && !problem.fields && <p className="bad" role="alert">{explain(problem)}</p>}
    </div>
  );
}
