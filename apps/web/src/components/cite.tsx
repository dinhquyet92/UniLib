'use client';
import { useState } from 'react';
import { area, type Lang } from '../i18n';
import { docText } from '../i18n/areas/doc';
import { useLang } from '../i18n/use-lang';

/** Khung trích dẫn trên trang tài liệu (docs/17, mục 17.3): APA hiện sẵn, chép được, tải BibTeX và RIS. */
export function Cite({ id, apa, lang: given }: { id: string; apa: { text: string; italic: boolean }[]; lang?: Lang }) {
  const t = area(useLang(given), docText).cite;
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
      setSaid(t.copied);
    } catch {
      setSaid(t.copyFailed);
    }
  }
  return (
    <section aria-labelledby="trich-dan">
      <h2 id="trich-dan">{t.heading}</h2>
      <p className="muted">{t.style}</p>
      <blockquote className="citation">{apa.map(({ text, italic }, i) => (italic ? <i key={i}>{text}</i> : <span key={i}>{text}</span>))}</blockquote>
      <div className="cite-actions">
        <button type="button" className="button" onClick={() => void copy()}>{t.copy}</button>
        <a className="button" href={`/api/trich-dan/${id}?dinh-dang=bibtex`} download>{t.bibtex}</a>
        <a className="button" href={`/api/trich-dan/${id}?dinh-dang=ris`} download>{t.ris}</a>
      </div>
      <p className="muted small">{t.risHint}</p>
      <p role="status" className="small">{said}</p>
    </section>
  );
}
