import { DescriptionList, ListPage, Notice, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Shell } from '../../../components/shell';
import styles from '../../../features/bao-cao-thu-vien/bao-cao-thu-vien.module.css';
import { NotEnabled } from '../../../features/bao-cao-thu-vien/frame';
import { read } from '../../../features/bao-cao-thu-vien/read';
import { type Impact, number, PATH, ROLE } from '../../../features/bao-cao-thu-vien/types';
import { accessToken, me } from '../../../lib/auth';
import { holds } from '../../../lib/feature';

export const metadata: Metadata = { title: 'Bảng kê hồ sơ dữ liệu' };

/** Số liệu tự động cho hai mẫu hồ sơ ở docs/mau/. Người phụ trách dữ liệu cũng xem được. */
export default async function ImpactInventory() {
  const at = `${PATH}/ho-so`;
  const [user, token] = await Promise.all([me(), accessToken()]);
  if (!user || !token) redirect(`/api/auth/login?ve=${encodeURIComponent(at)}`);
  if (!holds(user, [ROLE, 'privacy_officer'])) redirect('/');
  const data = await read<Impact>('impact', token);
  return (
    <Shell user={user} at={at}>
      <ListPage
        title="Bảng kê hồ sơ dữ liệu"
        crumbs={[{ label: 'Báo cáo' }, { label: 'Bảng kê hồ sơ dữ liệu' }]}
        lead="Số liệu để điền hồ sơ đánh giá tác động và hồ sơ cấp độ. Chỉ có loại dữ liệu và số lượng, không có dữ liệu của ai."
        actions={data && <a className="button main" href="/api/bao-cao-thu-vien/impact/export" download>Tải Excel để điền tiếp</a>}
      >
        {!data ? <NotEnabled /> : (
          <>
            {data.notes.map((note) => <Notice key={note} tone="info">{note}</Notice>)}
            <section aria-labelledby="chu-the">
              <h2 id="chu-the">Số chủ thể dữ liệu</h2>
              <DescriptionList items={[
                ['Hồ sơ của trường', number(data.subjects)],
                ...data.thresholds.map((t) => [`Mốc ${number(t.count)}`, `${t.label}: ${t.reached ? 'đã tới mốc' : 'chưa tới mốc'}`] as const),
              ]} />
            </section>
            <section aria-labelledby="loai">
              <h2 id="loai">Loại dữ liệu, mục đích, hạn lưu</h2>
              <div className="scroll" role="region" aria-label="Loại dữ liệu" tabIndex={0}>
                <table className={styles.table}>
                  <thead><tr><th scope="col">Loại</th><th scope="col">Mục đích</th><th scope="col">Căn cứ phần mềm khai</th><th scope="col">Hạn lưu</th></tr></thead>
                  <tbody>{data.sources.map((s) => <tr key={s.key}><th scope="row">{s.label}</th><td>{s.purpose}</td><td>{s.basis}</td><td>{s.keep}</td></tr>)}</tbody>
                </table>
              </div>
            </section>
            <section aria-labelledby="ben-nhan">
              <h2 id="ben-nhan">Bên nhận</h2>
              <div className="scroll" role="region" aria-label="Bên nhận dữ liệu" tabIndex={0}>
                <table className={styles.table}>
                  <thead><tr><th scope="col">Bên nhận</th><th scope="col">Máy chủ</th><th scope="col">Dữ liệu</th><th scope="col">Tình trạng</th></tr></thead>
                  <tbody>{data.recipients.map((r, i) => <tr key={`${r.kind}-${i}`}><th scope="row">{r.name}</th><td>{r.host ?? 'Không có'}</td><td>{r.data}</td><td><Tag tone={r.active ? 'info' : 'neutral'}>{r.active ? 'Đang dùng' : 'Đang tắt'}</Tag></td></tr>)}</tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </ListPage>
    </Shell>
  );
}
