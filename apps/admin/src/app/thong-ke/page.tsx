import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { Figures, Table } from '../../features/thong-ke/table';
import styles from '../../features/thong-ke/thong-ke.module.css';
import { ANALYST, type Dashboard, type Maybe, month, number, PERIODS, small } from '../../features/thong-ke/types';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';
import { KINDS } from '../../lib/cataloging';
import { AFFILIATIONS } from '../../lib/desk-client';

export const metadata: Metadata = { title: 'Thống kê' };

/** Bảng điều khiển (docs/dac-ta/analytics.md, mục 4). */
export default async function StatisticsPage({ searchParams }: { searchParams: Promise<{ months?: string }> }) {
  const { user, token } = await requireRole(ANALYST, '/thong-ke');
  const months = Number((await searchParams).months);
  const wanted = PERIODS.includes(months) ? months : 12;
  const data = await callApi<Maybe<Dashboard>>(await currentHost(), `/v1/analytics?months=${wanted}`, { token });
  return (
    <Shell user={user} at="/thong-ke">
      <div className="head"><h1>Thống kê</h1></div>
      {data.enabled ? <Body data={data} /> : <p className="notice">Đang tắt. Quản trị trường bật ở mục Tính năng.</p>}
    </Shell>
  );
}

function Body({ data }: { data: Dashboard }) {
  const { totals, unused, spend } = data;
  const thisYear = spend.year;
  return (
    <>
      <nav className={styles.links} aria-label="Kỳ xem">
        {PERIODS.map((p) => <a key={p} href={`/thong-ke?months=${p}`} aria-current={p === data.months ? 'page' : undefined}>{p} tháng</a>)}
      </nav>
      <Figures className={styles.figures!} items={[
        ['Lượt mượn', number.format(totals.loans)],
        ['Lượt đọc online', number.format(totals.reads)],
        ['Lượt tìm', number.format(totals.searches)],
        ['Tìm không ra', number.format(totals.misses)],
        ['Vòng quay bản in', totals.turnover === null ? '—' : number.format(totals.turnover)],
      ]} />

      <section className="panel" aria-labelledby="theo-thang">
        <h2 id="theo-thang">Theo tháng</h2>
        <Table label="Lượt dùng theo tháng" head={['Tháng', 'Mượn', 'Đọc online', 'Tìm', 'Tìm không ra']} rows={data.monthly.map((m) => ({
          key: m.month, cells: [month(m.month), number.format(m.loans), number.format(m.reads), number.format(m.searches), number.format(m.misses)],
        }))} />
      </section>

      {data.byKind.length > 0 && (
        <section className="panel" aria-labelledby="vong-quay">
          <h2 id="vong-quay">Vòng quay theo loại</h2>
          <Table label="Vòng quay theo loại tài liệu" head={['Loại', 'Bản đang lưu hành', 'Lượt mượn', 'Vòng quay']} rows={data.byKind.map((k) => ({
            key: k.kind, cells: [KINDS[k.kind] ?? k.kind, number.format(k.copies), number.format(k.loans), k.turnover === null ? '—' : number.format(k.turnover)],
          }))} />
        </section>
      )}

      <section className="panel" aria-labelledby="dung-nhieu">
        <h2 id="dung-nhieu">Tài liệu dùng nhiều</h2>
        {data.top.length === 0 ? <p className="empty">Chưa tài liệu nào có từ 5 lượt trong kỳ.</p> : (
          <Table label="Tài liệu dùng nhiều" head={['Nhan đề', 'Lượt mượn', 'Lượt đọc online']} rows={data.top.map((t) => ({
            key: t.instanceId, cells: [t.title, small(t.loans), small(t.reads)],
          }))} />
        )}
      </section>

      <section className="panel" aria-labelledby="khong-dung">
        <h2 id="khong-dung">Không ai dùng trong {unused.months} tháng</h2>
        {unused.total === 0 ? <p className="empty">Không có tài liệu nào.</p> : (
          <>
            <p className={styles.links}>
              {number.format(unused.total)} tài liệu.{unused.total > unused.items.length && ` Đang hiện ${unused.items.length} tài liệu cũ nhất.`}
              <a href="/api/thong-ke/unused" download>Tải CSV</a>
            </p>
            <Table label="Tài liệu không ai dùng" head={['Nhan đề', 'Loại', 'Năm', 'Bản in']} rows={unused.items.map((i) => ({
              key: i.instanceId, cells: [i.title, KINDS[i.kind] ?? i.kind, i.year ?? '—', number.format(i.copies)],
            }))} />
          </>
        )}
        <p className="hint">Lượt đọc online chỉ được đếm từ lúc hệ thống bắt đầu gom số liệu.</p>
      </section>

      {data.unmet.length > 0 && (
        <section className="panel" aria-labelledby="khong-ra">
          <h2 id="khong-ra">Bạn đọc tìm mà không có</h2>
          <p className="hint">Trong 90 ngày, câu tìm từ 5 lượt trở lên có lần không ra kết quả.</p>
          <ul>{data.unmet.map((s) => <li key={s.query}>“{s.query}”: {s.misses} trên {s.searches} lượt không có kết quả</li>)}</ul>
        </section>
      )}

      {data.groups.length > 0 && (
        <section className="panel" aria-labelledby="nhom">
          <h2 id="nhom">Ai tìm kiếm (90 ngày)</h2>
          <Table label="Lượt tìm theo nhóm bạn đọc" head={['Nhóm', 'Lượt tìm']} rows={data.groups.map((g) => ({
            key: g.group ?? '', cells: [g.group === null ? 'Chưa đăng nhập' : AFFILIATIONS[g.group] ?? g.group, small(g.count)],
          }))} />
          <p className="hint">Số dưới 5 được ẩn để không suy ra được cá nhân.</p>
        </section>
      )}

      {data.usage.length > 0 && (
        <section className="panel" aria-labelledby="khac">
          <h2 id="khac">Lượt dùng khác</h2>
          <ul>{data.usage.map((u) => <li key={u.name}>{u.name === 'assistant.question' ? 'Câu hỏi cho trợ lý' : u.name}: {number.format(u.count)}</li>)}</ul>
        </section>
      )}

      {spend.units.length > 0 && (
        <section className="panel" aria-labelledby="chi">
          <h2 id="chi">Chi bổ sung theo khoa, năm {thisYear}</h2>
          <Table label="Chi bổ sung theo khoa" head={['Khoa', 'Ngân sách', 'Đang cam kết', 'Đã chi']} rows={spend.units.map((u) => ({
            key: u.unitCode, cells: [u.name, u.budget === null ? '—' : `${number.format(u.budget)} đ`, `${number.format(u.committed)} đ`, `${number.format(u.spent)} đ`],
          }))} />
        </section>
      )}

      <section className="panel" aria-labelledby="counter">
        <h2 id="counter">Số liệu COUNTER cho tài liệu do trường phát hành</h2>
        <p className={styles.links}>
          <a href={`/api/thong-ke/counter?year=${thisYear}`} download>Tải năm {thisYear}</a>
          <a href={`/api/thong-ke/counter?year=${thisYear - 1}`} download>Tải năm {thisYear - 1}</a>
        </p>
        <p className="hint">Dạng Item Report 5.1, mới đếm lượt mở đọc trên trang. Chưa đếm lượt tải tệp, nên chưa đủ chuẩn để công bố ra ngoài.</p>
      </section>
    </>
  );
}
