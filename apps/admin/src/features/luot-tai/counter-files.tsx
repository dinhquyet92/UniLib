'use client';
import { useState } from 'react';
import { Field } from '../../components/field';

const REPORTS = [
  ['ir', 'Từng tài liệu (IR)'], ['tr', 'Từng sách, tạp chí, luận văn (TR)'], ['pr', 'Cả kho, theo loại tài liệu (PR)'], ['dr', 'Từng bộ sưu tập (DR)'],
] as const;

/** Tải báo cáo COUNTER 5.1 của một năm; năm nay thì tới tháng này. */
export function CounterFiles({ thisMonth }: { thisMonth: string }) {
  const now = Number(thisMonth.slice(0, 4));
  const [year, setYear] = useState(now);
  const period = `begin_date=${year}-01&end_date=${year === now ? thisMonth : `${year}-12`}`;
  return (
    <section className="panel" aria-labelledby="counter51">
      <h2 id="counter51">Báo cáo COUNTER 5.1</h2>
      <Field id="lt-nam" label="Năm">
        {(aria) => (
          <select {...aria} value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {[0, 1, 2, 3, 4].map((back) => <option key={back} value={now - back}>{now - back}</option>)}
          </select>
        )}
      </Field>
      <ul>
        {REPORTS.map(([key, label]) => (
          <li key={key}>
            {label}:{' '}
            {(['tsv', 'json'] as const).map((format, i) => (
              <span key={format}>{i > 0 && ', '}<a href={`/api/thong-ke/counter51/${key}?${period}&format=${format}`} download aria-label={`Tải ${key.toUpperCase()} ${format.toUpperCase()}`}>{format.toUpperCase()}</a></span>
            ))}
          </li>
        ))}
      </ul>
      <p className="hint">
        Báo cáo giữ số thật, không ẩn nhóm nhỏ. Làm theo quy tắc đếm của COUNTER nhưng chưa được COUNTER kiểm định; TR và DR chỉ để xem nội bộ vì COUNTER không dùng hai loại này cho kho tài liệu.
      </p>
    </section>
  );
}
