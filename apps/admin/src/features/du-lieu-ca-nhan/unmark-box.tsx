'use client';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, sendTo } from '../../lib/send';
import styles from './du-lieu-ca-nhan.module.css';

/** Gỡ dấu "đã xoá" khi người đó quay lại học (mã học viên cũ dùng lại được). */
export function UnmarkBox() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(new FormData(form).get('code') ?? '').trim();
    if (!code) return;
    if (!window.confirm(`Gỡ dấu đã xoá của mã ${code}? Người này sẽ nhập học lại được bằng mã đó. Dữ liệu đã xoá không khôi phục.`)) return;
    setBusy(true);
    setMessage(null);
    const reply = await sendTo('du-lieu-ca-nhan', 'POST', 'identities/unmark', { code });
    setBusy(false);
    if (reply.ok) {
      setMessage({ ok: true, text: `Đã gỡ dấu đã xoá của mã ${code}.` });
      form.reset();
    } else setMessage({ ok: false, text: reply.problem.status === 404 ? 'Mã này không có dấu đã xoá.' : explain(reply.problem) });
  };
  return (
    <section className={styles.box} aria-labelledby="go-dau">
      <h2 id="go-dau">Gỡ dấu đã xoá</h2>
      <p className={styles.sub}>Dùng khi người đã xoá dữ liệu quay lại học và dùng lại mã cũ.</p>
      <form onSubmit={submit} noValidate>
        <Field id="go-dau-ma" label="Mã sinh viên hoặc cán bộ">
          {(aria) => <input {...aria} name="code" maxLength={100} autoComplete="off" required />}
        </Field>
        <button type="submit" disabled={busy}>Gỡ dấu</button>
      </form>
      {message && <p className={message.ok ? 'good' : 'bad'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
    </section>
  );
}
