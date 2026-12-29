'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, type Problem, sendTo } from '../../lib/send';
import styles from './du-lieu-ca-nhan.module.css';
import { COUNTER_KINDS, KIND } from './types';

/** Ghi giúp yêu cầu của người đến quầy. Thủ thư đã kiểm giấy tờ; hệ thống không lưu ảnh giấy tờ. */
export function CounterForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const fields = problem?.fields ?? {};
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setProblem(null);
    const reply = await sendTo<{ id?: string; request?: { id: string } }>('du-lieu-ca-nhan', 'POST', 'requests', {
      code: String(form.get('code') ?? '').trim(),
      kind: String(form.get('kind') ?? ''),
      detail: String(form.get('detail') ?? ''),
    });
    setBusy(false);
    if (!reply.ok) return setProblem(reply.problem);
    const id = reply.data.id ?? reply.data.request?.id;
    router.push(id ? `/du-lieu-ca-nhan/${id}` : '/du-lieu-ca-nhan');
    router.refresh();
  };
  const say = (): string | null => {
    if (!problem || Object.keys(fields).length) return null;
    if (problem.status === 404) return 'Không có hồ sơ nào mang mã này, hoặc tính năng chưa bật cho trường này.';
    if (problem.status === 409) return problem.message ?? 'Người này đã có yêu cầu cùng loại đang mở, hoặc bạn đang ghi yêu cầu cho chính mình.';
    return explain(problem);
  };
  const text = say();
  return (
    <form onSubmit={submit} noValidate className={styles.form} aria-label="Ghi yêu cầu tại quầy">
      <p className="notice">Chỉ ghi khi bạn đã đối chiếu giấy tờ của người đến quầy. Hệ thống không lưu ảnh hay bản sao giấy tờ; đừng chụp hay dán vào ô bên dưới.</p>
      <Field id="quay-ma" label="Mã sinh viên hoặc cán bộ" error={fields.code}>
        {(aria) => <input {...aria} name="code" maxLength={100} autoComplete="off" required />}
      </Field>
      <Field id="quay-loai" label="Loại yêu cầu" error={fields.kind}>
        {(aria) => (
          <select {...aria} name="kind" defaultValue="rectify">
            {COUNTER_KINDS.map((value) => <option key={value} value={value}>{KIND[value]}</option>)}
          </select>
        )}
      </Field>
      <Field id="quay-nd" label="Người đó yêu cầu gì" hint="Tóm tắt ngắn. Không ghi số giấy tờ, địa chỉ hay thông tin không cần thiết." error={fields.detail}>
        {(aria) => <textarea {...aria} name="detail" rows={4} maxLength={2000} />}
      </Field>
      {text && <p className="bad" role="alert">{text}</p>}
      <div className="row-buttons">
        <button type="submit" className="main" disabled={busy}>Ghi yêu cầu</button>
        <a className="button" href="/du-lieu-ca-nhan">Huỷ</a>
      </div>
    </form>
  );
}
