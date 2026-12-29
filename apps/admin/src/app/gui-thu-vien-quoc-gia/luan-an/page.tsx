import { EmptyState, FilterBar, ListPage, Notice, Pager, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import styles from '../../../features/bao-cao-thu-vien/bao-cao-thu-vien.module.css';
import { NotEnabled } from '../../../features/bao-cao-thu-vien/frame';
import { read } from '../../../features/bao-cao-thu-vien/read';
import { day, ROLE } from '../../../features/bao-cao-thu-vien/types';
import { DepositForm } from '../../../features/gui-thu-vien-quoc-gia/deposit-form';
import { Sections } from '../../../features/gui-thu-vien-quoc-gia/sections';
import { DEGREE, DEPOSIT, type Deposit, PATH } from '../../../features/gui-thu-vien-quoc-gia/types';
import { requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Nộp luận án' };

export default async function Deposits({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const state = typeof raw.xem === 'string' && Object.hasOwn(DEPOSIT, raw.xem) ? raw.xem : '';
  const page = Math.max(1, Math.trunc(Number(raw.trang)) || 1);
  const at = `${PATH}/luan-an`;
  const { user, token } = await requireRole(ROLE, at);
  const data = await read<{ items: Deposit[]; total: number; pageSize: number }>(`thesis-deposits?page=${page}${state ? `&state=${state}` : ''}`, token);
  return (
    <Shell user={user} at={PATH}>
      <ListPage
        title="Nộp luận án"
        crumbs={[{ label: 'Báo cáo' }, { label: 'Gửi Thư viện Quốc gia', href: PATH }, { label: 'Nộp luận án' }]}
        lead="Ghi nhận việc nộp của từng cuốn cho Thư viện Quốc gia."
        tabs={<Sections at="nop" />}
        filters={data && (
          <FilterBar>
            <form method="get" action={at} className="row-buttons">
              <label>Tình trạng <select name="xem" defaultValue={state}><option value="">Tất cả</option>{Object.entries(DEPOSIT).map(([value, { text }]) => <option key={value} value={value}>{text}</option>)}</select></label>
              <button type="submit">Lọc</button>
            </form>
          </FilterBar>
        )}
        pager={data && data.total > data.pageSize && <Pager page={page} pageSize={data.pageSize} total={data.total} href={(to) => `${at}?${new URLSearchParams({ ...(state && { xem: state }), trang: String(to) })}`} />}
      >
        {!data ? <NotEnabled /> : (
          <>
            <Notice tone="info">Người bảo vệ luận án tiến sĩ có nghĩa vụ nộp. Trang này chỉ ghi nhận, không có nghĩa thư viện đã nộp thay. Luận văn, khoá luận thì chọn “Không áp dụng” nếu trường không yêu cầu nộp.</Notice>
            {data.items.length === 0 ? <EmptyState title="Không có cuốn nào">Luận văn, luận án đã công bố sẽ hiện ở đây.</EmptyState> : (
              <ul className={styles.list}>
                {data.items.map((d) => (
                  <li key={d.instanceId}>
                    <h2>{d.title}</h2>
                    <p className={styles.sub}>{[d.authors.join(', '), d.year, d.degree && DEGREE[d.degree]].filter(Boolean).join(' · ')}</p>
                    <p><Tag tone={DEPOSIT[d.state].tone}>{DEPOSIT[d.state].text}</Tag> {d.state === 'submitted' && `Biên nhận ${d.receiptNo}, ngày ${day(d.submittedOn!)}`}{d.state === 'not_applicable' && d.reason}</p>
                    <DepositForm key={d.version} deposit={d} />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </ListPage>
    </Shell>
  );
}
