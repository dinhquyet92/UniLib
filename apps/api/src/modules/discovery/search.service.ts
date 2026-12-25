import { ServiceUnavailableException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { type OnlineAccess, today } from '../access/public.js';
import type { CatalogReader } from '../catalog/public.js';
import type { ItemStates } from '../circulation/public.js';
import type { SearchExtensions, TextMatches } from './extensions.js';
import { aliasOf } from './instance-index.js';
import { type OpenSearch, OpenSearchError } from './opensearch.js';
import { buildQuery, KINDS, PAGE_SIZE, periods, type SearchRequest } from './query.js';
import type { SearchLog } from './search-log.js';
import { buildSuggestQuery, SUGGEST_SIZE, type Suggestion, suggestable } from './suggest.js';
import { accentedForm, highlight, identifierForms, snippet, words } from './text.js';

interface Reply {
  hits: { total: { value: number }; hits: { fields: { id: [string] } }[] };
  aggregations: {
    matched: { doc_count: number };
    kinds: { count: { buckets: Record<string, { doc_count: number }> } };
    periods: { count: { buckets: Record<string, { doc_count: number }> } };
    languages: { count: { buckets: { key: string; doc_count: number }[] } };
    units?: { count: { buckets: { key: string; doc_count: number }[] } };
  };
}

interface Found {
  readonly ids: string[];
  readonly total: number;
  readonly mode: 'full' | 'loose' | 'simple';
  readonly facets: object | null;
  /** Khớp trong nội dung (modules/fulltext); null ở chế độ đơn giản hay khi không có gì khớp. */
  readonly text: TextMatches | null;
}

const SEARCH_TIMEOUT_MS = 2_000;
const SUGGEST_TIMEOUT_MS = 800;
const RETRY_AFTER_MS = 10_000;
const FAILURES_TO_BREAK = 5;
/** Số câu gửi sang OpenSearch cùng lúc. Gửi dồn chỉ làm mọi câu cùng quá giờ. */
const MAX_RUNNING = 16;
const MAX_WAITING = 500;
const MAX_SIMPLE = 4;

export class SearchService {
  private brokenUntil = 0;
  /** Số lần hỏng liên tiếp; một câu thành công đưa về 0. */
  private failures = 0;
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  private simpleRunning = 0;

  constructor(
    private readonly tenants: TenantContext,
    private readonly catalog: CatalogReader,
    private readonly online: OnlineAccess,
    private readonly items: ItemStates,
    private readonly search: OpenSearch | null,
    private readonly extensions: SearchExtensions | null = null,
    private readonly log: SearchLog | null = null,
  ) {}

  /**
   * Gợi ý khi gõ. Không xếp hàng chờ như tìm kiếm: chậm thì bỏ, vì người gõ đã gõ tiếp.
   * Nội dung đọc lại từ PostgreSQL như tìm kiếm thường.
   */
  async suggest(raw: string): Promise<{ suggestions: Suggestion[] }> {
    const q = suggestable(raw);
    if (!q) return { suggestions: [] };
    let ids: string[] | null = null;
    if (this.search && Date.now() >= this.brokenUntil && this.running < MAX_RUNNING) {
      try {
        const reply = await this.search.call<Reply>(
          'POST', `/${aliasOf(this.tenants.require().slug)}/_search`, buildSuggestQuery(q), SUGGEST_TIMEOUT_MS,
        );
        ids = reply.hits.hits.map(({ fields }) => fields.id[0]);
      } catch (error) {
        console.error('Gợi ý: OpenSearch không trả lời, dùng PostgreSQL:', (error as Error).message);
      }
    }
    if (ids === null) {
      if (this.simpleRunning >= MAX_SIMPLE) return { suggestions: [] };
      this.simpleRunning++;
      try {
        ids = await this.catalog.titlePrefix(q, identifierForms(q), SUGGEST_SIZE);
      } catch (error) {
        if ((error as { code?: string }).code === '57014') return { suggestions: [] };
        throw error;
      } finally {
        this.simpleRunning--;
      }
    }
    const cards = await this.catalog.cards(ids);
    return {
      suggestions: cards.map(({ id, title, authors, publishedYear, kind }) => ({
        id, title, authors: authors.slice(0, 2), year: publishedYear, kind,
      })),
    };
  }

  /** Chỉ mã và số đếm. Bên gọi đọc lại nội dung từ PostgreSQL. viewer: để tìm thêm trong nội dung họ được đọc. */
  async find(request: SearchRequest, viewer: Principal | null = null): Promise<Found> {
    return (await this.indexed(request, viewer)) ?? (await this.simple(request));
  }

  /** viewer: người đang tìm, để chỉ tìm trong nội dung những tài liệu họ được đọc. */
  async run(request: SearchRequest, viewer: Principal | null = null) {
    const query = words(request.q);
    const found = await this.find(request, viewer);
    await this.log?.record(request, found.mode === 'loose' ? 0 : found.total, viewer);

    // Chỉ mục chỉ cho biết mã. Mọi thứ hiển thị đọc lại từ PostgreSQL qua RLS, nên tài liệu
    // vừa gỡ, hay một chỉ mục sai, không làm lộ được nội dung.
    const cards = await this.catalog.cards(found.ids);
    const ids = cards.map(({ id }) => id);
    const [online, copies] = [await this.online.now(ids), await this.catalog.copies(ids)];
    const away = new Set((await this.items.away(copies.map(({ id }) => id))).map(({ itemId }) => itemId));
    const inText = found.text ? await found.text.excerpts(ids) : new Map();

    return {
      total: found.total,
      page: request.page,
      pageSize: PAGE_SIZE,
      mode: found.mode,
      accented: accentedForm(request.q, cards.map(({ title }) => title)),
      facets: found.facets,
      results: cards.map(({ title, abstract, ...card }) => {
        const own = copies.filter(({ instanceId }) => instanceId === card.id);
        const onShelf = own.filter(({ id }) => !away.has(id));
        const summary = abstract?.vi ?? Object.values(abstract ?? {})[0];
        return {
          ...card,
          title: highlight(title, query),
          summary: summary ? snippet(summary, query) : null,
          online: online.find(({ instanceId }) => instanceId === card.id)?.access ?? null,
          copies: { total: own.length, onShelf: onShelf.length, shelf: onShelf.find(({ shelf }) => shelf)?.shelf ?? null },
          inText: inText.get(card.id) ?? null,
        };
      }),
    };
  }

  /**
   * Tên khoa đọc lại từ PostgreSQL. Khoa đang chọn mà không còn tài liệu nào vẫn hiện, với số 0, để bỏ chọn được.
   * Mã có trong chỉ mục mà không có trong danh mục (chỉ mục cũ) thì bỏ.
   */
  private async unitLabels(counted: { key: string; count: number }[], chosen: readonly string[]) {
    const keys = [...new Set([...counted.map(({ key }) => key), ...chosen])];
    if (keys.length === 0) return [];
    const names = new Map(
      (await this.catalog.orgUnits(keys)).map(({ code, name, position }) => [code, { name, position }]),
    );
    return keys
      .flatMap((key) => {
        const unit = names.get(key);
        return unit ? [{ key, label: unit.name.vi, count: counted.find((c) => c.key === key)?.count ?? 0, position: unit.position }] : [];
      })
      .sort((x, y) => x.position - y.position || x.label.localeCompare(y.label, 'vi'))
      .map(({ position: _, ...unit }) => unit);
  }

  /** null: OpenSearch không dùng được lúc này. */
  private async indexed(request: SearchRequest, viewer: Principal | null): Promise<Found | null> {
    if (!this.search || Date.now() < this.brokenUntil) return null;
    if (this.running < MAX_RUNNING) this.running++;
    else {
      if (this.waiting.length >= MAX_WAITING) throw new ServiceUnavailableException('Tìm kiếm đang quá tải');
      await new Promise<void>((resolve) => this.waiting.push(resolve)); // nhận lại chỗ của câu vừa xong
    }
    try {
      // Trong lúc chờ có thể OpenSearch đã hỏng.
      return Date.now() < this.brokenUntil ? null : await this.ask(request, viewer);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  private async ask(request: SearchRequest, viewer: Principal | null): Promise<Found | null> {
    const path = `/${aliasOf(this.tenants.require().slug)}/_search`;
    let text: TextMatches | null = null;
    const send = (loose: boolean) =>
      (this.search as OpenSearch).call<Reply>('POST', path, buildQuery(request, today(), loose, text?.ids ?? []), SEARCH_TIMEOUT_MS);
    try {
      // Tìm trong nội dung trước, cùng chỗ chạy và cùng bộ ngắt với câu chính: chung một cụm OpenSearch.
      if (words(request.q).length && this.extensions) text = await this.extensions.match(request.q, viewer);
      let reply = await send(false);
      const loose = reply.aggregations.matched.doc_count === 0 && words(request.q).length > 0;
      if (loose) reply = await send(true); // không có gì khớp: thử gần giống, phòng khi gõ sai
      this.failures = 0;
      const { kinds, languages, periods: years, units } = reply.aggregations;
      const ranges = periods();
      return {
        ids: reply.hits.hits.map(({ fields }) => fields.id[0]),
        total: reply.hits.total.value,
        mode: loose ? 'loose' : 'full',
        text,
        facets: {
          // OpenSearch trả theo bảng chữ cái; giữ thứ tự khai báo của mình.
          kinds: Object.keys(KINDS).map((key) => ({ key, count: kinds.count.buckets[key]?.doc_count ?? 0 })),
          periods: Object.entries(ranges).map(([key, range]) => ({
            key, count: years.count.buckets[key]?.doc_count ?? 0, ...range,
          })),
          languages: languages.count.buckets.map((b) => ({ key: b.key, count: b.doc_count })),
          units: await this.unitLabels((units?.count.buckets ?? []).map((b) => ({ key: b.key, count: b.doc_count })), request.units ?? []),
        },
      };
    } catch (error) {
      console.error('OpenSearch không dùng được, chuyển sang tìm trên PostgreSQL:', (error as Error).message);
      // Chỉ ngắt khi cả máy chủ hỏng. Lỗi 4xx là của riêng trường này (ví dụ trường mới chưa
      // có chỉ mục), không được kéo mọi trường khác sang chế độ đơn giản.
      const ownProblem = error instanceof OpenSearchError && error.status < 500 && error.status !== 429;
      // Một câu chậm lẻ loi cũng không đủ để ngắt.
      if (!ownProblem && ++this.failures >= FAILURES_TO_BREAK) this.brokenUntil = Date.now() + RETRY_AFTER_MS;
      return null;
    }
  }

  private async simple({ q, page, pageSize = PAGE_SIZE, scope = { collection: null, digital: false } }: SearchRequest): Promise<Found> {
    // Câu truy vấn dự phòng phải quét danh mục. Chặn số chạy cùng lúc để không kéo sập
    // luôn quầy mượn trả, vốn dùng chung CSDL.
    if (this.simpleRunning >= MAX_SIMPLE) throw new ServiceUnavailableException('Tìm kiếm đang quá tải');
    this.simpleRunning++;
    try {
      const { ids, total } = await this.catalog.simpleSearch(
        words(q), identifierForms(q), scope, pageSize, (page - 1) * pageSize,
      );
      return { ids, total, mode: 'simple', facets: null, text: null };
    } catch (error) {
      if ((error as { code?: string }).code === '57014') throw new ServiceUnavailableException('Tìm kiếm đang quá tải');
      throw error;
    } finally {
      this.simpleRunning--;
    }
  }
}
