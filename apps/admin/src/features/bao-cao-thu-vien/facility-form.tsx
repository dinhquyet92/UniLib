'use client';
import type { FormEvent } from 'react';
import { Field } from '../../components/field';
import styles from './bao-cao-thu-vien.module.css';
import { Message } from './message';
import { type Facility, number, NUMBERS } from './types';
import { useSave } from './use-save';

const KEYS = Object.keys(NUMBERS) as (keyof typeof NUMBERS)[];

/** Số liệu nhập tay của một cơ sở trong một năm. Ô trống là chưa có số liệu, khác với 0. */
export function FacilityForm({ facility, year }: { facility: Facility; year: number }) {
  const { busy, fields, error, done, save } = useSave();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    // Nhận cả dấu phẩy thập phân. Chữ không phải số thì gửi nguyên để API báo đúng ô.
    const values = Object.fromEntries(KEYS.map((key) => {
      const text = String(form.get(key) ?? '').trim().replace(',', '.');
      return [key, text === '' ? null : Number.isNaN(Number(text)) ? text : Number(text)];
    }));
    void save('PUT', `facilities/${facility.libraryId}`, { ...values, year, version: facility.version }, `Đã lưu số liệu ${year} của ${facility.name}.`);
  };
  return (
    <form onSubmit={submit} noValidate className={styles.box} aria-label={`Số liệu của ${facility.name}`}>
      <h2>{facility.name}</h2>
      <p className={styles.sub}>Đang lưu hành {number(facility.copies)} bản in (tự đếm). Để trống ô nào là chưa có số liệu.</p>
      <div className="grid">
        {KEYS.map((key) => (
          <Field key={key} id={`${facility.code}-${key}`} label={NUMBERS[key]} error={fields[key]}>
            {(aria) => <input {...aria} name={key} inputMode="decimal" defaultValue={facility[key] ?? ''} autoComplete="off" />}
          </Field>
        ))}
      </div>
      <Message error={error} done={done} />
      <button type="submit" className="main" disabled={busy}>Lưu số liệu</button>
    </form>
  );
}
