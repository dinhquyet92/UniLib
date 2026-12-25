import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { SettingsForm } from '../../../features/thong-ke/settings-form';
import { Figures, Table } from '../../../features/thong-ke/table';
import styles from '../../../features/thong-ke/thong-ke.module.css';
import { type Accreditation, ANALYST, type Count, type Maybe, number, percent } from '../../../features/thong-ke/types';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Báo cáo kiểm định' };

const STATUS = { met: 'Đạt', short: 'Chưa đạt', no_list: 'Chưa có danh mục' };
const shown = (c: Count) => (c.listed ? `${c.enough}/${c.listed} đủ` : '—');

/** Độ phủ học liệu (docs/dac-ta/analytics.md, mục 5). */
export default async function AccreditationPage() {
  const { user, token } = await requireRole(ANALYST, '/thong-ke/kiem-dinh');
  const data = await callApi<Maybe<Accreditation>>(await currentHost(), '/v1/analytics/accreditation', { token });
  return (
    <Shell user={user} at="/thong-ke/kiem-dinh">
      <div className="head"><h1>Báo cáo kiểm định</h1></div>
      {data.enabled ? <Body data={data} /> : <p className="notice">Đang tắt. Quản trị trường bật ở mục Tính năng.</p>}
    </Shell>
  );
}

function Body({ data: { summary, units, courses, settings } }: { data: Accreditation }) {
  return (
    <>
      <p className="notice">Ngưỡng đang dùng là giả định. Hãy đối chiếu văn bản gốc Thông tư 14/2023 và 01/2024 trước khi nộp báo cáo.</p>
      <Figures className={styles.figures!} items={[
        ['Học phần đạt', `${summary.meeting}/${summary.courses}`],
        ['Đầu tài liệu đủ bản', percent(summary.enough, summary.listed)],
        ['Sinh viên có tên trong lớp', number.format(summary.students)],
        ['Đầu sách in', number.format(summary.titles)],
        ['Bản in', number.format(summary.copies)],
        ['Bản in trên sinh viên', summary.copiesPerStudent === null ? '—' : number.format(summary.copiesPerStudent)],
        ['Đầu tài liệu số', number.format(summary.digitalTitles)],
      ]} />
      {courses.length === 0 ? <p className="empty">Chưa có học phần nào có lớp đang mở. Nhập ở mục Học liệu hoặc Đồng bộ đào tạo.</p> : (
        <>
          <p className={styles.links}><a href="/api/thong-ke/accreditation/export" download>Tải CSV theo học phần</a></p>
          <section className="panel" aria-labelledby="don-vi">
            <h2 id="don-vi">Theo đơn vị</h2>
            <Table label="Độ phủ theo đơn vị" head={['Đơn vị', 'Học phần', 'Có danh mục', 'Đạt', 'Đầu tài liệu có', 'Đủ bản']} rows={units.map((u) => ({
              key: u.unit ?? '', cells: [u.name, u.courses, u.withList, u.meeting, percent(u.available, u.listed), percent(u.enough, u.listed)],
            }))} />
          </section>
          <section className="panel" aria-labelledby="hoc-phan">
            <h2 id="hoc-phan">Theo học phần</h2>
            <Table label="Độ phủ theo học phần" head={['Học phần', 'Người học', 'Giáo trình', 'Bắt buộc', 'Tham khảo có', 'Kết quả']} rows={courses.map((c) => ({
              key: c.code,
              cells: [
                `${c.code} · ${c.title}`, number.format(c.learners), shown(c.textbook), shown(c.required),
                c.recommended.listed ? `${c.recommended.available}/${c.recommended.listed}` : '—', STATUS[c.status],
              ],
            }))} />
          </section>
        </>
      )}
      <section className="panel" aria-labelledby="nguong">
        <h2 id="nguong">Ngưỡng</h2>
        <SettingsForm settings={settings} />
      </section>
    </>
  );
}
