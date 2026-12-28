'use client';

import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ReaderNotes } from '../features/ghi-chu/reader-notes';
import { area, type Lang } from '../i18n';
import { docText } from '../i18n/areas/doc';
import { usage } from '../lib/reading';
import { beacon, type OutlineItem, type ReadingSession, Stopped, TextUnavailable } from '../lib/reading-session';
import { Icon, type InText, TextHits } from './reader-parts';

/**
 * Trình đọc cho tài liệu được bảo vệ (docs/dac-ta/bao-ve-noi-dung.md, mục 4.5): máy chủ phát ảnh từng
 * trang đã đóng dấu, trình duyệt không bao giờ có tệp PDF. Các chặn ở giao diện (không chọn chữ, tắt kéo
 * thả và menu chuột phải) chỉ là lớp phụ; chỗ chặn thật nằm ở cổng media.
 */
interface Props {
  readonly lang: Lang;
  /** Phiên do `Reader` đã mở; vòng đời (đóng, gia hạn, dừng) vẫn do `Reader` giữ. */
  readonly session: ReadingSession;
  readonly id: string;
  readonly title: string;
  readonly label: string;
  readonly back: string;
  readonly page: number | null;
  readonly notes?: boolean;
  readonly notice: string | null;
  readonly lookFor?: string | null;
}

const AHEAD = 2; // chỉ giữ ảnh các trang trong ±2 quanh trang đang xem
const ZOOMS = [60, 80, 100, 125, 150, 200, 250, 300];
const [MIN_ZOOM, MAX_ZOOM] = [60, 300];
const SETTLE = 250; // ngừng cuộn chừng này thì mới tải, để kéo thanh cuộn không xin hàng chục trang
const MAX_TEXTS = 6;

type Panel = 'contents' | 'find' | 'notes' | null;
type Words = { page: number; state: 'loading' | 'ok' | 'busy' | 'failed'; text: string };

export function PageReader({ lang, session, id, title, label, back, page: savedPage, notes = false, notice, lookFor = null }: Props) {
  const text = area(lang, docText);
  const t = text.bar;
  const p = text.paged;
  const total = session.pages;
  const start = Math.min(Math.max(savedPage ?? 1, 1), total);
  const box = useRef<HTMLDivElement>(null);
  const cells = useRef<(HTMLDivElement | null)[]>([]);
  const findInput = useRef<HTMLInputElement>(null);
  const contentsButton = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState(start);
  const [center, setCenter] = useState(start);
  const [typed, setTyped] = useState<string | null>(null);
  const [zoom, setZoom] = useState(100);
  const [width, setWidth] = useState(0);
  const [night, setNight] = useState(false);
  const [panel, setPanel] = useState<Panel>(lookFor ? 'find' : null);
  const [said, setSaid] = useState('');
  const [urls, setUrls] = useState<ReadonlyMap<number, string>>(new Map());
  const [query, setQuery] = useState(lookFor ?? '');
  const [inText, setInText] = useState<{ q: string; result: InText } | null>(null);
  const [reading, setReading] = useState(false);
  const [words, setWords] = useState<Words | null>(null);
  const textTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Ảnh đang giữ và đang tải; ngoài state vì phải dọn được cả khi huỷ trình đọc.
  const held = useRef({ urls: new Map<number, string>(), pending: new Map<number, AbortController>(), current: start });
  const shown = useRef(start);
  const saved = useRef(savedPage ?? 0);
  const saving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const texts = useRef(new Map<number, string>());
  const first = useRef(true);

  const savePage = useCallback(() => {
    clearTimeout(saving.current);
    if (shown.current === saved.current) return;
    saved.current = shown.current;
    beacon('position', { objectId: id, page: shown.current });
  }, [id]);

  const go = useCallback((to: number) => {
    const n = Math.min(Math.max(1, Math.round(to)), total);
    // Nhảy tức thì, không cuộn mượt: cuộn mượt lướt qua các trang giữa và khiến chúng bị tải.
    cells.current[n - 1]?.scrollIntoView({ block: 'start', behavior: 'auto' });
    setPage(n);
    setSaid(t.pageOf(n, total));
  }, [total, t]);

  // Bố cục dựng sẵn từ kích thước trang nên chiều cao đúng ngay từ đầu, kể cả khi ảnh chưa tới.
  useEffect(() => {
    const view = box.current as HTMLDivElement;
    setWidth(view.clientWidth);
    const resize = new ResizeObserver(() => setWidth(view.clientWidth));
    resize.observe(view);
    cells.current[start - 1]?.scrollIntoView({ block: 'start', behavior: 'auto' });
    // Trang nằm ở giữa khung nhìn là trang đang đọc.
    const middle = new Set<number>();
    const watch = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const n = Number((entry.target as HTMLElement).dataset.n);
        if (entry.isIntersecting) middle.add(n);
        else middle.delete(n);
      }
      if (middle.size) setPage(Math.min(...middle));
    }, { root: view, rootMargin: '-50% 0px -50% 0px', threshold: 0 });
    for (const cell of cells.current) if (cell) watch.observe(cell);
    if (matchMedia('(hover: hover)').matches) view.focus({ preventScroll: true });
    return () => {
      resize.disconnect();
      watch.disconnect();
    };
  }, [start, total]);

  useEffect(() => setNight(localStorage.getItem('nen-toi') === '1'), []);

  // Trang đang xem: nhớ vị trí và đợi cuộn xong mới đổi cửa sổ tải.
  useEffect(() => {
    shown.current = page;
    held.current.current = page;
    clearTimeout(saving.current);
    saving.current = setTimeout(savePage, 1_500);
    const settle = setTimeout(() => setCenter(page), first.current ? 0 : SETTLE);
    first.current = false;
    return () => clearTimeout(settle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // Cửa sổ ±2: tải trang mới vào, nhả trang đã ra ngoài.
  useEffect(() => {
    const mine = held.current;
    const wanted = new Set<number>();
    for (let n = Math.max(1, center - AHEAD); n <= Math.min(total, center + AHEAD); n++) wanted.add(n);
    let changed = false;
    for (const [n, url] of mine.urls) {
      if (wanted.has(n)) continue;
      mine.urls.delete(n);
      URL.revokeObjectURL(url);
      changed = true;
    }
    for (const [n, request] of mine.pending) {
      if (wanted.has(n)) continue;
      request.abort();
      mine.pending.delete(n);
    }
    if (changed) setUrls(new Map(mine.urls));
    // Trang đang xem tải trước, rồi tới các trang kề.
    for (const n of [...wanted].sort((a, b) => Math.abs(a - center) - Math.abs(b - center))) {
      if (mine.urls.has(n) || mine.pending.has(n)) continue;
      const request = new AbortController();
      mine.pending.set(n, request);
      if (n === mine.current) setSaid(p.loadingPage(n));
      session.page(n, request.signal).then(
        (blob) => {
          if (request.signal.aborted) return;
          mine.pending.delete(n);
          mine.urls.set(n, URL.createObjectURL(blob));
          setUrls(new Map(mine.urls));
          if (n === mine.current) setSaid(p.loadedPage(n));
        },
        (error: unknown) => {
          mine.pending.delete(n);
          if (!(error instanceof Stopped)) console.error('Không tải được trang:', (error as Error).message); // phiên tự báo lý do dừng
        },
      );
    }
  }, [center, total, session, p]);

  // Huỷ trình đọc: dừng mọi lần tải và nhả mọi ảnh.
  useEffect(() => {
    const mine = held.current;
    const hide = () => document.visibilityState === 'hidden' && savePage();
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', savePage);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', savePage);
      savePage();
      for (const request of mine.pending.values()) request.abort();
      mine.pending.clear();
      for (const url of mine.urls.values()) URL.revokeObjectURL(url);
      mine.urls.clear();
    };
  }, [savePage]);

  // Chế độ văn bản: chỉ lấy chữ trang đang xem, sau khi ngừng cuộn, vì mỗi lần lấy tính vào hạn mức.
  useEffect(() => {
    if (!reading) return setWords(null);
    const known = texts.current.get(center);
    if (known !== undefined) return setWords({ page: center, state: 'ok', text: known });
    setWords({ page: center, state: 'loading', text: '' });
    let alive = true;
    session.pageText(center).then(
      (text) => {
        if (!alive) return;
        texts.current.set(center, text);
        if (texts.current.size > MAX_TEXTS) texts.current.delete(texts.current.keys().next().value as number);
        setWords({ page: center, state: 'ok', text });
      },
      (error: unknown) => {
        if (alive && !(error instanceof Stopped)) setWords({ page: center, state: error instanceof TextUnavailable && error.busy ? 'busy' : 'failed', text: '' });
      },
    );
    return () => {
      alive = false;
    };
  }, [reading, center, session]);

  const searchText = useCallback(async (text: string) => {
    const q = text.trim();
    if (q.length < 2) return setInText(null);
    setInText({ q, result: 'searching' });
    const result = await session.findText(q);
    setInText((now) => (now?.q === q ? { q, result: result ?? 'failed' } : now));
  }, [session]);
  useEffect(() => {
    if (lookFor) void searchText(lookFor);
  }, [lookFor, searchText]);
  useEffect(() => {
    if (panel === 'find') findInput.current?.select();
  }, [panel]);
  useEffect(() => () => clearTimeout(textTimer.current), []);

  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setPanel('find');
        findInput.current?.select();
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  const base = Math.max(240, Math.min(width - 24, 960));
  const side = Math.round((base * zoom) / 100);
  // Đổi cỡ hay đổi bề rộng khung (mở khung chữ, xoay máy) thì giữ trang đang xem ở đầu khung.
  const lastSide = useRef(side);
  useEffect(() => {
    if (lastSide.current === side) return;
    lastSide.current = side;
    cells.current[shown.current - 1]?.scrollIntoView({ block: 'start', behavior: 'auto' });
  }, [side]);
  const step = (direction: 1 | -1 | 0) => {
    const at = ZOOMS.indexOf(zoom);
    const next = direction === 0 ? 100 : ZOOMS[Math.min(Math.max(at + direction, 0), ZOOMS.length - 1)] ?? 100;
    setZoom(next);
    setSaid(t.zoomSaid(next));
  };
  const pageKeys = (event: KeyboardEvent) => {
    if (event.altKey || (event.shiftKey && event.key !== '+')) return;
    const zoomKey = event.key === '+' || event.key === '=' ? 1 : event.key === '-' ? -1 : event.key === '0' ? 0 : null;
    if (zoomKey !== null) {
      event.preventDefault();
      return step(zoomKey);
    }
    if (event.ctrlKey || event.metaKey) return;
    const view = box.current;
    const wide = !!view && view.scrollWidth > view.clientWidth + 1; // đang phóng to: trái, phải để cuộn ngang
    const to =
      event.key === 'Home' ? 1 : event.key === 'End' ? total
      : !wide && event.key === 'ArrowRight' ? page + 1
      : !wide && event.key === 'ArrowLeft' ? page - 1 : null;
    if (to === null) return;
    event.preventDefault();
    go(to);
  };
  const closePanel = () => {
    if (panel === 'find') setInText(null);
    if (panel === 'contents') contentsButton.current?.focus();
    else box.current?.focus({ preventScroll: true });
    setPanel(null);
  };
  const toggle = (name: Exclude<Panel, null>) => (panel === name ? closePanel() : setPanel(name));
  const narrow = () => matchMedia('(max-width: 880px)').matches;

  return (
    <div className={night ? 'reader night paged' : 'reader paged'}>
      <div className="reader-bar" role="banner">
        <a className="tool" href={back} aria-label={t.back} title={t.back}><Icon name="back" /></a>
        <div className="reader-title">
          <h1>{title}</h1>
          <span>{label}{session.reading?.copies && ` · ${usage(session.reading.copies, lang)}`}</span>
        </div>
        <button ref={contentsButton} className="tool" type="button" onClick={() => toggle('contents')} aria-expanded={panel === 'contents'} aria-label={t.contents} title={t.contents}><Icon name="contents" /></button>
        <button className="tool" type="button" onClick={() => toggle('find')} aria-expanded={panel === 'find'} aria-label={t.find} title={t.findTitle}><Icon name="find" /></button>
        {notes && (
          <button className="tool" type="button" onClick={() => toggle('notes')} aria-expanded={panel === 'notes'} aria-label={t.notes} title={t.notes}><Icon name="note" /></button>
        )}
        <button className="tool" type="button" aria-pressed={reading} onClick={() => setReading(!reading)} aria-label={p.textMode} title={p.textModeTitle}><Icon name="text" /></button>
        <button
          className="tool" type="button" aria-pressed={night} aria-label={t.night} title={t.night}
          onClick={() => {
            localStorage.setItem('nen-toi', night ? '0' : '1');
            setNight(!night);
          }}
        ><Icon name="night" /></button>
      </div>
      {panel === 'find' && (
        <form
          className="reader-find" role="search"
          onSubmit={(event) => {
            event.preventDefault();
            clearTimeout(textTimer.current);
            void searchText(query);
          }}
          onKeyDown={(event) => event.key === 'Escape' && closePanel()}
        >
          <input
            ref={findInput} type="search" value={query} aria-label={t.find} placeholder={t.find} autoComplete="off" enterKeyHint="search"
            onChange={(event) => {
              setQuery(event.target.value);
              clearTimeout(textTimer.current);
              if (!event.target.value.trim()) return setInText(null);
              textTimer.current = setTimeout(() => void searchText(event.target.value), 600); // tìm trên máy chủ khi ngừng gõ
            }}
          />
          <span role="status">{!inText ? '' : inText.result === 'searching' ? t.searching : typeof inText.result === 'object' ? p.pages(inText.result.total) : ''}</span>
          <button className="tool" type="submit" aria-label={p.search}><Icon name="find" /></button>
          <button className="tool" type="button" onClick={closePanel} aria-label={t.closeFind}><Icon name="close" /></button>
        </form>
      )}
      <div className="reader-body">
        {panel === 'find' && inText && (
          <nav className="reader-contents reader-hits" aria-label={t.inTextResults} onKeyDown={(event) => event.key === 'Escape' && closePanel()}>
            <div>
              <h2>{t.inText}</h2>
              <button className="tool" type="button" onClick={() => setInText(null)} aria-label={t.closeInText}><Icon name="close" /></button>
            </div>
            <p>{p.hitsNote}</p>
            <TextHits
              lang={lang} result={inText.result}
              go={(to) => {
                go(to);
                if (narrow()) setInText(null);
                box.current?.focus({ preventScroll: true });
              }}
            />
          </nav>
        )}
        {panel === 'contents' && (
          <nav className="reader-contents" aria-label={t.contents} onKeyDown={(event) => event.key === 'Escape' && closePanel()}>
            <div>
              <h2>{t.contents}</h2>
              <button className="tool" type="button" onClick={closePanel} aria-label={t.closeContents}><Icon name="close" /></button>
            </div>
            {session.outline.length === 0 ? <p>{t.noContents}</p> : (
              <Entries
                items={session.outline}
                go={(to) => {
                  go(to);
                  if (narrow()) setPanel(null);
                  box.current?.focus({ preventScroll: true });
                }}
              />
            )}
          </nav>
        )}
        {panel === 'notes' && (
          <nav className="reader-contents" aria-label={t.notes} onKeyDown={(event) => event.key === 'Escape' && closePanel()}>
            <div>
              <h2>{t.notes}</h2>
              <button className="tool" type="button" onClick={closePanel} aria-label={t.closeNotes}><Icon name="close" /></button>
            </div>
            <ReaderNotes
              lang={lang} objectId={id} page={page}
              go={(to) => {
                go(to);
                if (narrow()) setPanel(null);
              }}
            />
          </nav>
        )}
        <main className="reader-view">
          <div
            ref={box} className="reader-pages" tabIndex={0} role="document" aria-label={p.content}
            onKeyDown={pageKeys} onContextMenu={(event) => event.preventDefault()} onDragStart={(event) => event.preventDefault()}
          >
            {session.sizes.map(([w, h], i) => (
              <div
                key={i} ref={(node) => { cells.current[i] = node; }} className="paged-page" data-n={i + 1}
                style={{ width: side, aspectRatio: `${w} / ${h}` }} aria-busy={!urls.has(i + 1)}
              >
                {urls.get(i + 1) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={urls.get(i + 1)} alt={p.imageAlt(i + 1, total)} draggable={false} width={w} height={h} />
                ) : (
                  <span className="paged-wait" aria-hidden="true">{p.wait(i + 1)}</span>
                )}
              </div>
            ))}
          </div>
          {notice && <p className="reader-notice" role="alert">{notice}</p>}
        </main>
        {/* Vùng này có mặt suốt để trình đọc màn hình nhận thông báo khi nội dung đổi. */}
        <section className={reading ? 'reader-text' : 'visually-hidden'} aria-live="polite" lang="vi" aria-label={p.textRegion}>
          {reading && words && (
            <>
              <h2>{p.textHeading(words.page, total)}</h2>
              {words.state === 'loading' && <p>{p.textLoading}</p>}
              {words.state === 'busy' && <p>{p.textBusy}</p>}
              {words.state === 'failed' && <p>{p.textFailed}</p>}
              {words.state === 'ok' && (words.text.trim() ? <p className="reader-text-body">{words.text}</p> : <p>{p.textEmpty}</p>)}
            </>
          )}
        </section>
      </div>
      <div className="reader-bar" role="toolbar" aria-label={t.toolbar}>
        <button className="tool" type="button" onClick={() => go(page - 1)} disabled={page <= 1} aria-label={t.prev}><Icon name="up" /></button>
        <form
          className="reader-page"
          onSubmit={(event) => {
            event.preventDefault();
            const to = Number(typed);
            setTyped(null);
            if (Number.isInteger(to) && to > 0) go(to);
          }}
        >
          <label>
            <span>{t.page}</span>
            <input
              value={typed ?? String(page)} inputMode="numeric" autoComplete="off" aria-label={t.pageNumber}
              onChange={(event) => setTyped(event.target.value)} onFocus={(event) => event.target.select()} onBlur={() => setTyped(null)}
            />
          </label>
          <span>/ {total}</span>
        </form>
        <button className="tool" type="button" onClick={() => go(page + 1)} disabled={page >= total} aria-label={t.next}><Icon name="down" /></button>
        <span className="reader-gap" />
        <button className="tool" type="button" onClick={() => step(-1)} disabled={zoom <= MIN_ZOOM} aria-label={t.zoomOut}><Icon name="minus" /></button>
        <button className="tool" type="button" onClick={() => step(0)} aria-label={t.zoomLabel(zoom)} title={t.fit}>{zoom}%</button>
        <button className="tool" type="button" onClick={() => step(1)} disabled={zoom >= MAX_ZOOM} aria-label={t.zoomIn}><Icon name="plus" /></button>
      </div>
      <p className="visually-hidden" role="status">{said}</p>
      <p className="reader-print">{t.noPrint}</p>
    </div>
  );
}

function Entries({ items, go }: { items: readonly OutlineItem[]; go(page: number): void }): ReactNode {
  return (
    <ul>
      {items.map((item, i) => (
        <li key={i}>
          <button type="button" onClick={() => go(item.page)}>{item.title}</button>
          {item.children.length > 0 && <Entries items={item.children} go={go} />}
        </li>
      ))}
    </ul>
  );
}
