import { type Duplicate, VISIBILITY } from '../lib/cataloging';

const REASONS = { isbn: 'Trùng ISBN', doi: 'Trùng DOI', title: 'Nhan đề gần giống' };

export function Duplicates({ found, busy, onAccept }: { found: Duplicate[]; busy: boolean; onAccept: () => void }) {
  return (
    <div className="alert" role="alert" tabIndex={-1} ref={(node) => node?.focus()}>
      <h2>Có thể tài liệu này đã có</h2>
      <p>Chưa lưu gì. Nếu là cùng một ấn bản, hãy mở biểu ghi có sẵn và thêm bản in vào đó.</p>
      <ul>
        {found.map(({ id, title, authors, publishedYear, visibility, reason }) => (
          <li key={id}>
            <a href={`/bien-muc/${id}`} target="_blank" rel="noreferrer">{title}<span className="visually-hidden"> (mở thẻ mới)</span></a>
            {' '}
            {[authors.join('; '), publishedYear, VISIBILITY[visibility], REASONS[reason]].filter(Boolean).join(' · ')}
          </li>
        ))}
      </ul>
      <button type="button" disabled={busy} onClick={onAccept}>Đây là tài liệu khác, vẫn lưu</button>
    </div>
  );
}
