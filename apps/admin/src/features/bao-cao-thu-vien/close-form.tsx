'use client';
import type { FormEvent } from 'react';
import { Field } from '../../components/field';
import styles from './bao-cao-thu-vien.module.css';
import { Message } from './message';
import { useSave } from './use-save';

/** Chốt báo cáo năm. Đã có bản chốt thì phải nêu lý do; bản cũ luôn được giữ. */
export function CloseForm({ year, revision }: { year: number; revision: number }) {
  const { busy, fields, error, done, save } = useSave();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const reason = String(new FormData(form).get('reason') ?? '');
    if (await save('POST', 'reports', { year, revision, reason }, `Đã chốt báo cáo năm ${year}.`)) form.reset();
  };
  return (
    <form onSubmit={submit} noValidate className={styles.narrow} aria-label="Chốt báo cáo">
      <p className={styles.sub}>Chốt là lưu lại số liệu và ngưỡng lúc này, kèm tên người chốt. Bản đã chốt không sửa được.</p>
      {revision > 0 && (
        <Field id="ly-do-chot" label="Lý do chốt lại" error={fields.reason}>
          {(aria) => <textarea {...aria} name="reason" rows={2} maxLength={1000} />}
        </Field>
      )}
      <Message error={error} done={done} />
      <button type="submit" className="main" disabled={busy}>{revision ? `Chốt bản ${revision + 1}` : `Chốt báo cáo năm ${year}`}</button>
    </form>
  );
}
