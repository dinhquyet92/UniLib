import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Assistant } from '../../features/tro-ly/assistant';
import { myAssistant } from '../../features/tro-ly/state';
import styles from '../../features/tro-ly/tro-ly.module.css';
import { area } from '../../i18n';
import { troLy } from '../../i18n/areas/tro-ly';
import { getLang } from '../../i18n/server';
import { me } from '../../lib/auth';

export async function generateMetadata(): Promise<Metadata> {
  return { title: area(await getLang(), troLy).title, robots: { index: false } };
}

/** Hỏi trên học liệu và tìm tài liệu bằng câu hỏi (docs/dac-ta/assistant-ung-dung.md). Chỉ cho thành viên. */
export default async function AssistantPage() {
  const lang = await getLang();
  const t = area(lang, troLy);
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/tro-ly');
  if (user.kind !== 'member') redirect('/tai-khoan');
  const { enabled, budget, courses } = await myAssistant();
  return (
    <main className={`wide ${styles.page}`}>
      <h1>{t.title}</h1>
      {enabled ? <Assistant budget={budget} courses={courses} lang={lang} /> : <p>{t.notEnabled}</p>}
    </main>
  );
}
