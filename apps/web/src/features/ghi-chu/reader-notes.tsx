'use client';

import { type FormEvent, useCallback, useEffect, useState } from 'react';
import './ghi-chu.css';

interface Note {
  readonly id: string;
  readonly page: number;
  readonly body: string;
  readonly quote: string | null;
  readonly mine: boolean;
  readonly author: string | null;
}
interface Data {
  readonly notes: Note[];
  readonly sections: { readonly id: string; readonly courseCode: string; readonly term: string }[];
}
const MAX_QUOTE = 500;

/** Đoạn đang bôi đen trong trang tài liệu, hoặc rỗng. Đoạn bôi đen ở nơi khác thì không tính. */
const selected = (): string => {
  const selection = window.getSelection();
  const inPage = selection?.anchorNode?.parentElement?.closest('.pdfViewer');
  return inPage ? selection!.toString().replace(/\s+/g, ' ').trim().slice(0, MAX_QUOTE) : '';
};

/** Nhớ đoạn bôi đen gần nhất: bấm vào ô ghi chú là trình duyệt bỏ chọn. */
export function useQuote(): [string, (quote: string) => void] {
  const [quote, setQuote] = useState('');
  useEffect(() => {
    const keep = () => {
      const text = selected();
      if (text) setQuote(text);
    };
    document.addEventListener('selectionchange', keep);
    return () => document.removeEventListener('selectionchange', keep);
  }, []);
  return [quote, setQuote];
}

/** Khung ghi chú trong trình đọc: ghi cho trang đang mở, xem ghi chú của mình và của lớp (docs/dac-ta/phong-ghi-chu.md). */
export function ReaderNotes({ objectId, page, quote = '', clearQuote = () => {}, go }: {
  // Trình đọc ảnh trang không chọn được chữ nên không có đoạn trích: chỉ ghi chú theo trang.
  objectId: string; page: number; quote?: string; clearQuote?(): void; go(page: number): void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [body, setBody] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');

  const load = useCallback(async () => {
    const reply = await fetch(`/api/ghi-chu/doc?objectId=${objectId}`).catch(() => null);
    if (!reply?.ok) return setSaid('Chưa tải được ghi chú. Bạn thử lại sau.');
    setData((await reply.json()) as Data);
  }, [objectId]);
  useEffect(() => void load(), [load]);

  const send = async (request: () => Promise<Response>, done: string) => {
    setBusy(true);
    setSaid('');
    const reply = await request().catch(() => null);
    setBusy(false);
    if (!reply?.ok) return setSaid(reply?.status === 401 ? 'Phiên đã hết, hãy đăng nhập lại.' : 'Chưa làm được, bạn thử lại.');
    setSaid(done);
    await load();
    return true;
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const note = { objectId, page, body, quote, sectionId: sectionId || null };
    if (await send(() => fetch('/api/ghi-chu/doc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(note) }), 'Đã lưu ghi chú.')) {
      setBody('');
      clearQuote();
    }
  };

  return (
    <>
      <form onSubmit={save} className="reader-note-form">
        {quote && (
          <p className="reader-quote">
            “{quote}” <button type="button" onClick={clearQuote}>Bỏ đoạn trích</button>
          </p>
        )}
        <label>Ghi chú cho trang {page}<textarea value={body} rows={4} maxLength={4000} required onChange={(e) => setBody(e.target.value)} /></label>
        {data && data.sections.length > 0 && (
          <label>
            Ai đọc được
            <select value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
              <option value="">Chỉ mình tôi</option>
              {data.sections.map((s) => <option key={s.id} value={s.id}>Lớp {s.courseCode}, {s.term}</option>)}
            </select>
          </label>
        )}
        <button type="submit" className="button" disabled={busy}>Lưu ghi chú</button>
      </form>
      <p role="status">{said}</p>
      {data && data.notes.length === 0 && <p>Tài liệu này chưa có ghi chú.</p>}
      <ul>
        {data?.notes.map((note) => (
          <li key={note.id} className="reader-note">
            <button type="button" onClick={() => go(note.page)}><strong>Trang {note.page}</strong>{note.author && ` · ${note.author}`}</button>
            {note.quote && <p className="reader-quote">“{note.quote}”</p>}
            <p className="reader-note-body">{note.body}</p>
            {note.mine && (
              <button
                type="button" disabled={busy} aria-label={`Xoá ghi chú trang ${note.page}`}
                onClick={() => void send(() => fetch(`/api/ghi-chu/doc?id=${note.id}`, { method: 'DELETE' }), 'Đã xoá ghi chú.')}
              >Xoá</button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
