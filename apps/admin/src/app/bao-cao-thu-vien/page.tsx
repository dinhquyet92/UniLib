import { DescriptionList, EmptyState, FilterBar, Notice, Tile, Tiles } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import styles from '../../features/bao-cao-thu-vien/bao-cao-thu-vien.module.css';
import { CloseForm } from '../../features/bao-cao-thu-vien/close-form';
import { Frame, YearPicker } from '../../features/bao-cao-thu-vien/frame';
import { read } from '../../features/bao-cao-thu-vien/read';
import { AnnualTable, IndicatorTable } from '../../features/bao-cao-thu-vien/tables';
import { type Closed, day, PATH, type Report, ROLE, type Status, thisYear, yearOf } from '../../features/bao-cao-thu-vien/types';
import { requireRole } from '../../lib/auth';
import { when } from '../../lib/cataloging';

export const metadata: Metadata = { title: 'Báo cáo thư viện' };

export default async function LibraryReport({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const year = yearOf((await searchParams).nam);
  const { user, token } = await requireRole(ROLE, `${PATH}?nam=${year}`);
  const data = await read<{ report: Report; closed: Closed[] }>(`report?year=${year}`, token);
  const count = (...wanted: Status[]) => data?.report.indicators.filter(({ status }) => wanted.includes(status)).length ?? 0;
  return (
    <Shell user={user} at={PATH}>
      <Frame
        at=""
        year={year}
        title="Báo cáo thư viện"
        lead="Hệ thống chỉ tính số. Người có thẩm quyền của trường kết luận."
        actions={(
          <>
            <a className="button" href={`/api/bao-cao-thu-vien/report/export?year=${year}`} download>Tải Excel</a>
            <a className="button" href={`${PATH}/in?nam=${year}`}>Bản in</a>
          </>
        )}
      >
        {data && (
          <>
            <FilterBar><YearPicker action={PATH} year={year} last={thisYear()} /></FilterBar>
            {count('unverified') > 0 && <Notice>Có {count('unverified')} chỉ số dùng ngưỡng chưa ai đối chiếu với văn bản gốc, nên chưa kết luận. Đối chiếu ở mục <a href={`${PATH}/nguong`}>Ngưỡng</a>.</Notice>}
            <Tiles>
              <Tile value={count('met')} label="Đạt" />
              <Tile value={count('short')} label="Chưa đạt" />
              <Tile value={count('unverified')} label="Chưa kết luận" />
              <Tile value={count('no_data', 'not_applicable')} label="Chưa có số liệu hoặc ngưỡng" />
            </Tiles>
            <section aria-labelledby="chi-so">
              <h2 id="chi-so">Chỉ số theo thông tư</h2>
              <p className={styles.sub}>Số tính tới ngày {day(data.report.until)}.</p>
              <IndicatorTable rows={data.report.indicators} />
            </section>
            <section aria-labelledby="bao-cao-nam">
              <h2 id="bao-cao-nam">Báo cáo năm {year}</h2>
              <p className={styles.sub}>Theo Luật Thư viện, Điều 39 khoản 7. Chưa tìm thấy mẫu chính thức cho thư viện đại học: các dòng dưới đây là đề xuất, chưa xác minh.</p>
              <AnnualTable rows={data.report.annual} />
            </section>
            <section className={styles.box} aria-labelledby="chot">
              <h2 id="chot">Chốt báo cáo</h2>
              <CloseForm year={year} revision={data.closed[0]?.revision ?? 0} />
            </section>
            <section aria-labelledby="da-chot">
              <h2 id="da-chot">Bản đã chốt của năm {year}</h2>
              {data.closed.length === 0 ? <EmptyState title="Chưa chốt bản nào">Kiểm tra số liệu ở trên rồi bấm Chốt.</EmptyState> : (
                <ul className={styles.list}>
                  {data.closed.map((closed) => (
                    <li key={closed.id}>
                      <h3>Bản {closed.revision}</h3>
                      <DescriptionList items={[
                        ['Người chốt', `${closed.closedBy}, ${when(closed.closedAt)}`],
                        ...(closed.reason ? [['Lý do', closed.reason] as const] : []),
                        ['SHA-256', <span key="sha" className={styles.hash}>{closed.sha256}</span>],
                      ]} />
                      <p className="links">
                        <a href={`${PATH}/in?ban=${closed.id}`}>Xem và in bản {closed.revision}</a>
                        <a href={`/api/bao-cao-thu-vien/reports/${closed.id}/export`} download>Tải Excel bản {closed.revision}</a>
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </Frame>
    </Shell>
  );
}
