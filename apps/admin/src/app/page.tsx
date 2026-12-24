import { redirect } from 'next/navigation';
import { Crest } from '../components/shell';
import { FEATURES } from '../features.generated';
import { loginReady, me } from '../lib/auth';
import { brand } from '../lib/brand';
import { byOrder, holds } from '../lib/feature';

const HOMES = FEATURES.flatMap(({ home }) => home ?? []).sort(byOrder);
const WORK = HOMES.map(({ work }) => work).join(', ').replace(/, ([^,]*)$/, ' hay $1');

const PROBLEMS: Record<string, string> = {
  loi: 'Chưa đăng nhập được vì máy chủ định danh đang gặp lỗi. Hãy thử lại sau ít phút.',
  'het-han': 'Lượt đăng nhập đã quá lâu. Hãy đăng nhập lại.',
  'tu-choi': 'Bạn đã huỷ hoặc bị từ chối ở trang đăng nhập của trường.',
  'thieu-buoc-hai': 'Phần quản trị cần xác thực hai bước (khoá truy cập hoặc mã trên điện thoại). Hãy bật bước hai cho tài khoản rồi đăng nhập lại.',
  'chua-thoat-het': 'Đã thoát khỏi UniLib nhưng chưa thoát được ở máy chủ định danh. Hãy đóng trình duyệt nếu dùng máy chung.',
};

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ 'dang-nhap': code }, ready, look] = await Promise.all([searchParams, loginReady(), brand()]);
  const user = ready ? await me() : null;
  const first = user && HOMES.find(({ roles }) => holds(user, roles));
  if (first) redirect(first.href);
  const problem = typeof code === 'string' ? PROBLEMS[code] : undefined;
  return (
    <main className="center">
      <Crest />
      <h1>Dành cho thủ thư</h1>
      <p className="muted">{look.libraryName.vi}, {look.schoolName.vi}</p>
      {problem && <p className="alert" role="alert">{problem}</p>}
      {!ready && <p className="alert" role="alert">Trường chưa mở đăng nhập cho phần quản trị. Người vận hành cần khai báo ứng dụng quản trị và bước xác thực thứ hai.</p>}
      {ready && !user && <a className="button main" href="/api/auth/login">Đăng nhập</a>}
      {user && (
        <>
          <p className="alert" role="alert">
            {`${user.name ? `Tài khoản ${user.name}` : 'Tài khoản này'} chưa được phân quyền ${WORK}. Hãy liên hệ người quản trị thư viện của trường.`}
          </p>
          <form action="/api/auth/logout" method="post"><button type="submit">Đăng xuất</button></form>
        </>
      )}
    </main>
  );
}
