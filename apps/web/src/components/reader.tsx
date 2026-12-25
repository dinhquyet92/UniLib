'use client';

import 'pdfjs-dist/legacy/web/pdf_viewer.css';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import type { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
import { type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ReaderNotes, useQuote } from '../features/ghi-chu/reader-notes';
import { type Reading, refusal, usage } from '../lib/reading';
import { beacon, ReadingSession, type Stop, type TextFound } from '../lib/reading-session';
import { Marked } from './marked';

interface Props {
  readonly id: string;
  readonly title: string;
  readonly label: string;
  /** Trang tài liệu, để quay lại. */
  readonly back: string;
  /** Trang mở đầu: trang đang đọc dở, hay trang khớp khi đến từ kết quả tìm; null là trang 1. */
  readonly page: number | null;
  /** Đến từ kết quả tìm trong nội dung: tìm sẵn câu này. */
  readonly find?: string | null;
  /** Bạn đọc của trường đọc tài liệu đã công bố thì ghi chú được. */
  readonly notes?: boolean;
}
type Outline = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>;
interface Open {
  readonly viewer: PDFViewer;
  readonly links: PDFLinkService;
  readonly events: EventBus;
  readonly session: ReadingSession;
}
interface Found { readonly current: number; readonly total: number; readonly pending: boolean }
/** Kết quả tìm trên máy chủ, trong toàn văn của bản đang mở. */
type InText = TextFound | 'busy' | 'failed' | 'searching';

const FAILED: Record<Extract<Stop, { kind: 'failed' }>['reason'], [title: string, help: string]> = {
  gone: ['Không tìm thấy bản đọc online này', 'Có thể thư viện đã gỡ hoặc đổi sang bản khác.'],
  changed: ['Thư viện vừa thay bản mới', 'Bạn mở lại để đọc bản mới.'],
  cookie: ['Trình duyệt đang chặn cookie', 'Trình đọc cần cookie của trang thư viện để giữ phiên đọc. Bạn cho phép cookie rồi mở lại.'],
  unsupported: ['Cổng chưa đọc được loại tệp này', 'Hiện trình đọc chỉ mở được PDF.'],
  unavailable: ['Chưa mở được tài liệu', 'Bạn thử lại sau ít phút. Nếu vẫn lỗi, bạn báo thư viện.'],
};
const ICON = {
  back: 'M15 5l-7 7 7 7', contents: 'M4 6h2M9 6h11M4 12h2M9 12h11M4 18h2M9 18h11', find: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20',
  night: 'M19 14.5A8 8 0 0 1 9.5 5 8 8 0 1 0 19 14.5z', download: 'M12 4v11M7 11l5 5 5-5M5 20h14', up: 'M5 15l7-7 7 7', down: 'M5 9l7 7 7-7',
  minus: 'M5 12h14', note: 'M5 4h14v11l-5 5H5zM14 20v-5h5M8 9h8M8 13h4', plus: 'M5 12h14M12 5v14', close: 'M6 6l12 12M18 6L6 18',
};
const Icon = ({ name }: { name: keyof typeof ICON }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={ICON[name]} />
  </svg>
);
const time = new Intl.DateTimeFormat('vi', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' });

/** Dấu mờ lặp trên mỗi trang: mã bạn đọc rút gọn và thời gian, không có họ tên. */
function watermark(code: string | null): string {
  const text = `${code ?? 'Khách'} · ${time.format(new Date())}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="240"><text x="180" y="120" text-anchor="middle" transform="rotate(-28 180 120)" font-family="sans-serif" font-size="17" fill="#000" fill-opacity=".13">${text}</text></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export function Reader({ id, title, label, back, page: savedPage, find: lookFor = null, notes = false }: Props) {
  const [quote, setQuote] = useQuote();
  const container = useRef<HTMLDivElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const contentsButton = useRef<HTMLButtonElement>(null);
  const open = useRef<Open | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [pages, setPages] = useState(0);
  const [page, setPage] = useState(1);
  const [typed, setTyped] = useState<string | null>(null);
  const [zoom, setZoom] = useState(100);
  const [mark, setMark] = useState<string>();
  const [stop, setStop] = useState<Stop | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [outline, setOutline] = useState<Outline | null>(null);
  const [panel, setPanel] = useState<'contents' | 'find' | 'notes' | null>(null);
  const [query, setQuery] = useState(lookFor ?? '');
  const [found, setFound] = useState<Found | null>(null);
  const [inText, setInText] = useState<{ q: string; result: InText } | null>(null);
  const textTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [night, setNight] = useState(false);

  useEffect(() => {
    const box = container.current as HTMLDivElement;
    let task: PDFDocumentLoadingTask | undefined;
    let viewer: PDFViewer | undefined;
    let shown = 0;
    let saved = savedPage ?? 0;
    let saving: ReturnType<typeof setTimeout> | undefined;
    const over = new AbortController();
    const { signal } = over;

    const savePage = () => {
      clearTimeout(saving);
      if (!shown || shown === saved) return;
      saved = shown;
      beacon('position', { objectId: id, page: shown });
    };
    const finish = () => {
      if (signal.aborted) return;
      over.abort();
      savePage();
      session.close();
      open.current = null;
      // Mất quyền thì nội dung cũng phải biến khỏi màn hình.
      viewer?.setDocument(null as never);
      void task?.destroy();
    };
    const fail = (reason: Stop) => {
      if (signal.aborted) return;
      finish();
      setPanel(null);
      setNotice(null);
      setStop(reason);
    };
    const session = new ReadingSession(id, {
      stop: fail,
      notice: (text) => !signal.aborted && setNotice(text),
      renewed: () => session.reading?.watermark && setMark(watermark(session.watermarkCode)),
    });

    void (async () => {
      await session.open();
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      // Bộ hiển thị đọc globalThis.pdfjsLib do dòng trên đặt, nên phải tải sau.
      const ui = await import('pdfjs-dist/legacy/web/pdf_viewer.mjs');
      if (signal.aborted) return;
      setReading(session.reading);
      if (session.reading?.watermark) setMark(watermark(session.watermarkCode));

      const assets = new URL(`/pdfjs/${pdfjs.version}/`, location.href).href;
      pdfjs.GlobalWorkerOptions.workerSrc = `${assets}pdf.worker.min.mjs`;
      const source = new (class extends pdfjs.PDFDataRangeTransport {
        override requestDataRange(begin: number, end: number) {
          session.range(begin, end).then((bytes) => this.onDataRange(begin, bytes), () => {}); // phiên tự báo lý do dừng
        }
      })(session.size, null);
      task = pdfjs.getDocument({
        range: source, rangeChunkSize: 256 * 1024, disableAutoFetch: true, disableStream: true,
        cMapUrl: `${assets}cmaps/`, standardFontDataUrl: `${assets}standard_fonts/`, wasmUrl: `${assets}wasm/`, iccUrl: `${assets}iccs/`,
      });
      const pdf = await task.promise;
      if (signal.aborted) return;

      const events = new ui.EventBus();
      let arriving: AbortController | undefined;
      const links = new (class extends ui.PDFLinkService {
        // Bản gốc luôn kéo con trỏ về trang vừa vẽ xong, kể cả khi người đọc đã sang gõ ở ô khác.
        // Ở đây chỉ chuyển khi con trỏ còn ở vùng đọc, để trình đọc màn hình đọc tiếp từ trang đó.
        override async goToDestination(dest: string | unknown[]) {
          const to: unknown = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
          if (!Array.isArray(to)) return;
          const index: unknown = typeof to[0] === 'number' ? to[0] : await pdf.getPageIndex(to[0]).catch(() => -1);
          const number = Number(index) + 1;
          if (signal.aborted || !Number.isInteger(number) || number < 1 || number > pdf.numPages) return;
          arriving?.abort();
          const arrival = (arriving = new AbortController());
          events.on('textlayerrendered', (event: { pageNumber: number; source: { textLayer: { div: HTMLElement } } }) => {
            if (event.pageNumber !== number) return;
            arrival.abort();
            if (document.activeElement === box) event.source.textLayer.div.focus({ preventScroll: true });
          }, { signal: arrival.signal });
          view.scrollPageIntoView({ pageNumber: number, destArray: to as never });
          setSaid(`Trang ${number} trên ${pdf.numPages}`);
        }
      })({ eventBus: events, externalLinkTarget: ui.LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer nofollow' });
      const findController = new ui.PDFFindController({ eventBus: events, linkService: links });
      const l10n = {
        getLanguage: () => 'vi', getDirection: () => 'ltr', get: async (_ids: unknown, _args: unknown, fallback = '') => fallback,
        translate: async () => {}, translateOnce: async () => {}, destroy: async () => {}, pause: () => {}, resume: () => {},
      };
      const view = new ui.PDFViewer({
        container: box, eventBus: events, linkService: links, findController, l10n: l10n as never, removePageBorders: true,
        annotationMode: pdfjs.AnnotationMode.ENABLE, annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
        imageResourcesPath: `${assets}images/`,
      });
      viewer = view;
      links.setViewer(view);

      events.on('pagesinit', () => {
        for (const div of box.querySelectorAll<HTMLElement>('.page')) div.setAttribute('aria-label', `Trang ${div.dataset.pageNumber}`);
        view.currentScaleValue = 'auto';
        shown = Math.min(savedPage ?? 1, pdf.numPages);
        view.currentPageNumber = shown;
        setPages(pdf.numPages);
        setPage(shown);
        if (shown > 1) setSaid(`Mở tiếp ở trang ${shown}`);
        if (matchMedia('(hover: hover)').matches) box.focus({ preventScroll: true }); // có bàn phím thì dùng phím được ngay
      });
      events.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => {
        shown = pageNumber;
        setPage(pageNumber);
        clearTimeout(saving);
        saving = setTimeout(savePage, 1_500);
      });
      events.on('scalechanging', ({ scale }: { scale: number }) => setZoom(Math.round(scale * 100)));
      events.on('updatefindmatchescount', ({ matchesCount }: { matchesCount: Omit<Found, 'pending'> }) =>
        setFound((old) => ({ ...matchesCount, pending: old?.pending ?? false })));
      events.on('updatefindcontrolstate', ({ state, matchesCount }: { state: number; matchesCount: Omit<Found, 'pending'> }) =>
        setFound({ ...matchesCount, pending: state === ui.FindState.PENDING }));

      open.current = { viewer: view, links, events, session };
      links.setDocument(pdf);
      view.setDocument(pdf);
      setOutline((await pdf.getOutline()) ?? []);
    })().catch((error: Error) => {
      if (signal.aborted) return;
      console.error('Trình đọc lỗi:', error);
      fail({ kind: 'failed', reason: 'unavailable' });
    });

    const alive = setInterval(() => {
      // Thẻ đang ẩn thì không giữ chỗ của người khác.
      if (document.visibilityState === 'visible') session.keepAlive().catch(() => {});
    }, 20_000);
    const seen = () => {
      if (document.visibilityState === 'visible') session.keepAlive().catch(() => {});
      else savePage();
    };
    document.addEventListener('visibilitychange', seen, { signal });
    window.addEventListener('pagehide', finish, { signal });
    // Quay lại bằng nút Back: trang được khôi phục nguyên trạng nhưng phiên đọc đã đóng.
    const restored = (event: PageTransitionEvent) => event.persisted && location.reload();
    window.addEventListener('pageshow', restored);
    let width = box.clientWidth;
    const resize = new ResizeObserver(() => {
      const view = open.current?.viewer;
      if (!view?.pagesCount || width === box.clientWidth) return;
      width = box.clientWidth;
      if (Number.isNaN(Number(view.currentScaleValue))) view.currentScaleValue = view.currentScaleValue;
      view.update();
    });
    resize.observe(box);
    return () => {
      clearInterval(alive);
      resize.disconnect();
      window.removeEventListener('pageshow', restored);
      finish();
    };
  }, [id, savedPage]);

  useEffect(() => setNight(localStorage.getItem('nen-toi') === '1'), []);
  const searchText = useCallback(async (text: string) => {
    const session = open.current?.session;
    const q = text.trim();
    if (!session || q.length < 2) return setInText(null);
    setInText({ q, result: 'searching' });
    const result = await session.findText(q);
    setInText((now) => (now?.q === q ? { q, result: result ?? 'failed' } : now));
  }, []);
  // Đến từ kết quả tìm trong nội dung: mở sẵn ô tìm với đúng câu đó khi tài liệu đã hiện.
  const ready = pages > 0;
  useEffect(() => {
    if (!ready || !lookFor) return;
    setPanel('find');
    void searchText(lookFor);
    open.current?.events.dispatch('find', {
      type: '', query: lookFor, phraseSearch: true, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: false, matchDiacritics: false,
    });
  }, [ready, lookFor, searchText]);
  useEffect(() => {
    if (panel === 'find') findInput.current?.select();
  }, [panel]);

  const go = useCallback((to: number) => {
    const view = open.current?.viewer;
    if (!view?.pagesCount) return;
    view.currentPageNumber = Math.min(Math.max(1, to), view.pagesCount);
    setSaid(`Trang ${view.currentPageNumber} trên ${view.pagesCount}`);
  }, []);
  const scale = useCallback((direction: 1 | -1 | 0) => {
    const view = open.current?.viewer;
    if (!view?.pagesCount) return;
    if (direction === 0) view.currentScaleValue = 'auto';
    else if (direction === 1) view.increaseScale();
    else view.decreaseScale();
    setSaid(`Cỡ ${Math.round(view.currentScale * 100)} phần trăm`);
  }, []);
  const find = (text: string, type: '' | 'again' = '', previous = false) => {
    clearTimeout(textTimer.current);
    if (!text.trim()) {
      open.current?.events.dispatch('findbarclose', {});
      setInText(null);
      return setFound(null);
    }
    // Tìm trên máy chủ khi ngừng gõ: không cần tải cả tệp, có cả trang chưa mở.
    if (type === '') textTimer.current = setTimeout(() => void searchText(text), 600);
    else if (inText?.q !== text.trim()) void searchText(text);
    open.current?.events.dispatch('find', {
      type, query: text, phraseSearch: true, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: previous, matchDiacritics: false,
    });
  };
  const closePanel = () => {
    if (panel === 'find') {
      open.current?.events.dispatch('findbarclose', {});
      setInText(null);
    }
    if (panel === 'contents') contentsButton.current?.focus();
    else container.current?.focus({ preventScroll: true });
    setPanel(null);
  };
  const toggle = (name: 'contents' | 'find' | 'notes') => {
    if (panel === name) return closePanel();
    if (panel === 'find') open.current?.events.dispatch('findbarclose', {});
    setPanel(name);
  };

  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f' && open.current) {
        event.preventDefault();
        setPanel('find');
        findInput.current?.select();
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);
  /** Phím một ký tự chỉ có tác dụng khi con trỏ đang ở vùng đọc, để không giẫm lên phím của trình đọc màn hình. */
  const pageKeys = (event: KeyboardEvent) => {
    if (event.altKey || event.shiftKey && event.key !== '+') return;
    const view = open.current?.viewer;
    const box = container.current;
    if (!view || !box) return;
    const zoomKey = event.key === '+' || event.key === '=' ? 1 : event.key === '-' ? -1 : event.key === '0' ? 0 : null;
    if (zoomKey !== null) {
      event.preventDefault();
      return scale(zoomKey);
    }
    if (event.ctrlKey || event.metaKey) return;
    const wide = box.scrollWidth > box.clientWidth + 1; // đang phóng to: trái, phải để cuộn ngang
    const to =
      event.key === 'Home' ? 1 : event.key === 'End' ? view.pagesCount
      : !wide && event.key === 'ArrowRight' ? view.currentPageNumber + 1
      : !wide && event.key === 'ArrowLeft' ? view.currentPageNumber - 1 : null;
    if (to === null) return;
    event.preventDefault();
    go(to);
  };

  const download = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const session = open.current?.session;
    if (!session) return;
    const form = event.currentTarget;
    try {
      const ticket = await session.freshTicket();
      form.action = `${session.mediaUrl}/v1/download`;
      (form.elements.namedItem('ticket') as HTMLInputElement).value = ticket;
      form.submit();
      setSaid('Đang tải tệp về máy');
    } catch { /* phiên đã tự báo lý do */ }
  };

  if (stop) {
    if (stop.kind === 'refused') return <Refused reading={stop} title={title} id={id} back={back} announce />;
    const [heading, help] = FAILED[stop.reason];
    return <Message heading={heading} help={help} title={title} back={back} retry announce />;
  }
  const count = !found ? '' : found.pending && !found.total ? 'Đang tìm' : found.total ? `${found.current}/${found.total}` : 'Không thấy';
  return (
    <div className={night ? 'reader night' : 'reader'} style={{ '--watermark': mark } as CSSProperties}>
      <div className="reader-bar" role="banner">
        <a className="tool" href={back} aria-label="Về trang tài liệu" title="Về trang tài liệu"><Icon name="back" /></a>
        <div className="reader-title">
          <h1>{title}</h1>
          <span>{label}{reading?.copies && ` · ${usage(reading.copies)}`}</span>
        </div>
        <button ref={contentsButton} className="tool" type="button" onClick={() => toggle('contents')} aria-expanded={panel === 'contents'} aria-label="Mục lục" title="Mục lục" disabled={!ready}><Icon name="contents" /></button>
        <button className="tool" type="button" onClick={() => toggle('find')} aria-expanded={panel === 'find'} aria-label="Tìm trong tài liệu" title="Tìm trong tài liệu (Ctrl+F)" disabled={!ready}><Icon name="find" /></button>
        {notes && (
          <button className="tool" type="button" onClick={() => toggle('notes')} aria-expanded={panel === 'notes'} aria-label="Ghi chú" title="Ghi chú" disabled={!ready}><Icon name="note" /></button>
        )}
        <button
          className="tool" type="button" aria-pressed={night} aria-label="Nền tối" title="Nền tối"
          onClick={() => {
            localStorage.setItem('nen-toi', night ? '0' : '1');
            setNight(!night);
          }}
        ><Icon name="night" /></button>
        {reading?.download && (
          <form method="post" target="tai-ve" onSubmit={download}>
            <input type="hidden" name="ticket" />
            <button className="tool" type="submit" aria-label="Tải về" title="Tải về" disabled={!ready}><Icon name="download" /></button>
          </form>
        )}
      </div>
      {panel === 'find' && (
        <form
          className="reader-find" role="search"
          onSubmit={(event) => {
            event.preventDefault();
            find(query, 'again');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') closePanel();
            if (event.key === 'Enter' && event.shiftKey) {
              event.preventDefault();
              find(query, 'again', true);
            }
          }}
        >
          <input
            ref={findInput} type="search" value={query} aria-label="Tìm trong tài liệu" placeholder="Tìm trong tài liệu" autoComplete="off" enterKeyHint="search"
            onChange={(event) => {
              setQuery(event.target.value);
              find(event.target.value);
            }}
          />
          <span role="status">{count}</span>
          <button className="tool" type="button" onClick={() => find(query, 'again', true)} aria-label="Kết quả trước"><Icon name="up" /></button>
          <button className="tool" type="submit" aria-label="Kết quả sau"><Icon name="down" /></button>
          <button className="tool" type="button" onClick={closePanel} aria-label="Đóng tìm kiếm"><Icon name="close" /></button>
        </form>
      )}
      <div className="reader-body">
        {panel === 'find' && inText && (
          <nav className="reader-contents reader-hits" aria-label="Kết quả trong toàn văn" onKeyDown={(event) => event.key === 'Escape' && closePanel()}>
            <div>
              <h2>Trong toàn văn</h2>
              <button className="tool" type="button" onClick={() => setInText(null)} aria-label="Đóng kết quả trong toàn văn"><Icon name="close" /></button>
            </div>
            <TextHits
              result={inText.result}
              go={(to) => {
                go(to);
                if (matchMedia('(max-width: 880px)').matches) setInText(null);
                container.current?.focus({ preventScroll: true });
              }}
            />
          </nav>
        )}
        {panel === 'contents' && (
          <nav className="reader-contents" aria-label="Mục lục" onKeyDown={(event) => event.key === 'Escape' && closePanel()}>
            <div>
              <h2>Mục lục</h2>
              <button className="tool" type="button" onClick={closePanel} aria-label="Đóng mục lục"><Icon name="close" /></button>
            </div>
            {outline === null ? <p>Đang tải mục lục.</p> : outline.length === 0 ? <p>Tệp này không có mục lục.</p> : (
              <Entries
                items={outline}
                go={(dest) => {
                  void open.current?.links.goToDestination(dest as never);
                  if (matchMedia('(max-width: 880px)').matches) setPanel(null);
                  container.current?.focus({ preventScroll: true });
                }}
              />
            )}
          </nav>
        )}
        {panel === 'notes' && (
          <nav className="reader-contents" aria-label="Ghi chú" onKeyDown={(event) => event.key === 'Escape' && closePanel()}>
            <div>
              <h2>Ghi chú</h2>
              <button className="tool" type="button" onClick={closePanel} aria-label="Đóng ghi chú"><Icon name="close" /></button>
            </div>
            <ReaderNotes
              objectId={id} page={page} quote={quote} clearQuote={() => setQuote('')}
              go={(to) => {
                go(to);
                if (matchMedia('(max-width: 880px)').matches) setPanel(null);
              }}
            />
          </nav>
        )}
        <main className="reader-view">
          {/* PDF.js cần khung cuộn đặt vị trí tuyệt đối, và tự quản mọi thứ bên trong. */}
          <div ref={container} className="reader-pages" tabIndex={0} role="group" aria-label="Nội dung tài liệu" onKeyDown={pageKeys}>
            <div className="pdfViewer" />
          </div>
          {!ready && <p className="reader-wait">Đang mở tài liệu.</p>}
          {notice && <p className="reader-notice" role="alert">{notice}</p>}
        </main>
      </div>
      <div className="reader-bar" role="toolbar" aria-label="Chuyển trang và cỡ hiển thị">
        <button className="tool" type="button" onClick={() => go(page - 1)} disabled={page <= 1} aria-label="Trang trước"><Icon name="up" /></button>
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
            <span>Trang</span>
            <input
              value={typed ?? String(page)} inputMode="numeric" autoComplete="off" disabled={!ready} aria-label="Số trang"
              onChange={(event) => setTyped(event.target.value)} onFocus={(event) => event.target.select()} onBlur={() => setTyped(null)}
            />
          </label>
          <span>/ {pages || '…'}</span>
        </form>
        <button className="tool" type="button" onClick={() => go(page + 1)} disabled={page >= pages} aria-label="Trang sau"><Icon name="down" /></button>
        <span className="reader-gap" />
        <button className="tool" type="button" onClick={() => scale(-1)} disabled={!ready} aria-label="Thu nhỏ"><Icon name="minus" /></button>
        <button className="tool" type="button" onClick={() => scale(0)} disabled={!ready} aria-label={`Cỡ ${zoom} phần trăm, bấm để vừa khung`} title="Vừa khung">{zoom}%</button>
        <button className="tool" type="button" onClick={() => scale(1)} disabled={!ready} aria-label="Phóng to"><Icon name="plus" /></button>
      </div>
      <p className="visually-hidden" role="status">{said}</p>
      <iframe name="tai-ve" title="Tải tệp về" hidden />
      <p className="reader-print">Trình đọc không hỗ trợ in.</p>
    </div>
  );
}

function TextHits({ result, go }: { result: InText; go(page: number): void }) {
  if (result === 'searching') return <p role="status">Đang tìm.</p>;
  if (result === 'busy') return <p role="status">Bạn tìm hơi nhanh. Chờ một chút rồi bấm tìm lại.</p>;
  if (result === 'failed') return <p role="status">Chưa tìm được trong toàn văn lúc này. Ô tìm phía trên vẫn tìm trong các trang đã mở.</p>;
  if (result.total === 0) return <p role="status">Không thấy trang nào có đủ các từ này.</p>;
  return (
    <>
      <p role="status">{result.total} trang có đủ các từ{result.total > result.pages.length ? `, hiện ${result.pages.length} trang đầu` : ''}.</p>
      <ul>
        {result.pages.map(({ page, excerpt }) => (
          <li key={page}>
            <button type="button" onClick={() => go(page)}>
              <strong>Trang {page}</strong>
              <span><Marked segments={excerpt} /></span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Entries({ items, go }: { items: Outline; go(dest: unknown): void }): ReactNode {
  return (
    <ul>
      {items.map((item, i) => (
        <li key={i}>
          {item.dest ? <button type="button" onClick={() => go(item.dest)}>{item.title}</button> : <span>{item.title}</span>}
          {item.items.length > 0 && <Entries items={item.items} go={go} />}
        </li>
      ))}
    </ul>
  );
}

export function Refused({ reading, title, id, back, announce }: {
  reading: Pick<Reading, 'reason'> & Partial<Reading>; title: string; id: string; back: string; announce?: boolean;
}) {
  const { title: heading, help, login, retry } = refusal(reading);
  return <Message heading={heading} help={help} title={title} back={back} announce={announce} retry={retry} login={login && `/api/auth/login?ve=${encodeURIComponent(`/vi/doc/${id}`)}`} />;
}

function Message({ heading, help, title, back, login, retry, announce }: {
  heading: string; help: string; title: string; back: string; login?: string | false; retry?: boolean; announce?: boolean;
}) {
  return (
    <main className="wide reader-message">
      <p className="muted">{title}</p>
      {/* Đang đọc mà bị dừng: đưa con trỏ tới lý do để trình đọc màn hình đọc lên. */}
      <h1 tabIndex={-1} ref={(node) => { if (announce) node?.focus(); }}>{heading}</h1>
      <p>{help}</p>
      <div className="actions">
        {login && <a className="button primary" href={login}>Đăng nhập để đọc</a>}
        {retry && <button className="button primary" type="button" onClick={() => location.reload()}>Thử lại</button>}
        <a className="button" href={back}>Về trang tài liệu</a>
      </div>
    </main>
  );
}
