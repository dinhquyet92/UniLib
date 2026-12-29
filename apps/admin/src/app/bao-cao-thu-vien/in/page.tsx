import { EmptyState, PageHead } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import styles from '../../../features/bao-cao-thu-vien/bao-cao-thu-vien.module.css';
import { PrintButton } from '../../../features/bao-cao-thu-vien/print-button';
import { read } from '../../../features/bao-cao-thu-vien/read';
import { AnnualTable, IndicatorTable } from '../../../features/bao-cao-thu-vien/tables';
import { type Closed, day, isId, PATH, type Report, ROLE, yearOf } from '../../../features/bao-cao-thu-vien/types';
import { requireRole } from '../../../lib/auth';
import { brand } from '../../../lib/brand';
import { when } from '../../../lib/cataloging';

export const metadata: Metadata = { title: 'Bản in báo cáo thư viện' };

/** Trang A4: trình duyệt in ra giấy hoặc lưu PDF. `ban`: một bản đã chốt; không có thì bản nháp của năm. */
export default async function PrintReport({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { ban, nam } = await searchParams;
  const { user, token } = await requireRole(ROLE, `${PATH}/in?${isId(ban) ? `ban=${ban}` : `nam=${yearOf(nam)}`}`);
  // Bản nháp trả `closed` là danh sách các bản đã chốt của năm; ở đây không cần.
  const data = await read<{ report: Report; closed: Closed | Closed[] }>(isId(ban) ? `reports/${ban}` : `report?year=${yearOf(nam)}`, token);
  const { schoolName } = await brand();
  const crumbs = [{ label: 'Báo cáo' }, { label: 'Báo cáo thư viện', href: PATH }, { label: 'Bản in' }];
  if (!data) {
    return <Shell user={user} at={PATH}><EmptyState title="Không tìm thấy báo cáo" action={<a className="button" href={PATH}>Về báo cáo</a>}>Bản này không còn, hoặc tính năng chưa bật.</EmptyState></Shell>;
  }
  const { report } = data;
  const closed = data.closed instanceof Array ? null : data.closed;
  return (
    <Shell user={user} at={PATH}>
      <div className="ul-page">
        <PageHead title={`Báo cáo thư viện năm ${report.year}`} crumbs={crumbs} lead={schoolName.vi} actions={<PrintButton />} />
        <p>{closed ? `Bản ${closed.revision}, chốt ${when(closed.closedAt)} bởi ${closed.closedBy}.` : 'BẢN NHÁP, chưa chốt.'} Số tính tới ngày {day(report.until)}, lập ngày {day(report.takenOn)}.</p>
        {closed && <p className={styles.hash}>SHA-256: {closed.sha256}</p>}
        <section aria-labelledby="in-chi-so"><h2 id="in-chi-so">I. Chỉ số theo thông tư</h2><IndicatorTable rows={report.indicators} /></section>
        <section aria-labelledby="in-nam"><h2 id="in-nam">II. Báo cáo năm (dòng đề xuất, chưa có mẫu chính thức)</h2><AnnualTable rows={report.annual} /></section>
        <p className={styles.sub}>Ngưỡng ghi “Chưa đối chiếu” chưa được xác minh với văn bản gốc. Hệ thống chỉ tính số; người có thẩm quyền kết luận.</p>
        <div className={styles.signs}><p>Người lập</p><p>Phụ trách thư viện</p></div>
      </div>
    </Shell>
  );
}
