import '../../components/circulation.css';
import type { AccountSectionProps } from '../../lib/account-section';
import { myNotes, myShelves, outcomeOf } from './data';
import './ghi-chu.css';

export const order = 500;

/** Ghi chú và tủ sách của bạn đọc. Biểu mẫu thường, không cần JavaScript. */
export default async function NotesAndShelves({ query }: AccountSectionProps) {
  const [mine, shelves] = await Promise.all([myNotes(), myShelves()]);
  if (!mine || !shelves) return null;
  const outcome = outcomeOf(query['ghi-chu']);
  return (
    <>
      <section id="tu-sach" aria-labelledby="tu-sach-ten">
        <h2 id="tu-sach-ten">Tủ sách</h2>
        {outcome && <p className={outcome.good ? 'notice good-notice' : 'notice'} role="status">{outcome.text}</p>}
        {shelves.length === 0 && <p className="muted">Bạn chưa lưu tài liệu nào. Trang của mỗi tài liệu có nút “Lưu vào tủ sách”.</p>}
        {shelves.map((shelf) => (
          <div key={shelf.id}>
            <h3>{shelf.name} ({shelf.items.length})</h3>
            <ul className="shelf-items">
              {shelf.items.map((item) => (
                <li key={item.instanceId}>
                  {item.title ? <a href={`/vi/tai-lieu/${item.instanceId}`}>{item.title}</a> : <span className="muted">Tài liệu không còn công bố</span>}
                  <Action what="bo" id={shelf.id} item={item.instanceId} label="Bỏ ra" name={`Bỏ ${item.title ?? 'tài liệu'} khỏi ${shelf.name}`} />
                </li>
              ))}
            </ul>
            <Action what="xoa-tu" id={shelf.id} label="Xoá tủ này" name={`Xoá tủ ${shelf.name}`} />
          </div>
        ))}
        <form action="/api/ghi-chu" method="post" className="shelf-form">
          <input type="hidden" name="viec" value="tao-tu" />
          <label>Tên tủ mới <input name="ten" maxLength={100} required /></label>
          <button type="submit" className="button">Thêm tủ</button>
        </form>
      </section>
      <section id="ghi-chu" aria-labelledby="ghi-chu-ten">
        <h2 id="ghi-chu-ten">Ghi chú của bạn</h2>
        {mine.notes.length === 0 ? <p className="muted">Bạn chưa có ghi chú nào.</p> : (
          <ul className="my-list">
            {mine.notes.map((note) => {
              const where = `${note.title ?? 'Tài liệu không còn công bố'}, ${note.label}, trang ${note.page}`;
              return (
                <li key={note.id}>
                  <div>
                    {note.title ? <a href={`/vi/doc/${note.objectId}`}><strong>{where}</strong></a> : <strong>{where}</strong>}
                    {note.quote && <span className="muted">“{note.quote}”</span>}
                    <form action="/api/ghi-chu" method="post" className="note-form">
                      <input type="hidden" name="viec" value="sua" />
                      <input type="hidden" name="id" value={note.id} />
                      <label>Nội dung <textarea name="noi-dung" rows={3} maxLength={4000} defaultValue={note.body} required /></label>
                      <label>
                        Ai đọc được
                        <select name="lop" defaultValue={note.sectionId ?? ''}>
                          <option value="">Chỉ mình tôi</option>
                          {mine.sections.map((s) => <option key={s.id} value={s.id}>Lớp {s.courseCode}, {s.term}</option>)}
                          {note.sectionId && !mine.sections.some((s) => s.id === note.sectionId) && <option value={note.sectionId}>Lớp đã kết thúc</option>}
                        </select>
                      </label>
                      <button type="submit" className="button" aria-label={`Lưu ghi chú: ${where}`}>Lưu</button>
                    </form>
                  </div>
                  <Action what="xoa" id={note.id} label="Xoá" name={`Xoá ghi chú: ${where}`} />
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

function Action({ what, id, item, label, name }: { what: string; id: string; item?: string; label: string; name: string }) {
  return (
    <form action="/api/ghi-chu" method="post">
      <input type="hidden" name="viec" value={what} />
      <input type="hidden" name="id" value={id} />
      {item && <input type="hidden" name="tai-lieu" value={item} />}
      <button type="submit" className="button" aria-label={name}>{label}</button>
    </form>
  );
}
