'use client';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { Message } from '../bao-cao-thu-vien/message';
import { useSave } from '../bao-cao-thu-vien/use-save';
import type { Delivery, Item } from './types';

/** Chọn gửi toàn văn MỘT cuốn, bắt buộc có căn cứ của chính cuốn đó. */
export function FulltextChoice({ delivery, item }: { delivery: Delivery; item: Item }) {
  const [open, setOpen] = useState(false);
  const { busy, fields, error, done, save } = useSave();
  const path = `deliveries/${delivery.id}/items/${item.id}`;
  if (item.basis) {
    return (
      <>
        <p>Kèm toàn văn. Căn cứ: {item.basis}</p>
        <button type="button" disabled={busy} aria-label={`Bỏ toàn văn: ${item.title}`} onClick={() => void save('PUT', path, { basis: null, version: delivery.version })}>Bỏ toàn văn</button>
        <Message error={error} done={done} />
      </>
    );
  }
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (await save('PUT', path, { basis: String(new FormData(event.currentTarget).get('basis') ?? ''), version: delivery.version })) setOpen(false);
  };
  return (
    <>
      <button type="button" aria-expanded={open} aria-label={`Gửi kèm toàn văn: ${item.title}`} onClick={() => setOpen(!open)}>Gửi kèm toàn văn</button>
      {open && (
        <form onSubmit={submit} noValidate aria-label={`Căn cứ gửi toàn văn ${item.title}`}>
          <Field id={`cc-${item.id}`} label="Căn cứ của cuốn này" hint="Ví dụ: tác giả đồng ý bằng văn bản số mấy, ngày nào." error={fields.basis}>
            {(aria) => <textarea {...aria} name="basis" rows={3} maxLength={1000} />}
          </Field>
          <button type="submit" className="main" disabled={busy}>Chọn gửi toàn văn</button>
        </form>
      )}
      <Message error={error} done={done} />
    </>
  );
}
