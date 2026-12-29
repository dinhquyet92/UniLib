import { Tag } from '@unilib/ui';
import styles from './bao-cao-thu-vien.module.css';
import { type AnnualRow, day, type Indicator, number, shown, STATUS } from './types';

const PROVISIONAL = { met: 'Tạm tính: từ ngưỡng trở lên', short: 'Tạm tính: dưới ngưỡng' };

/** Dùng cho cả màn hình và bản in. */
export function IndicatorTable({ rows }: { rows: readonly Indicator[] }) {
  return (
    <div className="scroll" role="region" aria-label="Chỉ số theo thông tư" tabIndex={0}>
      <table className={styles.table}>
        <caption className="visually-hidden">Chỉ số theo thông tư</caption>
        <thead><tr><th scope="col">Chỉ số</th><th scope="col">Số đo</th><th scope="col">Mức cần đạt</th><th scope="col">Kết quả</th><th scope="col">Căn cứ</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row">{row.label}{row.detail && <small>{row.detail}</small>}{row.notes.map((note) => <small key={note}>{note}</small>)}</th>
              <td>{row.value === null ? 'Chưa có số liệu' : `${number(row.value)} ${row.valueUnit}`}</td>
              <td>{row.required === null ? 'Không có' : `${number(row.required)} ${row.valueUnit}`}</td>
              <td><Tag tone={STATUS[row.status].tone}>{STATUS[row.status].text}</Tag>{row.status === 'unverified' && row.provisional && <small>{PROVISIONAL[row.provisional]}</small>}</td>
              <td>
                {row.standard ? (
                  <>
                    {row.standard.document}, {row.standard.clause}
                    <small>Ngưỡng {number(row.standard.threshold)} {row.thresholdUnit}, áp dụng từ {day(row.standard.appliesFrom)}</small>
                    <small>{row.standard.confirmedAt ? `Đã đối chiếu ngày ${day(row.standard.confirmedAt)}` : 'Chưa đối chiếu với văn bản gốc'}</small>
                  </>
                ) : 'Chưa có văn bản áp dụng trong năm này'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AnnualTable({ rows }: { rows: readonly AnnualRow[] }) {
  return (
    <div className="scroll" role="region" aria-label="Báo cáo năm" tabIndex={0}>
      <table className={styles.table}>
        <caption className="visually-hidden">Báo cáo năm</caption>
        <thead><tr><th scope="col">Nội dung</th><th scope="col">Phần</th><th scope="col">Số liệu</th><th scope="col">Nguồn</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={`${row.section}-${row.label}`}><th scope="row">{row.label}</th><td>{row.section}</td><td>{shown(row)}</td><td>{row.source}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
