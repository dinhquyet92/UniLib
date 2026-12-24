import { redirect } from 'next/navigation';
import { ACCOUNT_SECTIONS } from '../../account-sections.generated';
import { me } from '../../lib/auth';

/** Mỗi phần tự khai ở features/<tên>/account-section.tsx, không thêm vào đây. */
const SECTIONS = [...ACCOUNT_SECTIONS].sort((a, b) => a.order - b.order);

export default async function Account({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/tai-khoan');
  if (user.kind !== 'member') {
    return (
      <main className="wide">
        <h1>Bạn đang dùng với tư cách khách</h1>
        <p>
          Tài khoản này chưa khớp với hồ sơ sinh viên hay cán bộ nào của trường, nên chưa mượn và đọc tài liệu giới hạn
          được. Hãy mang thẻ tới quầy thư viện để được nối tài khoản.
        </p>
      </main>
    );
  }
  const query = await searchParams;
  return (
    <main className="wide account">
      <h1>Tài khoản của bạn</h1>
      <p>{user.name}</p>
      {SECTIONS.map(({ default: Section }, i) => <Section key={i} user={user} query={query} />)}
    </main>
  );
}
