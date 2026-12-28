import '../../components/circulation.css';
import type { AccountSectionProps } from '../../lib/account-section';
import { area } from '../../i18n';
import { ghiChu } from '../../i18n/areas/ghi-chu';
import { myNotes, myShelves, outcomeOf } from './data';
import './ghi-chu.css';

export const order = 500;

/** Ghi chú và tủ sách của bạn đọc. Biểu mẫu thường, không cần JavaScript. */
export default async function NotesAndShelves({ query, lang }: AccountSectionProps) {
  const t = area(lang, ghiChu);
  const [mine, shelves] = await Promise.all([myNotes(), myShelves()]);
  if (!mine || !shelves) return null;
  const outcome = outcomeOf(query['ghi-chu'], t.outcomes);
  return (
    <>
      <section id="tu-sach" aria-labelledby="tu-sach-ten">
        <h2 id="tu-sach-ten">{t.shelves}</h2>
        {outcome && <p className={outcome.good ? 'notice good-notice' : 'notice'} role="status">{outcome.text}</p>}
        {shelves.length === 0 && <p className="muted">{t.noShelves}</p>}
        {shelves.map((shelf) => (
          <div key={shelf.id}>
            <h3>{shelf.name} ({shelf.items.length})</h3>
            <ul className="shelf-items">
              {shelf.items.map((item) => (
                <li key={item.instanceId}>
                  {item.title ? <a href={`/${lang}/tai-lieu/${item.instanceId}`}>{item.title}</a> : <span className="muted">{t.gone}</span>}
                  <Action what="bo" id={shelf.id} item={item.instanceId} label={t.remove} name={t.removeLabel(item.title, shelf.name)} />
                </li>
              ))}
            </ul>
            <Action what="xoa-tu" id={shelf.id} label={t.deleteShelf} name={t.deleteShelfLabel(shelf.name)} />
          </div>
        ))}
        <form action="/api/ghi-chu" method="post" className="shelf-form">
          <input type="hidden" name="viec" value="tao-tu" />
          <label>{t.newShelf} <input name="ten" maxLength={100} required /></label>
          <button type="submit" className="button">{t.addShelf}</button>
        </form>
      </section>
      <section id="ghi-chu" aria-labelledby="ghi-chu-ten">
        <h2 id="ghi-chu-ten">{t.notes}</h2>
        {mine.notes.length === 0 ? <p className="muted">{t.noNotes}</p> : (
          <ul className="my-list">
            {mine.notes.map((note) => {
              const where = t.where(note.title, note.label, note.page);
              return (
                <li key={note.id}>
                  <div>
                    {note.title ? <a href={`/${lang}/doc/${note.objectId}`}><strong>{where}</strong></a> : <strong>{where}</strong>}
                    {note.quote && <span className="muted">“{note.quote}”</span>}
                    <form action="/api/ghi-chu" method="post" className="note-form">
                      <input type="hidden" name="viec" value="sua" />
                      <input type="hidden" name="id" value={note.id} />
                      <label>{t.content} <textarea name="noi-dung" rows={3} maxLength={4000} defaultValue={note.body} required /></label>
                      <label>
                        {t.audience}
                        <select name="lop" defaultValue={note.sectionId ?? ''}>
                          <option value="">{t.onlyMe}</option>
                          {mine.sections.map((s) => <option key={s.id} value={s.id}>{t.section(s.courseCode, s.term)}</option>)}
                          {note.sectionId && !mine.sections.some((s) => s.id === note.sectionId) && <option value={note.sectionId}>{t.sectionEnded}</option>}
                        </select>
                      </label>
                      <button type="submit" className="button" aria-label={t.saveLabel(where)}>{t.save}</button>
                    </form>
                  </div>
                  <Action what="xoa" id={note.id} label={t.delete} name={t.deleteLabel(where)} />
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
