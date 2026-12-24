import type { Principal } from '../../auth/public.js';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import type { OnlineAccess } from '../access/public.js';
import {
  type InText, type OpenSearch, OpenSearchError, type Segment, snippet, type TextMatcher, type TextMatches, words,
} from '../discovery/public.js';
import { pagesAliasOf } from './page-index.js';

/** Số tài liệu khớp trong nội dung được đưa sang lượt tìm biểu ghi. */
const TOP = 200;
const SEARCH_TIMEOUT_MS = 2_000;
/** Trong trình đọc: số trang trả về mỗi lần tìm. */
const MAX_PAGES = 100;

interface Hit {
  readonly instanceId: string;
  readonly objectId: string;
  readonly fileId: string;
  readonly page: number;
  readonly pages: number;
}

interface Reply {
  hits: {
    hits: {
      fields: { instanceId: [string] };
      inner_hits: {
        best: { hits: { total: { value: number }; hits: { fields: { objectId: [string]; fileId: [string]; page: [number] } }[] } };
      };
    }[];
  };
}

export interface PageMatch {
  readonly page: number;
  readonly excerpt: readonly Segment[];
}

/** Câu truy vấn trên chỉ mục trang: đủ các từ (câu dài được thiếu một ít), cộng điểm khi đúng dấu, đúng cụm. */
export function pageQuery(q: string): object {
  const text = q.normalize('NFC');
  return {
    bool: {
      must: { match: { 'body.folded': { query: text, minimum_should_match: '3<80%' } } },
      should: [
        { match: { body: text } },
        { match: { 'body.pairs': { query: text, boost: 2 } } },
        { match_phrase: { 'body.folded': { query: text, slop: 1, boost: 4 } } },
      ],
    },
  };
}

/**
 * Tìm trong nội dung các tài liệu số. Chỉ mục chỉ cho biết mã và số trang; quyền đọc được kiểm lại
 * bằng access.online_object, chữ đọc lại từ repository.page_text, nên chỉ mục cũ hay trỏ nhầm trường
 * cũng không làm lộ nội dung (docs/16 mục 16.5).
 */
export class TextSearch implements TextMatcher {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly online: OnlineAccess,
    private readonly search: OpenSearch,
  ) {}

  async match(q: string, viewer: Principal | null): Promise<TextMatches | null> {
    const query = words(q);
    if (query.length === 0) return null;
    let reply: Reply;
    try {
      reply = await this.search.call<Reply>('POST', `/${pagesAliasOf(this.tenants.require().slug)}/_search`, {
        size: TOP,
        track_total_hits: false,
        stored_fields: '_none_',
        docvalue_fields: ['instanceId'],
        query: pageQuery(q),
        collapse: {
          field: 'instanceId',
          inner_hits: { name: 'best', size: 1, stored_fields: '_none_', docvalue_fields: ['objectId', 'fileId', 'page'] },
        },
      }, SEARCH_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof OpenSearchError && error.status === 404) return null; // trường chưa có tài liệu nào có chữ
      throw error;
    }
    const hits: Hit[] = reply.hits.hits.flatMap(({ fields, inner_hits }) => {
      const best = inner_hits.best.hits.hits[0]?.fields;
      return best ? [{
        instanceId: fields.instanceId[0], objectId: best.objectId[0], fileId: best.fileId[0], page: best.page[0],
        pages: inner_hits.best.hits.total.value,
      }] : [];
    });
    if (hits.length === 0) return null;

    // Chỉ tài liệu người này đọc được ngay: mở cho mọi người, hoặc chỉ cần là thành viên.
    // Tài liệu có điều kiện khác (theo khoa, học phần, tại chỗ, giới hạn người đọc) không được tìm trong nội dung.
    const member = viewer?.person != null;
    const readable = new Set((await this.online.now(hits.map(({ instanceId }) => instanceId)))
      .filter(({ access }) => access === 'open' || (access === 'signed_in' && member))
      .map(({ id }) => id));
    const allowed = hits.filter(({ objectId }) => readable.has(objectId));
    if (allowed.length === 0) return null;
    return {
      ids: allowed.map(({ instanceId }) => instanceId),
      excerpts: (shown) => this.excerpts(allowed.filter(({ instanceId }) => shown.includes(instanceId)), query),
    };
  }

  /** Chỉ có dòng chữ cho bản đọc mới nhất, nên trang của bản đã thay không có đoạn trích. */
  private async excerpts(hits: readonly Hit[], query: readonly string[]): Promise<ReadonlyMap<string, InText>> {
    if (hits.length === 0) return new Map();
    const rows = await this.db.transaction((tx) =>
      tx.query<{ fileId: string; page: number; body: string }>(sql`
        SELECT t.file_id AS "fileId", t.page, t.body FROM repository.page_text t
          JOIN unnest(${hits.map(({ fileId }) => fileId)}::uuid[], ${hits.map(({ page }) => page)}::int[]) h(file_id, page)
            ON (t.file_id, t.page) = (h.file_id, h.page)`));
    const found = new Map<string, InText>();
    for (const hit of hits) {
      const row = rows.find(({ fileId, page }) => fileId === hit.fileId && page === hit.page);
      if (row) found.set(hit.instanceId, { objectId: hit.objectId, page: hit.page, pages: hit.pages, excerpt: snippet(row.body, query, 240) });
    }
    return found;
  }

  /**
   * Tìm trong một bản đọc, cho trình đọc. Trang khớp khi có đủ mọi từ, không phân biệt dấu.
   * Đọc từ PostgreSQL nên đúng ngay cả khi chỉ mục trang chưa kịp cập nhật.
   */
  async inFile(fileId: string, q: string): Promise<{ total: number; pages: PageMatch[] }> {
    const query = words(q);
    const rows = await this.db.transaction((tx) =>
      tx.query<{ page: number; body: string }>(sql`SELECT page, body FROM repository.page_text WHERE file_id = ${fileId} ORDER BY page`));
    const matched = rows.filter(({ body }) => {
      const own = new Set(words(body));
      return query.every((word) => own.has(word));
    });
    return {
      total: matched.length,
      pages: matched.slice(0, MAX_PAGES).map(({ page, body }) => ({ page, excerpt: snippet(body, query, 200) })),
    };
  }
}
