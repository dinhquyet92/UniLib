import { redirect } from 'next/navigation';
import { Crest } from '../components/shell';
import { ROLE as PATRON_RECORDS } from '../lib/account-issues';
import { TENANT_ADMIN } from '../lib/tenant-admin';
import { loginReady, me } from '../lib/auth';
import { brand } from '../lib/brand';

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
  if (user?.roles.some(({ role }) => role === 'cataloger')) redirect('/bien-muc');
  if (user?.roles.some(({ role }) => role === 'course_reserves')) redirect('/hoc-lieu');
  if (user?.roles.some(({ role }) => role === 'circulation_desk' || role === 'circulation_manager')) redirect('/quay');
  if (user?.roles.some(({ role }) => role === 'repository_manager')) redirect('/luan-van');
  if (user?.roles.some(({ role }) => role === PATRON_RECORDS)) redirect('/tai-khoan-chua-khop');
  if (user?.roles.some(({ role }) => role === TENANT_ADMIN)) redirect('/cau-hinh/phan-quyen');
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
            {user.name ? `Tài khoản ${user.name}` : 'Tài khoản này'} chưa được phân quyền biên mục, mượn trả, luận văn, học liệu, quản lý tài khoản bạn đọc hay quản trị trường. Hãy liên hệ người quản trị thư viện của trường.
          </p>
          <form action="/api/auth/logout" method="post"><button type="submit">Đăng xuất</button></form>
        </>
      )}
    </main>
  );
}
