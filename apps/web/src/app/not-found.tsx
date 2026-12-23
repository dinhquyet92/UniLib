import { SearchBox } from '../components/search-box';

export default function NotFound() {
  return (
    <main>
      <section className="band">
        <div className="wide">
          <SearchBox />
        </div>
      </section>
      <div className="wide">
        <h1>Không có trang này</h1>
        <p>Tài liệu có thể đã được gỡ hoặc địa chỉ bị gõ sai. Hãy thử tìm bằng ô phía trên.</p>
      </div>
    </main>
  );
}
