'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { when } from '../../lib/cataloging';
import { explain, sendTo } from '../../lib/send';
import styles from './sis.module.css';
import type { Client } from './types';

/** Hệ thống được hỏi bạn đọc còn nợ không. Khoá bí mật của chúng nằm ở máy chủ đăng nhập của trường, không đi qua đây. */
export function Clients({ clients }: { clients: readonly Client[] }) {
  const router = useRouter();
  const [form, setForm] = useState({ clientId: '', name: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (method: 'POST' | 'PUT' | 'DELETE', path: string, body: object | undefined, done: string) => {
    setBusy(true);
    setErrors({});
    setProblem('');
    setMessage('');
    const sent = await sendTo('dao-tao', method, path, body);
    setBusy(false);
    if (!sent.ok) {
      setErrors(sent.problem.fields ?? {});
      setProblem(sent.problem.fields ? '' : explain(sent.problem));
      return false;
    }
    setMessage(done);
    router.refresh();
    return true;
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (await run('POST', 'clients', form, `Đã thêm “${form.name.trim()}”.`)) setForm({ clientId: '', name: '' });
  };
  return (
    <>
      <p role="status" className="good">{message}</p>
      {problem && <p className="bad" role="alert">{problem}</p>}
      {clients.length === 0 && <p className="empty">Chưa có hệ thống nào.</p>}
      {clients.map(({ id, clientId, name, enabled, lastUsedAt }) => (
        <section key={id} className={`panel ${styles.client}`} aria-labelledby={`${id}-ten`}>
          <div className="online-head">
            <h2 id={`${id}-ten`}>{name}</h2>
            <span className={enabled ? 'tag public' : 'tag'}>{enabled ? 'Đang bật' : 'Đang tắt'}</span>
          </div>
          <p className={styles.id}>Client id: <code>{clientId}</code></p>
          <p className="muted">{lastUsedAt ? `Hỏi gần nhất khoảng ${when(lastUsedAt)}.` : 'Chưa hỏi lần nào.'}</p>
          <div className={`row-buttons ${styles.buttons}`}>
            <button type="button" disabled={busy} onClick={() => void run('PUT', `clients/${id}`, { name, enabled: !enabled }, enabled ? `Đã tắt “${name}”.` : `Đã bật “${name}”.`)}>{enabled ? 'Tắt' : 'Bật'}</button>
            <button type="button" disabled={busy} onClick={() => {
              if (window.confirm(`Xoá “${name}”? Hệ thống này sẽ không hỏi được nữa.`)) void run('DELETE', `clients/${id}`, undefined, `Đã xoá “${name}”.`);
            }}>Xoá</button>
          </div>
        </section>
      ))}
      <section className="panel" aria-labelledby="them">
        <h2 id="them">Thêm hệ thống</h2>
        <form onSubmit={add} noValidate>
          <div className="grid">
            <Field id="moi-ten" label="Tên hệ thống" error={errors.name}>
              {(aria) => <input {...aria} value={form.name} maxLength={100} autoComplete="off" onChange={(event) => setForm({ ...form, name: event.target.value })} />}
            </Field>
            <Field id="moi-id" label="Client id" error={errors.clientId} hint="Của ứng dụng loại M2M trên WSO2, đã được cấp scope clearance:read">
              {(aria) => <input {...aria} value={form.clientId} maxLength={200} autoComplete="off" spellCheck={false} onChange={(event) => setForm({ ...form, clientId: event.target.value })} />}
            </Field>
          </div>
          <button type="submit" className="main" disabled={busy}>Thêm hệ thống</button>
        </form>
      </section>
    </>
  );
}
