'use client';
import { dict } from '../i18n';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  // Trang lỗi chạy ở trình duyệt, không đọc được header: lấy ngôn ngữ từ thẻ <html lang>.
  const t = dict(typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'en' : 'vi').error;
  return (
    <main className="state" role="alert">
      <h1>{t.title}</h1>
      <p>{t.body}</p>
      {error.digest && <p className="code">{t.code}: <code>{error.digest}</code></p>}
      <div className="actions">
        <button type="button" className="button primary" onClick={reset}>{t.reload}</button>
        <a className="button" href="/">{t.home}</a>
      </div>
    </main>
  );
}
