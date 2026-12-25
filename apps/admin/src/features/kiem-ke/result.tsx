import { KINDS, type Scanned } from './types';

export function Result({ code, title, shelf, expectedShelf, kind }: Scanned) {
  return (
    <li>
      <div>
        <h3>{title ?? 'Không rõ nhan đề'}</h3>
        <p>{code}{kind === 'misplaced' && `. Đúng kệ: ${expectedShelf ?? 'chưa khai'}${shelf ? `, đang ở ${shelf}` : ''}`}</p>
        {kind && <p>{KINDS[kind][1]}.</p>}
      </div>
      <div className="record-side"><span className={kind ? 'tag staff' : 'tag public'}>{kind ? KINDS[kind][0] : 'Đúng chỗ'}</span></div>
    </li>
  );
}
