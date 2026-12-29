import { area } from '../../i18n';
import { docText } from '../../i18n/areas/doc';
import { getLang } from '../../i18n/server';
import { me } from '../../lib/auth';
import { myShelves, outcomeOf } from './data';
import './ghi-chu.css';

/** "Lưu vào tủ sách" ở trang tài liệu. Chỉ bạn đọc đã đăng nhập mới thấy. */
export async function SaveToShelf({ instanceId, back, outcome: code }: { instanceId: string; back: string; outcome?: string }) {
  if ((await me())?.kind !== 'member') return null;
  const lang = await getLang();
  const t = area(lang, docText);
  const shelves = await myShelves();
  if (!shelves) return null;
  const found = outcomeOf(code);
  const outcome = found && lang !== 'vi' ? { ...found, text: t.shelfOutcomes[code as string] ?? found.text } : found;
  const saved = shelves.filter((shelf) => shelf.items.some((item) => item.instanceId === instanceId));
  const free = shelves.filter((shelf) => !saved.includes(shelf));
  return (
    <section aria-label={t.shelf.label}>
      {outcome && <p className={outcome.good ? 'notice good-notice' : 'notice'} role="status">{outcome.text}</p>}
      {saved.length > 0 && (
        <p className="muted">{t.shelf.savedIn} <a href="/tai-khoan#tu-sach">{saved.map(({ name }) => name).join(', ')}</a>.</p>
      )}
      {(free.length > 0 || shelves.length === 0) && (
        <form action="/api/ghi-chu" method="post" className="shelf-form">
          <input type="hidden" name="viec" value="luu" />
          <input type="hidden" name="tai-lieu" value={instanceId} />
          <input type="hidden" name="ve" value={back} />
          {free.length > 1 && (
            <label>{t.shelf.shelf} <select name="id">{free.map((shelf) => <option key={shelf.id} value={shelf.id}>{shelf.name}</option>)}</select></label>
          )}
          {free.length === 1 && <input type="hidden" name="id" value={free[0]!.id} />}
          <button type="submit" className="button">
            {t.shelf.save}{free.length === 1 && saved.length > 0 && ` “${free[0]!.name}”`}
          </button>
        </form>
      )}
    </section>
  );
}
