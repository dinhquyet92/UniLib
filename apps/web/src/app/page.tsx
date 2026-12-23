import { brand } from '../lib/brand';

const NOTICES: Record<string, string> = {
  'het-han': 'Lượt đăng nhập đã hết hạn. Hãy bấm Đăng nhập lại.',
  'tu-choi': 'Bạn chưa hoàn tất đăng nhập.',
  loi: 'Chưa đăng nhập được. Hãy thử lại; nếu vẫn lỗi, báo cho thư viện.',
  'chua-thoat-het':
    'Bạn đã thoát khỏi thư viện, nhưng có thể vẫn còn đăng nhập ở hệ thống tài khoản của trường. Nếu dùng máy chung, hãy đóng trình duyệt.',
};

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[]>> }) {
  const [look, query] = await Promise.all([brand(), searchParams]);
  const code = String(query['dang-nhap']);
  const notice = Object.hasOwn(NOTICES, code) ? NOTICES[code] : null;
  return (
    <>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <h1>{look.libraryName.vi}</h1>
      <p>Phần tìm kiếm và đọc tài liệu đang được xây dựng.</p>
    </>
  );
}
