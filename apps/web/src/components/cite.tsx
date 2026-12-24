'use client';
import { useState } from 'react';

/** Khung trích dẫn trên trang tài liệu (docs/13, mục 13.3): APA hiện sẵn, chép được, tải BibTeX và RIS. */
export function Cite({ id, apa }: { id: string; apa: { text: string; italic: boolean }[] }) {
  const [said, setSaid] = useState('');
  const text = apa.map(({ text }) => text).join('');
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  async function copy() {
    try {
      // Có cả bản định dạng, để dán vào Word giữ được chữ nghiêng.
      const html = apa.map(({ text, italic }) => (italic ? `<i>${escape(text)}</i>` : escape(text))).join('');
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }),
        })]);
      } else await navigator.clipboard.writeText(text);
      setSaid('Đã chép trích dẫn.');
    } catch {
      setSaid('Trình duyệt không cho chép tự động. Hãy bôi đen đoạn trích dẫn rồi chép.');
    }
  }
  return (
    <section aria-labelledby="trich-dan">
      <h2 id="trich-dan">Trích dẫn</h2>
      <p className="muted">Theo APA, ấn bản 7</p>
      <blockquote className="citation">{apa.map(({ text, italic }, i) => (italic ? <i key={i}>{text}</i> : <span key={i}>{text}</span>))}</blockquote>
      <div className="cite-actions">
        <button type="button" className="button" onClick={() => void copy()}>Chép</button>
        <a className="button" href={`/api/trich-dan/${id}?dinh-dang=bibtex`} download>Tải BibTeX</a>
        <a className="button" href={`/api/trich-dan/${id}?dinh-dang=ris`} download>Tải RIS</a>
      </div>
      <p className="muted small">Tệp RIS mở thẳng được bằng Zotero, EndNote, Mendeley.</p>
      <p role="status" className="small">{said}</p>
    </section>
  );
}
