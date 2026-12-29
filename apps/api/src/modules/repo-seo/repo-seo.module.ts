import { createHash } from 'node:crypto';
import { Controller, Get, Header, Inject, Module, NotFoundException, Param, ParseIntPipe, ParseUUIDPipe, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Access } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { Addresses } from '../../tenancy/addresses.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { AccessModule } from '../access/public.js';
import { AccessStatus } from '../access/public/rights.js';
import { CatalogModule, CatalogReader } from '../catalog/public.js';
import { FEED_SIZE, Seo, SITEMAP_SIZE } from '../catalog/public/seo.js';
import { EmbargoRelease } from './embargo-release.js';

const CACHE = 'public, max-age=60';
const TTL_MS = 60_000;
const MAX_ENTRIES = 500;
const SUMMARY = 500;

/**
 * Bộ nhớ đệm trong tiến trình, 60 giây, theo trường: một bot cào sitemap hay feed không sinh truy vấn mới mỗi lần
 * (docs/dac-ta/repo-chuan.md, mục 7). Chưa có bộ giới hạn tần suất chung (Đợt D), nên đây là lớp chắn duy nhất.
 */
class Memo {
  private readonly entries = new Map<string, { at: number; value: Promise<unknown> }>();

  get<T>(key: string, make: () => Promise<T>): Promise<T> {
    const found = this.entries.get(key);
    if (found && Date.now() - found.at < TTL_MS) return found.value as Promise<T>;
    const value = make();
    // Lỗi không được nhớ: lần sau thử lại.
    value.catch(() => this.entries.delete(key));
    this.entries.delete(key);
    this.entries.set(key, { at: Date.now(), value });
    while (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value as string);
    return value;
  }
}

/** Trả JSON kèm ETag và Cache-Control; If-None-Match khớp thì 304 không kèm thân. */
function cached<T extends object>(request: FastifyRequest, reply: FastifyReply, body: T): T | undefined {
  const etag = `"${createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 27)}"`;
  void reply.header('cache-control', CACHE).header('etag', etag);
  const sent = request.headers['if-none-match'];
  if (sent && sent.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)) {
    void reply.status(304);
    return undefined;
  }
  return body;
}

const summaryOf = (abstract: Record<string, string> | null): string => {
  const text = (abstract?.vi ?? abstract?.en ?? '').replace(/\s+/g, ' ').trim();
  const chars = [...text];
  return chars.length > SUMMARY ? `${chars.slice(0, SUMMARY - 1).join('').trimEnd()}…` : text;
};

/**
 * Dữ liệu cho sitemap, feed và thẻ Highwire. Web dựng XML (sitemaps.org bắt buộc cùng host với cổng bạn đọc) và đặt URL chính tắc
 * có slug. Chỉ siêu dữ liệu của tài liệu công khai; không bao giờ có địa chỉ hay khoá SeaweedFS.
 */
@Controller('v1/seo')
@Access('public')
class SeoController {
  private readonly memo = new Memo();

  constructor(
    @Inject(Seo) private readonly seo: Seo,
    @Inject(CatalogReader) private readonly catalog: CatalogReader,
    @Inject(AccessStatus) private readonly status: AccessStatus,
    @Inject(Addresses) private readonly addresses: Addresses,
    @Inject(TenantContext) private readonly tenants: TenantContext,
  ) {}

  private key = (...parts: string[]) => [this.tenants.require().id, ...parts].join('|');

  /** Bộ nhớ tạm có thể cũ vài phút; tài liệu vừa gỡ hay vừa bị hạn chế công bố thì không được nằm lại trong đó. */
  private async live<T extends { readonly id: string }>(items: readonly T[]): Promise<T[]> {
    const live = await this.seo.stillPublic(items.map(({ id }) => id));
    return items.filter(({ id }) => live.has(id));
  }

  /** Số tệp sitemap. Luôn có ít nhất một tệp, cả khi kho chưa có tài liệu (tệp 0 còn các trang tĩnh). */
  @Get('sitemap')
  async index(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const body = await this.memo.get(this.key('index'), async () => {
      const { total, updatedAt } = await this.seo.summary();
      return { size: SITEMAP_SIZE, files: Math.max(1, Math.ceil(total / SITEMAP_SIZE)), updatedAt };
    });
    return cached(request, reply, body);
  }

  @Get('sitemap/:n')
  async file(@Param('n', ParseIntPipe) n: number, @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    if (n < 0 || n > 100_000) throw new NotFoundException();
    const items = await this.memo.get(this.key('file', String(n)), () => this.seo.sitemap(n));
    // Tệp 0 luôn có (có thể rỗng); các tệp sau không có thì 404.
    if (items.length === 0 && n > 0) throw new NotFoundException();
    return cached(request, reply, { items: await this.live(items) });
  }

  /** 50 tài liệu mới công bố nhất; `collection` gồm cả bộ sưu tập con. */
  @Get('feed')
  async feed(@Query('collection', new ParseUUIDPipe({ optional: true })) collection: string | undefined, @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const body = await this.memo.get(this.key('feed', collection ?? ''), async () => {
      const scope = collection ? await this.seo.collection(collection) : null;
      if (collection && !scope) return null;
      const entries = await this.seo.newest(collection ?? null);
      const cards = new Map((await this.catalog.cards(entries.map(({ id }) => id))).map((card) => [card.id, card]));
      return {
        size: FEED_SIZE,
        collection: scope && { id: scope.id, name: scope.name.vi ?? '' },
        items: entries.flatMap(({ id, publishedAt, updatedAt }) => {
          const card = cards.get(id);
          return card ? [{ id, title: card.title, authors: card.authors, summary: summaryOf(card.abstract), publishedAt, updatedAt }] : [];
        }),
      };
    });
    if (!body) throw new NotFoundException();
    return cached(request, reply, { ...body, items: await this.live(body.items) });
  }

  /**
   * Thẻ citation_pdf_url của trang tài liệu: địa chỉ bitstream mở, chỉ khi trạng thái là "open" (decide cho khách tải được).
   * 404 giống hệt "không tồn tại" cho tài liệu không công khai. Không cache chung: quyền có thể đổi (embargo hết hạn).
   */
  @Get('instances/:id')
  @Header('cache-control', 'no-store')
  async instance(@Param('id', ParseUUIDPipe) id: string) {
    const found = (await this.status.of([id])).get(id);
    if (!found) throw new NotFoundException();
    const repo = await this.addresses.of('repo');
    const open = found.status === 'open' && repo ? found.files.find((file) => file.status === 'open' && file.mediaType === 'application/pdf') : undefined;
    return { pdfUrl: open ? `${repo}/server/api/core/bitstreams/${open.objectId}/content` : null };
  }
}

@Module({
  imports: [AccessModule, CatalogModule],
  controllers: [SeoController],
  providers: [{ provide: Seo, inject: [Database], useFactory: (db: Database) => new Seo(db) }, EmbargoRelease],
})
export class RepoSeoModule {}
