import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ReadingList } from '../../../components/reading-list';
import { Shell } from '../../../components/shell';
import { ApiError, callApi } from '../../../lib/api';
import { currentHost } from '../../../lib/auth';
import { courseTitle, type ReadingItem } from '../../../lib/reserves';
import { requireReserves } from '../../../lib/reserves-auth';

export const metadata: Metadata = { title: 'Học liệu của học phần' };

interface Section {
  readonly code: string;
  readonly term: string;
  readonly from: string;
  readonly to: string;
  readonly plannedSize: number | null;
  readonly students: number;
  readonly teachers: string[];
  readonly current: boolean;
  readonly live: boolean;
}
interface Course {
  readonly id: string;
  readonly code: string;
  readonly title: Record<string, string>;
  readonly orgUnit: string | null;
  readonly learners: number;
  readonly sections: Section[];
  readonly items: ReadingItem[];
}

const date = (iso: string) => iso.split('-').reverse().join('/');

export default async function CoursePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { user, token } = await requireReserves(`/hoc-lieu/${id}`);
  let course: Course;
  try {
    course = await callApi<Course>(await currentHost(), `/v1/course-reserves/courses/${id}`, { token });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const live = course.sections.filter((s) => s.live);
  const old = course.sections.length - live.length;
  return (
    <Shell user={user} at="/hoc-lieu">
      <p className="back"><a href="/hoc-lieu">← Mọi học phần</a></p>
      <div className="head">
        <h1>{course.code} · {courseTitle(course.title)}</h1>
      </div>
      <section className="panel tinted" aria-labelledby="lop">
        <h2 id="lop" className="visually-hidden">Các lớp</h2>
        <p>
          {course.learners
            ? <><strong>{course.learners.toLocaleString('vi')} người học</strong> ở {live.length} lớp đang hoặc sắp mở{course.orgUnit && ` · ${course.orgUnit}`}</>
            : 'Chưa có lớp đang hoặc sắp mở, nên chưa tính được số bản cần.'}
        </p>
        {live.length > 0 && (
          <div className="scroll">
            <table>
              <thead><tr><th>Lớp</th><th>Học kỳ</th><th>Thời gian</th><th>Người học</th><th>Giảng viên</th></tr></thead>
              <tbody>
                {live.map((s) => (
                  <tr key={s.code}>
                    <td>{s.code}{s.current && <small>Đang học</small>}</td>
                    <td>{s.term}</td>
                    <td>{date(s.from)} – {date(s.to)}</td>
                    <td>{s.students ? s.students : s.plannedSize !== null ? <>{s.plannedSize}<small>dự kiến, chưa có danh sách</small></> : '—'}</td>
                    <td>{s.teachers.join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {old > 0 && <p className="muted">Và {old} lớp của các học kỳ đã qua, không tính vào số người học.</p>}
      </section>
      <ReadingList courseId={course.id} learners={course.learners} initial={course.items} />
    </Shell>
  );
}
