import type { ReactNode } from 'react';
import { Cover } from '../../components/cover';
import { documentPath, kindLabel } from '../../lib/labels';
import type { Card } from './api';
import './duyet-kho.css';

export const BUSY = 'Duyệt kho tạm gián đoạn, thử lại sau.';
export const EMPTY = 'Chưa có tài liệu công khai trong mục này.';
export const RESET = 'Liên kết trang không còn dùng được, đã quay về đầu danh sách.';

type Query = Record<string, string | undefined>;
export const href = (path: string, query: Query): string => {
  const params = new URLSearchParams(Object.entries(query).filter((pair): pair is [string, string] => Boolean(pair[1])));
  return params.size ? `${path}?${params}` : path;
};

/** Đầu trang: nền màu chính như trang tìm kiếm, kèm dòng đường dẫn. */
export function Head({ title, trail, children }: { title: string; trail: { href?: string; label: string }[]; children?: ReactNode }) {
  return (
    <section className="band">
      <div className="wide">
        <nav className="trail" aria-label="Đường dẫn">
          {trail.map(({ href: to, label }, i) => (
            <span key={label}>{i > 0 && ' › '}{to ? <a href={to}>{label}</a> : label}</span>
          ))}
        </nav>
        <h1>{title}</h1>
        {children}
      </div>
    </section>
  );
}

const LETTERS = [...'abcdefghijklmnopqrstuvwxyz'];
/** Dải chữ cái bằng liên kết thường; chữ đang chọn có aria-current. */
export function Letters({ path, current, extra = {} }: { path: string; current: string | undefined; extra?: Query }) {
  const items: [string | undefined, string][] = [
    [undefined, 'Tất cả'], ...LETTERS.map((letter): [string, string] => [letter, letter.toUpperCase()]), ['0-9', '0–9'], ['khac', 'Khác'],
  ];
  return (
    <nav className="letters" aria-label="Chữ đầu">
      {items.map(([value, label]) => (
        <a key={label} href={href(path, { ...extra, 'bat-dau': value })} aria-current={value === current ? 'true' : undefined}>
          {label}
        </a>
      ))}
    </nav>
  );
}

/** "Trước" và "Sau" theo con trỏ. `lui` giữ các con trỏ đã đi qua để quay lại được; trang đầu ghi là "-". */
export function Pager({ path, query, cursor, back, next }: { path: string; query: Query; cursor: string | undefined; back: string | undefined; next: string | null }) {
  const trail = back ? back.split('.') : [];
  const previous = trail.at(-1);
  const forward = next && [...trail, cursor ?? '-'].slice(-30).join('.');
  if (!previous && !next) return null;
  return (
    <nav className="pages" aria-label="Trang danh sách">
      {previous && (
        <a className="button" rel="prev" href={href(path, { ...query, trang: previous === '-' ? undefined : previous, lui: trail.slice(0, -1).join('.') || undefined })}>
          Trang trước
        </a>
      )}
      {(previous || cursor) && <a href={href(path, query)}>Về đầu danh sách</a>}
      {next && (
        <a className="button" rel="next" href={href(path, { ...query, trang: next, lui: forward || undefined })}>
          Trang sau
        </a>
      )}
    </nav>
  );
}

export const Notice = ({ children }: { children: ReactNode }) => <p className="notice" role="status">{children}</p>;

const SUMMARY = 240;
/** Danh sách thẻ tài liệu, cùng dạng với kết quả tìm kiếm. */
export function CardList({ cards }: { cards: Card[] }) {
  return (
    <ul className="result-list">
      {cards.map((card) => {
        const summary = card.abstract?.vi?.trim();
        const facts = [kindLabel(card.kind), card.publishedYear].filter(Boolean).join(', ');
        return (
          <li key={card.id}>
            <Cover id={card.id} title={card.title} />
            <div className="result">
              <div className="muted">{facts}</div>
              <h2><a href={documentPath(card.id, card.title)}>{card.title}</a></h2>
              {card.authors.length > 0 && <div>{card.authors.join(', ')}</div>}
              {summary && <p className="muted">{summary.length > SUMMARY ? `${summary.slice(0, SUMMARY).trimEnd()}…` : summary}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Danh sách mục (tác giả, chủ đề) kèm số tài liệu. */
export function EntryList({ entries }: { entries: { href: string; label: string; count: number }[] }) {
  return (
    <ul className="entries">
      {entries.map(({ href: to, label, count }) => (
        <li key={to}>
          <a href={to}>{label}</a>
          <small>{count.toLocaleString('vi')}</small>
        </li>
      ))}
    </ul>
  );
}

export function Unavailable() {
  return (
    <main className="wide">
      <h1>{BUSY}</h1>
      <p><a href="/vi/duyet-kho">Về trang Duyệt kho</a></p>
    </main>
  );
}

/** Địa chỉ chính tắc của một bộ sưu tập: mã và tên không dấu, như trang tài liệu. */
export function collectionPath(id: string, name: string): string {
  const slug = name
    .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ', 'd')
    .replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-+|-+$/g, '');
  return `/vi/bo-suu-tap/${id}${slug && `/${slug}`}`;
}
