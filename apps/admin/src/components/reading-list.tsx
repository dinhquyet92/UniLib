'use client';
import { useState } from 'react';
import { byline, type Card, type ReadingItem, REQUIREMENT, sendReserves, STATE, STATE_TAG } from '../lib/reserves';
import { explain } from '../lib/send';
import styles from './reading-list.module.css';

/** Danh mục của một học phần: kết quả đối chiếu từng dòng và việc thủ thư làm tiếp (docs/13, mục 13.9). */
export function ReadingList({ courseId, learners, initial }: { courseId: string; learners: number; initial: ReadingItem[] }) {
  const [items, setItems] = useState(initial);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState<{ text: string; good: boolean } | null>(null);
  const [searching, setSearching] = useState<string | null>(null);

  const count = (state: ReadingItem['state']) => items.filter((item) => item.state === state).length;
  const short = items.filter((item) => item.short).length;

  async function change(item: ReadingItem, body: object, done: string) {
    setBusy(item.id);
    setNote(null);
    const sent = await sendReserves<ReadingItem>('PUT', `items/${item.id}/match`, body);
    setBusy('');
    if (!sent.ok) return setNote({ text: explain(sent.problem), good: false });
    setItems(items.map((one) => (one.id === item.id ? sent.data : one)));
    setSearching(null);
    setNote({ text: done, good: true });
  }
  async function rematch() {
    setBusy('all');
    setNote(null);
    const sent = await sendReserves<{ checked: number; found: number; suggested: number }>('POST', `courses/${courseId}/rematch`);
    if (!sent.ok) {
      setBusy('');
      return setNote({ text: explain(sent.problem), good: false });
    }
    const fresh = await fetch(`/api/hoc-lieu/courses/${courseId}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    setBusy('');
    if (fresh) setItems(fresh.items);
    const { checked, found, suggested } = sent.data;
    setNote({
      text: checked === 0 ? 'Mọi dòng đều đã gắn biểu ghi.' : `Đã đối chiếu lại ${checked} dòng: ${found} dòng tìm thấy theo ISBN, ${suggested} dòng có gợi ý.`,
      good: true,
    });
  }

  const weeks = [...new Set(items.map((item) => item.week))];
  return (
    <section className="panel" aria-labelledby="danh-muc">
      <div className="head">
        <h2 id="danh-muc">Danh mục tài liệu</h2>
        <div className="row-buttons">
          <button type="button" disabled={busy !== '' || items.length === 0} onClick={() => void rematch()}>Đối chiếu lại</button>
          {count('missing') + count('suggested') > 0 && (
            <a className="button" href={`/api/hoc-lieu/missing?course=${courseId}`} download>Tải danh sách chưa có</a>
          )}
        </div>
      </div>
      {items.length === 0 ? (
        <p className="empty">Học phần này chưa có danh mục. Nhập tệp đề cương ở mục “Nhập tệp học phần”.</p>
      ) : (
        <p>
          {count('found')} đã có, {count('suggested')} gợi ý chờ xem, {count('missing')} chưa có.
          {short > 0 && <strong className="bad"> {short} tài liệu không đủ bản cho {learners.toLocaleString('vi')} người học.</strong>}
        </p>
      )}
      <p role="status" className={note?.good ? 'good' : 'bad'}>{note?.text}</p>
      {weeks.map((week) => (
        <div key={week ?? 'none'}>
          <h3 className={styles.week}>{week === null ? 'Chưa xếp tuần' : `Tuần ${week}`}</h3>
          <ul className="records">
            {items.filter((item) => item.week === week).map((item) => (
              <li key={item.id} className={styles.item}>
                <div>
                  <p className={styles.kind}>
                    <span className={`tag ${STATE_TAG[item.state]}`}>{STATE[item.state]}</span> {REQUIREMENT[item.requirement]}
                    {item.locator && ` · ${item.locator}`}
                  </p>
                  {item.citation && (
                    <>
                      <h4 className={styles.title}>{item.citation.title}</h4>
                      <p>{[byline(item.citation), item.citation.publisher, item.citation.isbn.length ? `ISBN ${item.citation.isbn.join(', ')}` : null].filter(Boolean).join(' · ')}</p>
                    </>
                  )}
                  {!item.citation && item.instance && <h4 className={styles.title}>{item.instance.title}</h4>}
                </div>
                <div className={styles.side}>
                  {item.state === 'found' && item.instance && (
                    <>
                      <Found card={item.instance} item={item} />
                      <div className="row-buttons">
                        <button type="button" disabled={busy !== ''} onClick={() => setSearching(searching === item.id ? null : item.id)}
                          aria-expanded={searching === item.id}>Đổi biểu ghi</button>
                        {item.citation && (
                          <button type="button" disabled={busy !== ''}
                            onClick={() => void change(item, { reject: item.instance!.id }, 'Đã gỡ biểu ghi khỏi dòng này. Lần đối chiếu sau sẽ không gợi ý lại biểu ghi đó.')}>
                            Không phải tài liệu này
                          </button>
                        )}
                      </div>
                    </>
                  )}
                  {item.state === 'suggested' && item.suggestion && (
                    <>
                      <p className={styles.compare}>Trong kho có: <CardText card={item.suggestion} /></p>
                      <div className="row-buttons">
                        <button type="button" className="main" disabled={busy !== ''}
                          onClick={() => void change(item, { instanceId: item.suggestion!.id }, `Đã xác nhận “${item.suggestion!.title}”.`)}>Đúng</button>
                        <button type="button" disabled={busy !== ''}
                          onClick={() => void change(item, { reject: item.suggestion!.id }, 'Đã ghi nhận gợi ý không đúng. Dòng này chuyển sang chưa có.')}>Không phải</button>
                        <button type="button" disabled={busy !== ''} onClick={() => setSearching(searching === item.id ? null : item.id)}
                          aria-expanded={searching === item.id}>Tìm biểu ghi khác</button>
                      </div>
                    </>
                  )}
                  {item.state === 'missing' && (
                    <>
                      <p className="muted">Kho chưa có tài liệu này, hoặc chưa tìm ra.</p>
                      <button type="button" disabled={busy !== ''} onClick={() => setSearching(searching === item.id ? null : item.id)}
                        aria-expanded={searching === item.id}>Tìm biểu ghi</button>
                    </>
                  )}
                  {searching === item.id && (
                    <Picker
                      initial={item.citation?.isbn[0] ?? item.citation?.title ?? ''}
                      busy={busy !== ''}
                      onPick={(card) => void change(item, { instanceId: card.id }, `Đã gắn “${card.title}” vào dòng này.`)}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function CardText({ card }: { card: Card }) {
  return (
    <>
      <strong>{card.title}</strong>
      {byline(card) && <> · {byline(card)}</>}
      {card.visibility !== 'public' && <> <span className="tag staff">Chưa công bố</span></>}
    </>
  );
}

function Found({ card, item }: { card: Card; item: ReadingItem }) {
  const h = item.holdings;
  const parts = h ? [
    `${h.copies} bản in`,
    h.unlimited ? 'đọc online không giới hạn' : h.seats ? `${h.seats} chỗ đọc online cùng lúc` : null,
  ].filter(Boolean).join(', ') : '';
  return (
    <>
      <p className={styles.compare}>
        Đã gắn: <CardText card={card} />
        {item.matchedBy === 'isbn' && <span className="muted"> (trùng ISBN)</span>}
      </p>
      <p>
        {parts}
        {item.need !== null && (item.short
          ? <strong className="bad"> · Thiếu: cần {item.need}, có {h ? h.copies + h.seats : 0}</strong>
          : <span className="good"> · Đủ</span>)}
      </p>
    </>
  );
}

function Picker({ initial, busy, onPick }: { initial: string; busy: boolean; onPick: (card: Card) => void }) {
  const [q, setQ] = useState(initial);
  const [found, setFound] = useState<Card[] | null>(null);
  const [error, setError] = useState('');
  async function search() {
    setError('');
    const sent = await sendReserves<Card[]>('GET', `records?${new URLSearchParams({ q: q.slice(0, 200) })}`);
    if (!sent.ok) return setError(explain(sent.problem));
    setFound(sent.data);
  }
  return (
    <div className={styles.picker}>
      <form role="search" className="search" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <label className="visually-hidden" htmlFor="tim-bieu-ghi">Nhan đề, tác giả hoặc ISBN</label>
        <input id="tim-bieu-ghi" type="search" value={q} maxLength={200} onChange={(e) => setQ(e.target.value)} placeholder="Nhan đề, tác giả hoặc ISBN" />
        <button type="submit">Tìm</button>
      </form>
      {error && <p className="error">{error}</p>}
      {found && found.length === 0 && <p className="muted">Không thấy biểu ghi nào. Nếu thư viện có sách này, hãy biên mục trước rồi tìm lại.</p>}
      {found && found.length > 0 && (
        <ul className={styles.results}>
          {found.map((card) => (
            <li key={card.id}>
              <span><CardText card={card} /></span>
              <button type="button" disabled={busy} onClick={() => onPick(card)} aria-label={`Chọn ${card.title}`}>Chọn</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
