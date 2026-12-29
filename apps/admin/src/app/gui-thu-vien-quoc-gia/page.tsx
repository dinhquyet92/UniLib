import { EmptyState, ListPage, Notice, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import styles from '../../features/bao-cao-thu-vien/bao-cao-thu-vien.module.css';
import { NotEnabled } from '../../features/bao-cao-thu-vien/frame';
import { read } from '../../features/bao-cao-thu-vien/read';
import { day, number, ROLE, thisYear } from '../../features/bao-cao-thu-vien/types';
import { CreateForm } from '../../features/gui-thu-vien-quoc-gia/create-form';
import { Sections } from '../../features/gui-thu-vien-quoc-gia/sections';
import { type Delivery, PATH, STATE } from '../../features/gui-thu-vien-quoc-gia/types';
import { requireRole } from '../../lib/auth';

export const metadata: Metadata = { title: 'Gửi Thư viện Quốc gia' };

export default async function Deliveries() {
  const { user, token } = await requireRole(ROLE, PATH);
  const data = await read<{ deliveries: Delivery[] }>('deliveries', token);
  return (
    <Shell user={user} at={PATH}>
      <ListPage
        title="Gửi Thư viện Quốc gia"
        crumbs={[{ label: 'Báo cáo' }, { label: 'Gửi Thư viện Quốc gia' }]}
        lead="Dựng gói MARC 21 và danh sách để bạn tự gửi. Tài liệu đang ẩn hay đang đóng không bao giờ vào gói."
        tabs={<Sections at="goi" />}
      >
        {!data ? <NotEnabled /> : (
          <>
            <Notice>Định dạng gói là đề xuất, chưa xác minh: chưa có yêu cầu kỹ thuật chính thức của Thư viện Quốc gia. Hãy hỏi bên nhận trước lần gửi đầu.</Notice>
            <CreateForm year={thisYear()} />
            <section aria-labelledby="cac-dot">
              <h2 id="cac-dot">Các đợt</h2>
              {data.deliveries.length === 0 ? <EmptyState title="Chưa có đợt gửi nào">Lập đợt đầu tiên ở trên.</EmptyState> : (
                <div className="scroll" role="region" aria-label="Các đợt gửi" tabIndex={0}>
                  <table className={styles.table}>
                    <thead><tr><th scope="col">Đợt</th><th scope="col">Công bố trong khoảng</th><th scope="col">Trong gói</th><th scope="col">Toàn văn</th><th scope="col">Tình trạng</th></tr></thead>
                    <tbody>
                      {data.deliveries.map((d) => (
                        <tr key={d.id}>
                          <th scope="row"><a href={`${PATH}/${d.id}`}>{d.name}</a></th>
                          <td>{day(d.from)} đến {day(d.to)}</td><td>{number(d.counts.included)}</td><td>{number(d.counts.fulltext)}</td>
                          <td><Tag tone={STATE[d.state].tone}>{STATE[d.state].text}</Tag></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </ListPage>
    </Shell>
  );
}
