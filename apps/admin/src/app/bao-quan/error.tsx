'use client';

/** Lỗi khi tải báo cáo: nói rõ chưa tải được và cho thử lại, không mất phiên. */
export default function ReportError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="state" role="alert">
      <h1>Chưa tải được báo cáo toàn vẹn tệp</h1>
      <p>Máy chủ chưa trả lời được. Các tệp trong kho không bị ảnh hưởng. Hãy thử lại sau ít phút.</p>
      {error.digest && <p className="code">Mã lỗi: <code>{error.digest}</code></p>}
      <div className="actions">
        <button type="button" className="main" onClick={reset}>Thử lại</button>
        <a className="button" href="/">Về trang đầu</a>
      </div>
    </main>
  );
}
