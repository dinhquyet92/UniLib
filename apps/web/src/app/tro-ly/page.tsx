import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Assistant } from '../../features/tro-ly/assistant';
import { myAssistant } from '../../features/tro-ly/state';
import styles from '../../features/tro-ly/tro-ly.module.css';
import { me } from '../../lib/auth';

export const metadata: Metadata = { title: 'Trợ lý AI', robots: { index: false } };

/** Hỏi trên học liệu và tìm tài liệu bằng câu hỏi (docs/dac-ta/assistant-ung-dung.md). Chỉ cho thành viên. */
export default async function AssistantPage() {
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/tro-ly');
  if (user.kind !== 'member') redirect('/tai-khoan');
  const { enabled, budget, courses } = await myAssistant();
  return (
    <main className={`wide ${styles.page}`}>
      <h1>Trợ lý AI</h1>
      {enabled ? <Assistant budget={budget} courses={courses} /> : <p>Trợ lý AI chưa được bật.</p>}
    </main>
  );
}
