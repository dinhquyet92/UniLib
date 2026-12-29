import { redirect } from 'next/navigation';
import { area } from '../../i18n';
import { taiKhoan } from '../../i18n/areas/tai-khoan';
import { getLang } from '../../i18n/server';
import { ACCOUNT_SECTIONS } from '../../account-sections.generated';
import { me } from '../../lib/auth';

/** Mỗi phần tự khai ở features/<tên>/account-section.tsx, không thêm vào đây. */
const SECTIONS = [...ACCOUNT_SECTIONS].sort((a, b) => a.order - b.order);

export default async function Account({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const lang = await getLang();
  const t = area(lang, taiKhoan);
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/tai-khoan');
  if (user.kind !== 'member') {
    return (
      <main className="wide">
        <h1>{t.guestTitle}</h1>
        <p>{t.guestBody}</p>
      </main>
    );
  }
  const query = await searchParams;
  return (
    <main className="wide account">
      <h1>{t.title}</h1>
      <p>{user.name}</p>
      {SECTIONS.map(({ default: Section }, i) => <Section key={i} user={user} query={query} lang={lang} />)}
    </main>
  );
}
