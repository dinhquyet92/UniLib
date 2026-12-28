/** Khung xương đúng bố cục trang kết quả: cột lọc bên trái, danh sách bên phải. */
export default function Loading() {
  return (
    <div className="results" aria-busy="true" aria-label="Đang tìm">
      <aside>
        <span className="skel" style={{ height: 24, width: '60%' }} />
        <span className="skel" style={{ height: 120, width: '100%' }} />
      </aside>
      <main>
        <ul className="skel-list">
          {[0, 1, 2].map((i) => (
            <li key={i}>
              <span className="skel" style={{ width: 92, height: 130, flex: 'none' }} />
              <div className="skel-lines grow">
                <span className="skel" style={{ height: 24, width: '60%' }} />
                <span className="skel" style={{ height: 16 }} />
                <span className="skel" style={{ height: 16, width: '70%' }} />
              </div>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
