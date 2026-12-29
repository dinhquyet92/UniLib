'use client';
import type { FormEvent } from 'react';
import styles from './bao-cao-thu-vien.module.css';
import { Message } from './message';
import type { Collection } from './types';
import { useSave } from './use-save';

export function CollectionForm({ collections }: { collections: readonly Collection[] }) {
  const { busy, fields, error, done, save } = useSave();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void save('PUT', 'collections', { ids: new FormData(event.currentTarget).getAll('ids') }, 'Đã lưu bộ sưu tập nội sinh.');
  };
  return (
    <form onSubmit={submit} noValidate className={styles.box} aria-label="Bộ sưu tập nội sinh">
      <h2>Bộ sưu tập nội sinh</h2>
      <p className={styles.sub}>Chọn bộ sưu tập chứa tài liệu do trường làm ra. Bộ con được tính theo.</p>
      {collections.map(({ id, code, name, internal }) => (
        <label key={id} className={styles.check}><input type="checkbox" name="ids" value={id} defaultChecked={internal} /><span>{name} ({code})</span></label>
      ))}
      <Message error={fields.ids ?? error} done={done} />
      <button type="submit" className="main" disabled={busy}>Lưu bộ sưu tập nội sinh</button>
    </form>
  );
}
