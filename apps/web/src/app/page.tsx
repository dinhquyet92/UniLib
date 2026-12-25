import { SearchBox } from '../components/search-box';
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
    <main>
      {/* Ảnh của trường nằm dưới lớp phủ màu chính để chữ trắng vẫn đọc được trên mọi ảnh. */}
      <section
        className="band home"
        style={look.hero ? { backgroundImage: `linear-gradient(color-mix(in srgb, var(--primary) 85%, transparent), color-mix(in srgb, var(--primary) 85%, transparent)), url(/nhan-dien/${look.hero})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}
      >
        <div className="wide">
          <h1>Tìm sách, luận văn và học liệu của trường</h1>
          <SearchBox />
        </div>
      </section>
      <div className="wide">
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
        <p>
          <a href="/vi/tim-kiem?sort=newest">Xem tài liệu mới nhất của {look.libraryName.vi}</a>
        </p>
      </div>
    </main>
  );
}
