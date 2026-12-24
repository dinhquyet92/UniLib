import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { callApi } from '../../lib/api';
import { currentHost } from '../../lib/auth';
import { type CourseRow, courseTitle } from '../../lib/reserves';
import { requireReserves } from '../../lib/reserves-auth';

export const metadata: Metadata = { title: 'Học liệu' };

const FILTERS: [string, string][] = [['', 'Tất cả'], ['suggested', 'Còn gợi ý chờ xem'], ['missing', 'Còn tài liệu chưa có'], ['short', 'Thiếu bản']];

export default async function Courses({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : '');
  const q = one('q').slice(0, 100);
  const status = FILTERS.some(([value]) => value === one('status')) ? one('status') : '';
  const page = /^[1-9]\d?$/.test(one('page')) ? Number(one('page')) : 1;
  const address = (change: Record<string, string | number>) => {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries({ q, status, page: 1, ...change })) if (value && value !== 1) query.set(name, String(value));
    return `/hoc-lieu${query.size ? `?${query}` : ''}`;
  };
  const { user, token } = await requireReserves(address({ page }));
  const query = new URLSearchParams({ q, ...(status && { status }), page: String(page) });
  const { courses, total, more } = await callApi<{ courses: CourseRow[]; total: number; more: boolean }>(
    await currentHost(), `/v1/course-reserves/courses?${query}`, { token });
  return (
    <Shell user={user} at="/hoc-lieu">
      <div className="head">
        <h1>Học liệu theo học phần</h1>
        <a className="button main" href="/hoc-lieu/nhap">Nhập tệp</a>
      </div>
      <form role="search" action="/hoc-lieu" className="search">
        <label htmlFor="q" className="visually-hidden">Tìm học phần</label>
        <input id="q" name="q" type="search" maxLength={100} defaultValue={q} placeholder="Mã hoặc tên học phần" />
        {status && <input type="hidden" name="status" value={status} />}
        <button type="submit">Tìm</button>
      </form>
      <ul className="filters" aria-label="Lọc theo kết quả đối chiếu">
        {FILTERS.map(([value, label]) => (
          <li key={value}><a href={address({ status: value })} aria-current={value === status ? 'true' : undefined}>{label}</a></li>
        ))}
      </ul>
      {courses.length === 0 ? (
        <p className="empty">
          {q || status
            ? 'Không có học phần nào khớp. Thử bớt từ hoặc chọn “Tất cả”.'
            : 'Chưa có học phần nào. Bắt đầu bằng nút “Nhập tệp”: nhập học phần và lớp học phần, rồi danh sách lớp và đề cương.'}
        </p>
      ) : (
        <ul className="records">
          {courses.map((course) => (
            <li key={course.id}>
              <div>
                <h2><a href={`/hoc-lieu/${course.id}`}>{course.code} · {courseTitle(course.title)}</a></h2>
                <p>
                  {[course.orgUnit, course.sections ? `${course.sections} lớp đang hoặc sắp mở` : 'Không có lớp đang mở',
                    course.learners ? `${course.learners.toLocaleString('vi')} người học` : null].filter(Boolean).join(' · ')}
                </p>
              </div>
              <div className="record-side">
                <span>
                  <strong>{course.found}</strong> đã có · <strong>{course.suggested}</strong> gợi ý · <strong>{course.missing}</strong> chưa có
                </span>
                {course.short > 0 && <span className="tag error">{course.short} tài liệu thiếu bản</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="under">
        <nav aria-label="Trang">
          {page > 1 && <a className="button" href={address({ page: page - 1 })}>Trang trước</a>}
          {more && <a className="button" href={address({ page: page + 1 })}>Trang sau</a>}
        </nav>
        <p className="muted">
          {total > 0 && `${total.toLocaleString('vi')} học phần. `}
          <a href="/api/hoc-lieu/missing" download>Tải danh sách tài liệu chưa có của mọi học phần (CSV)</a>
        </p>
      </div>
    </Shell>
  );
}
