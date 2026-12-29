import { createHash } from 'node:crypto';
import { BadRequestException, Controller, Get, Inject, Module, NotFoundException, Param, ParseUUIDPipe, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Access } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { CatalogModule, CatalogReader } from '../catalog/public.js';
import {
  type AuthorAfter, BUCKETS, Browse, type CollectionNode, type DateAfter, type Slice, type SubjectAfter, type TitleAfter,
} from '../catalog/public/browse.js';
import { type Cursor, decode, encode } from './cursor.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const CACHE = 'public, max-age=60';

type Raw = Record<string, string | string[] | undefined>;
const one = (raw: Raw, name: string): string | undefined => {
  const value = raw[name];
  if (Array.isArray(value)) throw new BadRequestException(`Tham số ${name} chỉ được nêu một lần`);
  return value;
};
const badParam = (name: string) => new BadRequestException({ code: 'bad_parameter', message: `Tham số ${name} không đúng` });

function limitOf(raw: Raw): number {
  const text = one(raw, 'limit');
  if (text === undefined || text === '') return DEFAULT_LIMIT;
  if (!/^\d{1,4}$/.test(text) || Number(text) < 1) throw badParam('limit');
  return Math.min(Number(text), MAX_LIMIT);
}
function bucketOf(raw: Raw): string | null {
  const text = one(raw, 'from')?.toLowerCase();
  if (text === undefined || text === '') return null;
  if (!BUCKETS.test(text)) throw badParam('from');
  return text;
}
const next = <C extends Cursor | string>(page: Slice<unknown, C>) => (page.next === null ? null : encode(page.next));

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

/**
 * Duyệt kho cho người đọc ẩn danh (docs/dac-ta/repo-chuan-duyet-kho.md). Chỉ tài liệu công khai và chỉ siêu dữ liệu,
 * giống tìm kiếm; quyền đọc tệp vẫn ở access/decide.ts. Không đi qua OpenSearch: duyệt phải đi hết kho.
 */
@Controller('v1')
@Access('public')
class BrowseController {
  constructor(
    @Inject(Browse) private readonly browse: Browse,
    @Inject(CatalogReader) private readonly catalog: CatalogReader,
  ) {}

  private async items(ids: Slice<string, unknown>) {
    return { items: await this.catalog.cards(ids.rows) };
  }

  @Get('browse/authors')
  async authors(@Query() raw: Raw, @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const after = decode(one(raw, 'cursor'), ['s', 's']) as AuthorAfter | null;
    const page = await this.browse.authors(bucketOf(raw), after, limitOf(raw));
    return cached(request, reply, { items: page.rows, nextCursor: next(page) });
  }

  @Get('browse/authors/:key/items')
  async authorItems(@Param('key') key: string, @Query() raw: Raw, @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    if (!/^(?:a:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|n:.{1,200})$/.test(key)) throw new NotFoundException();
    const after = decode(one(raw, 'cursor'), ['u']);
    const page = await this.browse.authorItems(key, (after?.[0] as string | undefined) ?? null, limitOf(raw));
    // Tác giả không có tài liệu công khai nào (hoặc khoá lạ): 404, không phân biệt hai trường hợp.
    const label = await this.browse.authorLabel(key);
    if (label === null) throw new NotFoundException();
    return cached(request, reply, { label, ...(await this.items(page)), nextCursor: next(page) });
  }

  @Get('browse/subjects')
  async subjects(@Query() raw: Raw, @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const after = decode(one(raw, 'cursor'), ['s', 'u']) as SubjectAfter | null;
    const page = await this.browse.subjects(bucketOf(raw), after, limitOf(raw));
    return cached(request, reply, { items: page.rows, nextCursor: next(page) });
  }

  @Get('browse/subjects/:id/items')
  async subjectItems(@Param('id', ParseUUIDPipe) id: string, @Query() raw: Raw, @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const after = decode(one(raw, 'cursor'), ['u']);
    const page = await this.browse.subjectItems(id, (after?.[0] as string | undefined) ?? null, limitOf(raw));
    const label = await this.browse.subjectLabel(id);
    if (label === null) throw new NotFoundException();
    return cached(request, reply, { label, ...(await this.items(page)), nextCursor: next(page) });
  }

  @Get('browse/titles')
  async titles(@Query() raw: Raw, @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const after = decode(one(raw, 'cursor'), ['s', 'u']) as TitleAfter | null;
    const page = await this.browse.titles(bucketOf(raw), after, limitOf(raw));
    return cached(request, reply, { ...(await this.items(page)), nextCursor: next(page) });
  }

  @Get('browse/years')
  async years(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return cached(request, reply, { items: await this.browse.years() });
  }

  /** year=2024, year=unknown (không rõ năm), bỏ trống = mọi năm. */
  @Get('browse/dates')
  async dates(@Query() raw: Raw, @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const text = one(raw, 'year');
    let year: number | null | undefined;
    if (text === undefined || text === '') year = undefined;
    else if (text === 'unknown') year = null;
    else if (/^\d{4}$/.test(text) && Number(text) >= 1000 && Number(text) <= 2200) year = Number(text);
    else throw badParam('year');
    const after = decode(one(raw, 'cursor'), ['y', 'u']) as DateAfter | null;
    const page = await this.browse.dates(year, after, limitOf(raw));
    return cached(request, reply, { ...(await this.items(page)), nextCursor: next(page) });
  }

  @Get('collections')
  async collections(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return cached(request, reply, { items: await this.browse.collections() });
  }

  /** Tài liệu gồm cả bộ con (khác `scope` của REST DSpace). */
  @Get('collections/:id')
  async collection(@Param('id', ParseUUIDPipe) id: string, @Query() raw: Raw, @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const after = decode(one(raw, 'cursor'), ['u']);
    const all = await this.browse.collections();
    const byId = new Map(all.map((node) => [node.id, node]));
    const self = byId.get(id);
    if (!self) throw new NotFoundException();
    const ancestors: CollectionNode[] = [];
    for (let up = self.parentId && byId.get(self.parentId); up && ancestors.length < 50; up = up.parentId ? byId.get(up.parentId) : undefined) {
      ancestors.unshift(up);
    }
    const subtree = new Set([id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const node of all) if (node.parentId && subtree.has(node.parentId) && !subtree.has(node.id)) grew = subtree.add(node.id) && true;
    }
    const page = await this.browse.collectionItems([...subtree], (after?.[0] as string | undefined) ?? null, limitOf(raw));
    return cached(request, reply, {
      collection: self,
      ancestors,
      children: all.filter((node) => node.parentId === id),
      ...(await this.items(page)),
      nextCursor: next(page),
    });
  }
}

@Module({
  imports: [CatalogModule],
  controllers: [BrowseController],
  providers: [{ provide: Browse, inject: [Database], useFactory: (db: Database) => new Browse(db) }],
})
export class RepoBrowseModule {}
