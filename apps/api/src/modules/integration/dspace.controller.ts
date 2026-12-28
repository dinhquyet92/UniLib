import { createHash } from 'node:crypto';
import { BadRequestException, Controller, Get, Header, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import { Access } from '../../auth/public.js';
import { type PublicFile, PublicFiles } from '../access/public.js';
import { AccessStatus, type InstanceRights } from '../access/public/rights.js';
import { type PublicRecord, PublicRecords, type Scope } from '../catalog/public.js';
import { SearchService, words } from '../discovery/public.js';
import { dublinCore, fullTitle } from './dublin-core.js';
import { type Site, SiteReader } from './site.js';

type Raw = Record<string, string | string[] | undefined>;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_SIZE = 100;
/** OpenSearch không trả kết quả xa hơn mức này; tổng số vẫn báo đúng. */
const MAX_RESULTS = 10_000;
const MAX_QUERY = 200;
const ONE_MINUTE = 'public, max-age=60';

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? '';

function number(raw: string | string[] | undefined, fallback: number): number {
  const text = first(raw);
  if (text === '') return fallback;
  if (!/^\d{1,6}$/.test(text)) throw new BadRequestException();
  return Number(text);
}

/** LMS thoát các ký tự đặc biệt của Solr. Bỏ dấu \ rồi coi tất cả là chữ thường, không có cú pháp nào. */
export function plainQuery(raw: string): string {
  const text = raw.replace(/\\(.)/gsu, '$1').trim();
  return text === '*' || text === '*:*' ? '' : [...text].slice(0, MAX_QUERY).join('');
}

/** Tách mã tệp khỏi địa chỉ mà bên ngoài gửi. Chỉ nhận đúng địa chỉ mình đã phát ra, không bao giờ gọi tới nó. */
export function bitstreamIn(uri: string, server: string): string | null {
  const start = `${server}/api/core/bitstreams/`;
  if (!uri.toLowerCase().startsWith(start.toLowerCase())) return null;
  const id = uri.slice(start.length);
  return UUID.test(id) ? id.toLowerCase() : null;
}

/** DSpace có mã riêng cho bundle, UniLib không có khái niệm này: suy ra từ mã tài liệu nên luôn như nhau. */
function bundleId(instanceId: string): string {
  const hex = createHash('sha256').update(`ORIGINAL:${instanceId}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const pageInfo = (number: number, size: number, totalElements: number, reachable = totalElements) => ({
  number, size, totalPages: Math.ceil(reachable / size), totalElements,
});
const allOf = (count: number) => pageInfo(0, Math.max(count, 20), count);

/**
 * Phần REST của DSpace 7+ mà LMS dùng (docs/08-tuong-thich-dspace.md). Chỉ đọc, ẩn danh, chỉ tài liệu đang
 * công khai. Nội dung tệp ở /core/bitstreams/{uuid}/content do media-gateway phát, không qua đây.
 */
@Controller('server/api')
@Access('public')
export class DspaceController {
  constructor(
    @Inject(SiteReader) private readonly sites: SiteReader,
    @Inject(PublicRecords) private readonly records: PublicRecords,
    @Inject(PublicFiles) private readonly files: PublicFiles,
    @Inject(SearchService) private readonly search: SearchService,
    @Inject(AccessStatus) private readonly status: AccessStatus,
  ) {}

  @Get()
  @Header('cache-control', ONE_MINUTE)
  async root() {
    const { server, web, name } = await this.sites.require();
    return {
      dspaceUI: web, dspaceName: name, dspaceServer: server, dspaceVersion: 'UniLib 1.0', type: 'root',
      _links: { self: { href: `${server}/api` }, discover: { href: `${server}/api/discover` } },
    };
  }

  @Get('discover/search/objects')
  @Header('cache-control', ONE_MINUTE)
  async find(@Query() raw: Raw) {
    const site = await this.sites.require();
    const page = number(raw.page, 0);
    const size = Math.min(Math.max(number(raw.size, 10), 1), MAX_SIZE);
    const scope = first(raw.scope);
    if (scope && !UUID.test(scope)) throw new BadRequestException();
    const type = first(raw.dsoType);
    const { ids, total } = type === '' || type.toLowerCase() === 'item'
      ? await this.ids(plainQuery(first(raw.query)), page, size, {
          collection: scope || null,
          digital: first(raw['f.has_content_in_original_bundle']).split(',')[0] === 'true',
        })
      : { ids: [], total: 0 }; // UniLib không đưa ra Community hay Collection
    const found = await this.records.of(ids);
    const rights = await this.status.of(found.map(({ id }) => id));
    const self = `${site.server}/api/discover/search/objects`;
    return {
      type: 'discover', query: first(raw.query) || null, scope: scope || null,
      _links: { self: { href: self } },
      _embedded: {
        searchResult: {
          page: pageInfo(page, size, total, Math.min(total, Math.floor(MAX_RESULTS / size) * size)),
          _links: { self: { href: self } },
          _embedded: {
            objects: found.map((record) => {
              const item = itemOf(record, site, rights.get(record.id));
              return { type: 'discover', hitHighlights: {}, _links: { indexableObject: item._links.self }, _embedded: { indexableObject: item } };
            }),
          },
        },
      },
    };
  }

  /** Ô trống: mới công bố trước, đọc thẳng CSDL nên có ngay cả khi máy tìm kiếm hỏng. */
  private async ids(q: string, page: number, size: number, scope: Scope): Promise<{ readonly ids: readonly string[]; readonly total: number }> {
    if (words(q).length === 0) return this.records.newest(scope, size, page * size);
    if ((page + 1) * size > MAX_RESULTS) return { ids: [], total: (await this.ids(q, 0, 1, scope)).total };
    return this.search.find({ q, kinds: [], periods: [], languages: [], ready: false, sort: 'relevance', page: page + 1, pageSize: size, scope });
  }

  @Get('core/items/:id')
  @Header('cache-control', ONE_MINUTE)
  async item(@Param('id') id: string, @Query() raw: Raw) {
    const site = await this.sites.require();
    const [record] = UUID.test(id) ? await this.records.of([id]) : [];
    if (!record) throw new NotFoundException();
    const item = itemOf(record, site, (await this.status.of([record.id])).get(record.id));
    if (![raw.embed ?? []].flat().some((name) => name.split('/')[0] === 'bundles')) return item;

    const files = await this.files.of(record.id);
    const bundles = files.length === 0 ? [] : [{
      uuid: bundleId(record.id), name: 'ORIGINAL', type: 'bundle',
      _embedded: { bitstreams: { _embedded: { bitstreams: files.map((file, i) => bitstreamOf(file, site, i + 1)) }, page: allOf(files.length) } },
    }];
    return { ...item, _embedded: { bundles: { _embedded: { bundles }, page: allOf(bundles.length) } } };
  }

  @Get('core/bitstreams/:id')
  @Header('cache-control', ONE_MINUTE)
  async bitstream(@Param('id') id: string) {
    const site = await this.sites.require();
    const file = UUID.test(id) ? await this.files.find(id) : null;
    if (!file) throw new NotFoundException();
    return bitstreamOf(file, site, 1);
  }

  /** totalElements 1: ai cũng tải được tệp này. Không cho biết tệp hạn chế khác tệp không tồn tại ở chỗ nào. */
  @Get('authz/authorizations/search/object')
  @Header('cache-control', 'no-store')
  async authorizations(@Query() raw: Raw) {
    const { server } = await this.sites.require();
    const id = first(raw.feature) === 'canDownload' ? bitstreamIn(first(raw.uri), server) : null;
    const allowed = id !== null && ((await this.files.find(id))?.downloadable ?? false);
    const authorizations = allowed
      ? [{ id: `canDownload_core.bitstream_${id}`, type: 'authorization', _embedded: { feature: { id: 'canDownload', type: 'feature' } } }]
      : [];
    return {
      _links: { self: { href: `${server}/api/authz/authorizations/search/object` } },
      _embedded: { authorizations },
      page: allOf(authorizations.length),
    };
  }
}

function itemOf(record: PublicRecord, { server, web }: Site, rights?: InstanceRights) {
  const metadata: Record<string, { value: string; language: string | null; authority: null; confidence: -1; place: number }[]> = {};
  for (const { field, value, language } of dublinCore(record, web, rights)) {
    const values = (metadata[field] ??= []);
    values.push({ value, language, authority: null, confidence: -1, place: values.length });
  }
  const href = `${server}/api/core/items/${record.id}`;
  return {
    id: record.id, uuid: record.id, name: fullTitle(record), handle: record.handle, metadata,
    inArchive: true, discoverable: true, withdrawn: false, lastModified: record.updatedAt.toISOString(), entityType: null, type: 'item',
    _links: { self: { href }, bundles: { href: `${href}?embed=bundles/bitstreams` } },
  };
}

function bitstreamOf(file: PublicFile, { server }: Site, sequenceId: number) {
  const href = `${server}/api/core/bitstreams/${file.id}`;
  return {
    id: file.id, uuid: file.id, name: file.name, handle: null,
    metadata: { 'dc.title': [{ value: file.name, language: null, authority: null, confidence: -1, place: 0 }] },
    bundleName: 'ORIGINAL', sizeBytes: file.size, sequenceId, type: 'bitstream',
    _links: { self: { href }, content: { href: `${href}/content` } },
  };
}
