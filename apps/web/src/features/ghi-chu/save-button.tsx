import { me } from '../../lib/auth';
import { myShelves, outcomeOf } from './data';
import './ghi-chu.css';

/** "Lưu vào tủ sách" ở trang tài liệu. Chỉ bạn đọc đã đăng nhập mới thấy. */
export async function SaveToShelf({ instanceId, back, outcome: code }: { instanceId: string; back: string; outcome?: string }) {
  if ((await me())?.kind !== 'member') return null;
  const shelves = await myShelves();
  if (!shelves) return null;
  const outcome = outcomeOf(code);
  const saved = shelves.filter((shelf) => shelf.items.some((item) => item.instanceId === instanceId));
  const free = shelves.filter((shelf) => !saved.includes(shelf));
  return (
    <section aria-label="Tủ sách">
      {outcome && <p className={outcome.good ? 'notice good-notice' : 'notice'} role="status">{outcome.text}</p>}
      {saved.length > 0 && (
        <p className="muted">Đã lưu trong <a href="/tai-khoan#tu-sach">{saved.map(({ name }) => name).join(', ')}</a>.</p>
      )}
      {(free.length > 0 || shelves.length === 0) && (
        <form action="/api/ghi-chu" method="post" className="shelf-form">
          <input type="hidden" name="viec" value="luu" />
          <input type="hidden" name="tai-lieu" value={instanceId} />
          <input type="hidden" name="ve" value={back} />
          {free.length > 1 && (
            <label>Tủ <select name="id">{free.map((shelf) => <option key={shelf.id} value={shelf.id}>{shelf.name}</option>)}</select></label>
          )}
          {free.length === 1 && <input type="hidden" name="id" value={free[0]!.id} />}
          <button type="submit" className="button">
            Lưu vào tủ sách{free.length === 1 && saved.length > 0 && ` “${free[0]!.name}”`}
          </button>
        </form>
      )}
    </section>
  );
}
