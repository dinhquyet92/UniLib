'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, sendTo } from '../../lib/send';
import styles from './thong-bao.module.css';
import { LANG_NAMES, type Wording } from './types';

/** Sửa một mẫu thư ở một ngôn ngữ. Bản xem thử do máy chủ dựng từ bản đã lưu, nên đúng như thư gửi đi. */
export function TemplateForm({ template, wording }: { template: string; wording: Wording }) {
  const router = useRouter();
  const { lang } = wording;
  const [form, setForm] = useState({ subject: wording.subject, body: wording.body });
  const [shown, setShown] = useState(wording);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  // Máy chủ trả bản mới sau khi lưu hay dùng lại mẫu gốc.
  if (shown !== wording) {
    setShown(wording);
    if (wording.subject !== shown.subject || wording.body !== shown.body) setForm({ subject: wording.subject, body: wording.body });
  }
  const dirty = form.subject !== wording.subject || form.body !== wording.body;
  const run = async (method: 'PUT' | 'DELETE', done: string) => {
    setBusy(true);
    setErrors({});
    setProblem('');
    setMessage('');
    const sent = await sendTo('thong-bao', method, `templates/${template}/${lang}`, method === 'PUT' ? form : undefined);
    setBusy(false);
    if (sent.ok) {
      setMessage(done);
      router.refresh();
    } else if (sent.problem.fields) setErrors(sent.problem.fields);
    else setProblem(explain(sent.problem));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run('PUT', 'Đã lưu. Thư gửi từ giờ dùng mẫu này.');
  };
  return (
    <form className="panel" onSubmit={submit} noValidate aria-labelledby={`${lang}-ten`}>
      <h2 id={`${lang}-ten`}>{LANG_NAMES[lang]}</h2>
      <Field id={`${lang}-tieu-de`} label="Tiêu đề" error={errors.subject}>
        {(aria) => <input {...aria} lang={lang} value={form.subject} maxLength={200} onChange={(event) => setForm({ ...form, subject: event.target.value })} autoComplete="off" />}
      </Field>
      <Field id={`${lang}-noi-dung`} label="Nội dung" error={errors.body} hint="Chữ thường. Để một dòng trống giữa hai đoạn.">
        {(aria) => <textarea {...aria} lang={lang} rows={9} value={form.body} maxLength={5000} onChange={(event) => setForm({ ...form, body: event.target.value })} />}
      </Field>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <p role="status" className="good">{message}</p>
      <div className="row-buttons">
        <button type="submit" className="main" disabled={busy || !dirty}>Lưu</button>
        {wording.custom && (
          <button type="button" disabled={busy} onClick={() => {
            if (window.confirm('Bỏ bản đã sửa và dùng lại mẫu gốc?')) void run('DELETE', 'Đã dùng lại mẫu gốc.');
          }}>Dùng lại mẫu gốc</button>
        )}
      </div>
      <details>
        <summary>Xem thử bản đã lưu</summary>
        <div className={styles.preview} lang={lang}>
          <strong>{wording.preview.subject}</strong>
          <p>{wording.preview.text}</p>
        </div>
      </details>
    </form>
  );
}
