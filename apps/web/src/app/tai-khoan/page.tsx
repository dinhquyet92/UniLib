import { redirect } from 'next/navigation';
import { me } from '../../lib/auth';

export default async function Account() {
  const user = await me();
  if (!user) redirect('/api/auth/login?ve=/tai-khoan');
  if (user.kind === 'member') {
    return (
      <main className="wide">
        <h1>Tài khoản của bạn</h1>
        <p>{user.name}</p>
        <p><a href="/hoc-lieu">Học liệu của tôi</a>: tài liệu của các lớp bạn đang học, xếp theo tuần.</p>
        <p><a href="/tai-khoan/luan-van">Luận văn: nộp luận văn của tôi, hoặc duyệt luận văn tôi hướng dẫn</a></p>
      </main>
    );
  }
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
