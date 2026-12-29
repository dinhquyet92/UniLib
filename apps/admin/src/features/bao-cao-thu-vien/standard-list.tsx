'use client';
import { type FormEvent, useState } from 'react';
import { Tag } from '@unilib/ui';
import { Field } from '../../components/field';
import styles from './bao-cao-thu-vien.module.css';
import { Message } from './message';
import { day, number, type Standard } from './types';
import { useSave } from './use-save';

interface Named { readonly key: string; readonly label: string; readonly unit: string }

function read(form: HTMLFormElement) {
  const data = new FormData(form);
  const threshold = String(data.get('threshold') ?? '').trim().replace(',', '.');
  return { indicator: data.get('indicator'), document: data.get('document'), clause: data.get('clause'), appliesFrom: data.get('appliesFrom'), threshold: threshold === '' ? null : Number(threshold) };
}

function Inputs({ id, unit, standard, fields }: { id: string; unit?: string; standard?: Standard; fields: Record<string, string> }) {
  return (
    <>
      <Field id={`${id}-vb`} label="Văn bản" error={fields.document}>{(aria) => <input {...aria} name="document" maxLength={200} defaultValue={standard?.document} />}</Field>
      <Field id={`${id}-dk`} label="Điều khoản" error={fields.clause}>{(aria) => <input {...aria} name="clause" maxLength={100} defaultValue={standard?.clause} />}</Field>
      <Field id={`${id}-ng`} label={unit ? `Ngưỡng (${unit})` : 'Ngưỡng'} error={fields.threshold}>{(aria) => <input {...aria} name="threshold" inputMode="decimal" defaultValue={standard?.threshold} />}</Field>
      <Field id={`${id}-ad`} label="Áp dụng từ" error={fields.appliesFrom}>{(aria) => <input {...aria} type="date" name="appliesFrom" defaultValue={standard?.appliesFrom} />}</Field>
    </>
  );
}

function Row({ standard, name }: { standard: Standard; name: Named }) {
  const [editing, setEditing] = useState(false);
  const { busy, fields, error, done, save, clear } = useSave();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (await save('PUT', `standards/${standard.id}`, { ...read(event.currentTarget), version: standard.version }, 'Đã lưu. Ngưỡng này cần được đối chiếu lại.')) setEditing(false);
  };
  return (
    <li>
      <h3>{name.label}</h3>
      <p><strong>{number(standard.threshold)} {name.unit}</strong>, {standard.document}, {standard.clause}, áp dụng từ {day(standard.appliesFrom)}</p>
      <p>{standard.confirmedAt
        ? <><Tag tone="ok">Đã đối chiếu</Tag> {standard.confirmedBy}, {day(standard.confirmedAt)}</>
        : <Tag tone="warn">Chưa đối chiếu</Tag>}</p>
      <div className="row-buttons">
        {!standard.confirmedAt && (
          <button type="button" disabled={busy} aria-label={`Xác nhận đã đối chiếu: ${name.label}`} onClick={() => {
            if (window.confirm(`Bạn đã đọc ${standard.clause} của ${standard.document} và thấy ngưỡng đúng là ${number(standard.threshold)} ${name.unit}? Tên bạn được ghi lại.`)) {
              void save('POST', `standards/${standard.id}/confirm`, { version: standard.version }, 'Đã ghi nhận bạn đối chiếu ngưỡng này.');
            }
          }}>Xác nhận đã đối chiếu</button>
        )}
        <button type="button" aria-expanded={editing} aria-label={`Sửa ngưỡng: ${name.label}`} onClick={() => { clear(); setEditing(!editing); }}>Sửa</button>
      </div>
      {editing && (
        <form onSubmit={submit} noValidate className={styles.narrow} aria-label={`Sửa ngưỡng ${name.label}`}>
          <Inputs id={standard.id} unit={name.unit} standard={standard} fields={fields} />
          <button type="submit" className="main" disabled={busy}>Lưu ngưỡng</button>
        </form>
      )}
      <Message error={error} done={done} />
    </li>
  );
}

export function StandardList({ standards, indicators }: { standards: readonly Standard[]; indicators: readonly Named[] }) {
  const { busy, fields, error, done, save } = useSave();
  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (await save('POST', 'standards', read(form), 'Đã thêm ngưỡng mới, chưa đối chiếu.')) form.reset();
  };
  return (
    <>
      <ul className={styles.list}>
        {standards.map((standard) => <Row key={standard.id} standard={standard} name={indicators.find(({ key }) => key === standard.indicator)!} />)}
      </ul>
      <section className={styles.box} aria-labelledby="them-nguong">
        <h2 id="them-nguong">Thêm ngưỡng theo văn bản mới</h2>
        <p className={styles.sub}>Dùng khi văn bản mới thay văn bản cũ. Báo cáo của năm trước ngày áp dụng vẫn theo ngưỡng cũ.</p>
        <form onSubmit={add} noValidate className={styles.narrow} aria-label="Thêm ngưỡng">
          <Field id="them-cs" label="Chỉ số" error={fields.indicator}>
            {(aria) => <select {...aria} name="indicator">{indicators.map(({ key, label, unit }) => <option key={key} value={key}>{label} ({unit})</option>)}</select>}
          </Field>
          <Inputs id="them" fields={fields} />
          <Message error={error} done={done} />
          <button type="submit" className="main" disabled={busy}>Thêm ngưỡng</button>
        </form>
      </section>
    </>
  );
}
