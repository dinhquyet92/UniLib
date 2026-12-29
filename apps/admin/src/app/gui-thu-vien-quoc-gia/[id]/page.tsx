import { DescriptionList, DetailPage, EmptyState, Notice, Pager, Tabs, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import styles from '../../../features/bao-cao-thu-vien/bao-cao-thu-vien.module.css';
import { read } from '../../../features/bao-cao-thu-vien/read';
import { day, isId, number, ROLE } from '../../../features/bao-cao-thu-vien/types';
import { DeliveryActions } from '../../../features/gui-thu-vien-quoc-gia/delivery-actions';
import { FulltextChoice } from '../../../features/gui-thu-vien-quoc-gia/fulltext-choice';
import { type DeliveryDetail, ITEM, type Item, KIND, PATH, PROBLEM, STATE } from '../../../features/gui-thu-vien-quoc-gia/types';
import { requireRole } from '../../../lib/auth';
import { when } from '../../../lib/cataloging';

export const metadata: Metadata = { title: 'Đợt gửi Thư viện Quốc gia' };

export default async function DeliveryPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ id }, raw] = await Promise.all([params, searchParams]);
  const status = typeof raw.xem === 'string' && Object.hasOwn(ITEM, raw.xem) ? (raw.xem as Item['status']) : null;
  const page = Math.max(1, Math.trunc(Number(raw.trang)) || 1);
  const { user, token } = await requireRole(ROLE, `${PATH}/${id}`);
  const data = isId(id) ? await read<DeliveryDetail>(`deliveries/${id}?page=${page}${status ? `&status=${status}` : ''}`, token) : null;
  const crumbs = [{ label: 'Báo cáo' }, { label: 'Gửi Thư viện Quốc gia', href: PATH }, { label: data?.delivery.name ?? 'Đợt gửi' }];
  if (!data) {
    return (
      <Shell user={user} at={PATH}>
        <DetailPage title="Đợt gửi" crumbs={crumbs}><EmptyState title="Không tìm thấy đợt gửi" action={<a className="button" href={PATH}>Về danh sách</a>}>Đợt này không còn, hoặc tính năng chưa bật.</EmptyState></DetailPage>
      </Shell>
    );
  }
  const { delivery, items, total, pageSize } = data;
  const editable = delivery.state === 'ready' || delivery.state === 'failed';
  const href = (wanted: string | null, to = 1) => `${PATH}/${id}?${new URLSearchParams({ ...(wanted && { xem: wanted }), ...(to > 1 && { trang: String(to) }) })}`;
  return (
    <Shell user={user} at={PATH}>
      <DetailPage
        title={delivery.name}
        crumbs={crumbs}
        status={<Tag tone={STATE[delivery.state].tone}>{STATE[delivery.state].text}</Tag>}
        aside={(
          <>
            <h2>Thông tin</h2>
            <DescriptionList items={[
              ['Loại', delivery.kinds.map((kind) => KIND[kind] ?? kind).join(', ')], ['Công bố', `${day(delivery.from)} đến ${day(delivery.to)}`], ['Lập lúc', when(delivery.createdAt)],
              ...(delivery.packageSha256 ? [['SHA-256 của gói', <span key="sha" className={styles.hash}>{delivery.packageSha256}</span>] as const] : []),
              ...(delivery.fulltextDir ? [['Thư mục toàn văn trên máy chủ', delivery.fulltextDir] as const] : []),
              ...(delivery.sentAt ? [['Gửi lúc', when(delivery.sentAt)] as const] : []),
              ...(delivery.receiptNo ? [['Biên nhận', `${delivery.receiptNo}, ngày ${day(delivery.confirmedOn!)}`] as const] : []),
            ]} />
          </>
        )}
      >
        {delivery.error && <Notice tone="bad">{delivery.error}</Notice>}
        <DeliveryActions delivery={delivery} workerDirReady={data.workerDirReady} />
        <section aria-labelledby="bieu-ghi">
          <h2 id="bieu-ghi">Biểu ghi</h2>
          <Tabs label="Lọc biểu ghi" items={[
            { label: 'Tất cả', href: href(null), current: !status },
            ...(Object.keys(ITEM) as Item['status'][]).map((key) => ({ label: ITEM[key].text, href: href(key), current: status === key, count: delivery.counts[key] })),
          ]} />
          {items.length === 0 ? <p className="empty">Không có biểu ghi nào ở mục này.</p> : (
            <ul className={styles.list}>
              {items.map((item) => (
                <li key={item.id}>
                  <h3>{item.title ?? 'Tài liệu bị hạn chế'}</h3>
                  <p className={styles.sub}>{[KIND[item.kind] ?? item.kind, item.authors.join(', '), item.year].filter(Boolean).join(' · ')}</p>
                  <p><Tag tone={ITEM[item.status].tone}>{ITEM[item.status].text}</Tag> {item.problems.map((code) => PROBLEM[code] ?? code).join(', ')}</p>
                  {editable && (item.basis || item.canSendFulltext) && <FulltextChoice delivery={delivery} item={item} />}
                </li>
              ))}
            </ul>
          )}
          {total > pageSize && <Pager page={page} pageSize={pageSize} total={total} href={(to) => href(status, to)} />}
          <p className={styles.sub}>Tổng {number(total)} biểu ghi ở mục này. Tài liệu không được gửi thì không hiện nhan đề.</p>
        </section>
      </DetailPage>
    </Shell>
  );
}
