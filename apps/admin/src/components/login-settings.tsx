'use client';
import { type FormEvent, useState } from 'react';
import { explain, sendTo } from '../lib/send';
import type { LoginView } from '../lib/tenant-admin';
import { Field } from './field';
import styles from './tenant-admin.module.css';

/** Đổi một trong các mục này thì mọi người phải đăng nhập lại; sai thì không ai vào được. */
const RISKY = ['issuer', 'webClientId', 'adminClientId', 'secondFactors'] as const;

export function LoginSettings({ initial }: { initial: LoginView }) {
  const [saved, setSaved] = useState(initial);
  const [form, setForm] = useState({ ...initial, secondFactors: initial.secondFactors.join('\n') });
  const [confirmed, setConfirmed] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const factors = form.secondFactors.split('\n').map((v) => v.trim()).filter(Boolean);
  const risky = RISKY.some((key) => (key === 'secondFactors' ? factors.join('\n') !== saved.secondFactors.join('\n') : form[key].trim() !== saved[key]));
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem('');
    setMessage('');
    const sent = await sendTo<LoginView & { changed: string[] }>('quan-tri-truong', 'PUT', 'login', { ...form, secondFactors: factors, confirmed });
    setBusy(false);
    if (sent.ok) {
      setErrors({});
      setSaved(sent.data);
      setForm({ ...sent.data, secondFactors: sent.data.secondFactors.join('\n') });
      setConfirmed(false);
      setMessage(sent.data.changed.length ? 'Đã lưu. Có hiệu lực trong khoảng 1 phút, ở lần đăng nhập kế tiếp.' : 'Không có gì thay đổi.');
    } else if (sent.problem.fields) setErrors(sent.problem.fields);
    else setProblem(sent.problem.status === 409 && sent.problem.message ? sent.problem.message : explain(sent.problem));
  };
  return (
    <form className="panel" onSubmit={submit} noValidate>
      <div className="grid">
        <Field id="issuer" label="Máy chủ định danh (issuer)" error={errors.issuer} hint="Đúng như giá trị iss trong token của WSO2">
          {(aria) => <input {...aria} value={form.issuer} onChange={set('issuer')} autoComplete="off" spellCheck={false} />}
        </Field>
        <Field id="web" label="Mã ứng dụng của cổng bạn đọc" error={errors.webClientId}>
          {(aria) => <input {...aria} value={form.webClientId} onChange={set('webClientId')} autoComplete="off" spellCheck={false} />}
        </Field>
        <Field id="admin" label="Mã ứng dụng của phần quản trị" error={errors.adminClientId}>
          {(aria) => <input {...aria} value={form.adminClientId} onChange={set('adminClientId')} autoComplete="off" spellCheck={false} />}
        </Field>
        <Field id="claim" label="Claim chứa mã sinh viên, cán bộ" error={errors.codeClaim} hint="Dùng để nối tài khoản đăng nhập với hồ sơ ở lần đầu">
          {(aria) => <input {...aria} value={form.codeClaim} onChange={set('codeClaim')} autoComplete="off" spellCheck={false} />}
        </Field>
        <Field id="scope" label="Scope" error={errors.scope} hint="Các từ cách nhau bởi dấu cách, phải có openid">
          {(aria) => <input {...aria} value={form.scope} onChange={set('scope')} autoComplete="off" spellCheck={false} />}
        </Field>
        <Field id="amr" label="Giá trị amr của bước xác thực thứ hai" error={errors.secondFactors}
          hint="Mỗi dòng một giá trị. Phần quản trị chỉ cho vào khi token có một trong các giá trị này">
          {(aria) => <textarea {...aria} rows={3} value={form.secondFactors} onChange={set('secondFactors')} spellCheck={false} />}
        </Field>
      </div>
      {risky && (
        <div className={`notice ${styles.notice}`} role="note">
          <p>Đổi máy chủ định danh, mã ứng dụng hay bước hai thì mọi người phải đăng nhập lại. Nếu sai, không ai vào được, kể cả bạn;
            khi đó chỉ người vận hành sửa được bằng lệnh. Mật khẩu của ứng dụng mới phải được người vận hành đặt trước.</p>
          <label className={styles.check}>
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} aria-invalid={errors.confirmed ? true : undefined} />
            <span>Tôi đã thử cấu hình mới trên máy chủ định danh của trường</span>
          </label>
          {errors.confirmed && <p className="error">{errors.confirmed}</p>}
        </div>
      )}
      {problem && <p className="bad" role="alert">{problem}</p>}
      <p role="status" className="good">{message}</p>
      <button type="submit" className="main" disabled={busy || (risky && !confirmed)}>Lưu</button>
    </form>
  );
}
