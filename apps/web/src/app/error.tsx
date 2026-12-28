'use client';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="state" role="alert">
      <h1>Trang chưa tải được</h1>
      <p>Lỗi này không do bạn. Hãy thử tải lại; nếu vẫn lỗi, gửi mã bên dưới cho thư viện.</p>
      {error.digest && <p className="code">Mã lỗi: <code>{error.digest}</code></p>}
      <div className="actions">
        <button type="button" className="button primary" onClick={reset}>Tải lại</button>
        <a className="button" href="/">Về trang chủ</a>
      </div>
    </main>
  );
}
