import { BadRequestException, Controller, Get, Header, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { Browse, type CollectionNode } from '../catalog/public/browse.js';
import { type Site, SiteReader } from './site.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_SIZE = 100;
const DEFAULT_SIZE = 20;

type Raw = Record<string, string | string[] | undefined>;
function number(raw: string | string[] | undefined, fallback: number): number {
  const text = (Array.isArray(raw) ? raw[0] : raw) ?? '';
  if (text === '') return fallback;
  if (!/^\d{1,6}$/.test(text)) throw new BadRequestException();
  return Number(text);
}

/**
 * Collection DSpace tối thiểu, phẳng (docs/dac-ta/repo-chuan.md, mục 3.8): mỗi bộ sưu tập của UniLib là một Collection, mã dùng
 * làm `scope` của tìm kiếm. KHÔNG có Community: DSpace có hai cấp, UniLib một cây, nên không ánh xạ được rõ ràng. Tệp riêng,
 * không đụng bốn địa chỉ LMS dùng. `archivedItemsCount` đếm tài liệu nằm thẳng trong bộ sưu tập, giống `scope` của REST DSpace.
 */
@Controller('server/api/core/collections')
@Access('public')
export class DspaceCollectionsController {
  constructor(
    @Inject(SiteReader) private readonly sites: SiteReader,
    @Inject(Browse) private readonly browse: Browse,
  ) {}

  @Get()
  @Header('cache-control', 'public, max-age=60')
  async list(@Query() raw: Raw) {
    const site = await this.sites.require();
    const page = number(raw.page, 0);
    const size = Math.min(Math.max(number(raw.size, DEFAULT_SIZE), 1), MAX_SIZE);
    const all = [...(await this.browse.collections())].sort((a, b) => label(a).localeCompare(label(b), 'vi') || a.id.localeCompare(b.id));
    const self = `${site.server}/api/core/collections`;
    return {
      _embedded: { collections: all.slice(page * size, (page + 1) * size).map((node) => collectionOf(node, site)) },
      _links: { self: { href: self } },
      page: { number: page, size, totalPages: Math.ceil(all.length / size), totalElements: all.length },
    };
  }

  @Get(':id')
  @Header('cache-control', 'public, max-age=60')
  async one(@Param('id') id: string) {
    const site = await this.sites.require();
    const found = UUID.test(id) ? (await this.browse.collections()).find((node) => node.id === id.toLowerCase()) : undefined;
    if (!found) throw new NotFoundException();
    return collectionOf(found, site);
  }
}

const label = (node: CollectionNode) => node.name.vi ?? node.name.en ?? node.code;

function collectionOf(node: CollectionNode, { server }: Site) {
  return {
    id: node.id, uuid: node.id, name: label(node), handle: null, archivedItemsCount: node.count, type: 'collection',
    metadata: { 'dc.title': [{ value: label(node), language: null, authority: null, confidence: -1, place: 0 }] },
    _links: { self: { href: `${server}/api/core/collections/${node.id}` } },
  };
}
