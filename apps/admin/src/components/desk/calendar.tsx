'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { date, deskSend, nameOf } from '../../lib/desk-client';
import { explain, type Problem } from '../../lib/send';
import { Field } from '../field';
import type { Library } from './checkout';

export interface ClosedDay { day: string; note: string | null }

const REPEATS: [string, string, number[] | undefined][] = [
  ['all', 'Mọi ngày trong khoảng', undefined],
  ['sun', 'Chỉ các Chủ nhật', [0]],
  ['weekend', 'Chỉ thứ Bảy và Chủ nhật', [6, 0]],
];

export function LibraryCalendar({ libraries, libraryId, days, manager }: { libraries: Library[]; libraryId: string; days: ClosedDay[]; manager: boolean }) {
  const router = useRouter();
  const [values, setValues] = useState({ where: libraryId, from: '', to: '', repeat: 'all', note: '' });
  const [problem, setProblem] = useState<Problem | null>(null);
  const [done, setDone] = useState('');
  const set = (change: Partial<typeof values>) => { setValues({ ...values, ...change }); setDone(''); };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const { where, from, to, repeat, note } = values;
    const weekdays = REPEATS.find(([key]) => key === repeat)?.[2];
    const reply = await deskSend<{ days: number; movedLoans: number }>('POST', 'calendar', { libraryId: where || null, from, to, note, weekdays });
    if (!reply.ok) return setProblem(reply.problem);
    setProblem(null);
    setDone(`Đã ghi ${reply.data.days} ngày nghỉ${reply.data.movedLoans ? `, lùi hạn trả của ${reply.data.movedLoans} lượt đang mượn` : ''}.`);
    router.refresh();
  };
  const remove = async (day: string) => {
    const reply = await deskSend<{ days: number }>('POST', 'calendar/remove', { libraryId, from: day, to: day });
    if (!reply.ok) return setProblem(reply.problem);
    setProblem(null);
    setDone(`Đã bỏ ngày nghỉ ${date(day)}.`);
    router.refresh();
  };

  return (
    <>
      {manager && (
        <form className="panel" onSubmit={add} aria-labelledby="them-ngay-nghi">
          <h2 id="them-ngay-nghi">Thêm ngày nghỉ</h2>
          <p className="hint">Hạn trả và hạn lấy sách rơi vào ngày nghỉ sẽ lùi sang ngày mở cửa kế tiếp. Ngày nghỉ không tính tiền phạt.</p>
          <div className="grid">
            <Field id="nghi-co-so" label="Cơ sở" error={problem?.fields?.libraryId}>
              {(aria) => (
                <select {...aria} value={values.where} onChange={(e) => set({ where: e.target.value })}>
                  <option value="">Mọi cơ sở</option>
                  {libraries.map(({ id, name }) => <option key={id} value={id}>{nameOf(name)}</option>)}
                </select>
              )}
            </Field>
            <Field id="nghi-tu" label="Từ ngày" error={problem?.fields?.from}>
              {(aria) => <input {...aria} type="date" required value={values.from} onChange={(e) => set({ from: e.target.value })} />}
            </Field>
            <Field id="nghi-den" label="Đến ngày" hint="Để trống nếu chỉ nghỉ một ngày." error={problem?.fields?.to}>
              {(aria) => <input {...aria} type="date" value={values.to} onChange={(e) => set({ to: e.target.value })} />}
            </Field>
            <Field id="nghi-lap" label="Áp cho">
              {(aria) => (
                <select {...aria} value={values.repeat} onChange={(e) => set({ repeat: e.target.value })}>
                  {REPEATS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              )}
            </Field>
            <Field id="nghi-ghi-chu" label="Ghi chú">
              {(aria) => <input {...aria} maxLength={200} value={values.note} onChange={(e) => set({ note: e.target.value })} />}
            </Field>
          </div>
          <button type="submit" className="main">Ghi ngày nghỉ</button>
        </form>
      )}
      {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
      <p role="status" className="good">{done}</p>
      {days.length === 0 ? <p className="empty">Chưa có ngày nghỉ nào: thư viện được tính là mở mọi ngày.</p> : (
        <div className="scroll" tabIndex={0} role="region" aria-label="Ngày nghỉ">
          <table>
            <thead><tr><th scope="col">Ngày</th><th scope="col">Ghi chú</th><td /></tr></thead>
            <tbody>
              {days.map(({ day, note }) => (
                <tr key={day}>
                  <th scope="row">{date(day)}</th>
                  <td>{note}</td>
                  <td>{manager && <button type="button" aria-label={`Bỏ ngày nghỉ ${date(day)}`} onClick={() => remove(day)}>Bỏ</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
