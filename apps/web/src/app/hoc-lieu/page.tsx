import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { callApi } from '../../lib/api';
import { accessToken, currentHost, me } from '../../lib/auth';
import { documentPath } from '../../lib/labels';
import styles from './hoc-lieu.module.css';

export const metadata: Metadata = { title: 'Học liệu của tôi', robots: { index: false } };

type Requirement = 'textbook' | 'required' | 'recommended';
interface Item {
  readonly id: string;
  readonly requirement: Requirement;
  readonly week: number | null;
  readonly locator: string | null;
  readonly title: string;
  readonly authors: string[];
  readonly year: number | null;
  readonly instanceId: string | null;
  readonly online: boolean;
}
interface Section {
  readonly code: string;
  readonly title: Record<string, string>;
  readonly term: string;
  readonly from: string;
  readonly to: string;
  readonly teaching: boolean;
  readonly items: Item[];
}
const REQUIREMENT: Record<Requirement, string> = { textbook: 'Giáo trình', required: 'Bắt buộc', recommended: 'Tham khảo' };
const date = (iso: string) => iso.split('-').reverse().join('/');

/** Học liệu theo các lớp đang học hay đang dạy (docs/13, mục 13.9). */
export default async function MyReadings() {
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/hoc-lieu');
  if (user.kind !== 'member') redirect('/tai-khoan');
  const sections = await callApi<Section[]>(await currentHost(), '/v1/me/courses', { token: (await accessToken()) ?? '' });
  return (
    <main className="wide">
      <h1>Học liệu của tôi</h1>
      {sections.length === 0 ? (
        <p>
          Chưa thấy lớp học phần nào bạn đang học trong học kỳ này. Danh sách lớp do phòng đào tạo gửi sang; nếu bạn vừa đăng ký,
          hãy chờ vài ngày hoặc hỏi phòng đào tạo.
        </p>
      ) : (
        <p className="muted">Theo các lớp đang mở và sắp mở trong hai tuần tới. Thư viện cập nhật khi giảng viên đổi đề cương.</p>
      )}
      {sections.map((section) => {
        const weeks = [...new Set(section.items.map((item) => item.week))];
        return (
          <section key={section.code} className={styles.course} aria-labelledby={`lop-${section.code}`}>
            <h2 id={`lop-${section.code}`}>{section.title.vi ?? section.title.en}</h2>
            <p className="muted">
              {[section.code, section.term, `${date(section.from)} – ${date(section.to)}`, section.teaching ? 'Bạn dạy lớp này' : null].filter(Boolean).join(' · ')}
            </p>
            {section.items.length === 0 ? <p>Học phần này chưa có danh mục học liệu.</p> : weeks.map((week) => (
              <div key={week ?? 'none'}>
                <h3 className={styles.week}>{week === null ? 'Cả học phần' : `Tuần ${week}`}</h3>
                <ul className={styles.items}>
                  {section.items.filter((item) => item.week === week).map((item) => (
                    <li key={item.id}>
                      <span className="tag">{REQUIREMENT[item.requirement]}</span>
                      <div>
                        <p className={styles.title}>
                          {item.instanceId ? <a href={documentPath(item.instanceId, item.title)}>{item.title}</a> : item.title}
                        </p>
                        <p className="muted">{[item.authors.slice(0, 3).join('; '), item.year, item.locator && `Đọc: ${item.locator}`].filter(Boolean).join(' · ')}</p>
                      </div>
                      {item.online ? <span className="tag good">Đọc online</span> : !item.instanceId && <span className="tag shelf">Thư viện đang bổ sung</span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        );
      })}
    </main>
  );
}
