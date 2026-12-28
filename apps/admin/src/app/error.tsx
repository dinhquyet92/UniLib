'use client';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="state" role="alert">
      <h1>Trang chưa tải được</h1>
      <p>Hãy thử tải lại. Nếu vẫn lỗi, gửi mã bên dưới cho quản trị kỹ thuật.</p>
      {error.digest && <p className="code">Mã lỗi: <code>{error.digest}</code></p>}
      <div className="actions">
        <button type="button" className="main" onClick={reset}>Tải lại</button>
        <a className="button" href="/">Về trang đầu</a>
      </div>
    </main>
  );
}
