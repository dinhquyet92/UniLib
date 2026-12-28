import { BadRequestException, Controller, Get, Inject, Query } from '@nestjs/common';
import { Access, MaybeUser, type Principal } from '../../auth/public.js';
import { PublicApi } from '../openapi/public.js';
import { KINDS, type KindGroup, MAX_PAGE, type Period, periods } from './query.js';
import { SearchService } from './search.service.js';

const UUID = (v: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
type Raw = Record<string, string | string[] | undefined>;

@Controller('v1/search')
export class SearchController {
  constructor(@Inject(SearchService) private readonly search: SearchService) {}

  /** ?q=giao+tr. Câu ngắn quá, dài quá: danh sách rỗng, không báo lỗi. */
  @Get('suggest')
  @Access('public')
  @PublicApi({
    summary: 'Gợi ý từ khoá khi gõ', tag: 'Tìm kiếm',
    query: { q: { description: 'Phần đầu của câu tìm; ngắn quá hoặc dài quá thì trả danh sách rỗng', required: true } },
    response: { description: 'Danh sách gợi ý', schema: { type: 'object', required: ['suggestions'], properties: { suggestions: { type: 'array' } } } },
  })
  suggest(@Query('q') q: unknown) {
    return this.search.suggest(typeof q === 'string' ? q : '');
  }

  /** ?q=&kind=thesis&period=recent&lang=vi&unit=CNTT&ready=1&sort=newest&page=2; kind, period, lang, unit, author, subject, collection lặp lại được (tối đa 10). */
  @Get()
  @PublicApi({
    summary: 'Tìm tài liệu', tag: 'Tìm kiếm', auth: 'optional',
    description: 'Có token thì tìm thêm trong nội dung các tài liệu mà người đó được đọc. Kết quả chỉ là tài liệu đã công bố.',
    query: {
      q: { description: 'Từ khoá, tối đa 200 ký tự' },
      kind: { description: 'Loại: thesis, book, article, media, learning, other; lặp lại được tối đa 10 lần', schema: { type: 'array', items: { type: 'string' } } },
      period: { description: 'recent, middle, older', schema: { type: 'array', items: { type: 'string' } } },
      lang: { description: 'Mã ngôn ngữ 2 đến 3 chữ cái', schema: { type: 'array', items: { type: 'string' } } },
      unit: { description: 'Mã khoa', schema: { type: 'array', items: { type: 'string' } } },
      ready: { description: '1: chỉ tài liệu đọc được ngay', schema: { enum: ['1'] } },
      sort: { description: 'relevance (mặc định) hoặc newest', schema: { enum: ['relevance', 'newest'] } },
      page: { schema: { type: 'integer', minimum: 1, maximum: 50, default: 1 } },
    },
    response: { description: 'Một trang kết quả', schema: { type: 'object', required: ['total', 'page', 'pageSize', 'results'], properties: { total: { type: 'integer' }, page: { type: 'integer' }, pageSize: { type: 'integer' }, mode: { enum: ['full', 'loose', 'simple'] }, facets: { type: ['object', 'null'] }, results: { type: 'array', items: { type: 'object', additionalProperties: true } } } } },
    errors: [400],
  })
  @Access('anyone') // có token thì tìm thêm trong nội dung các tài liệu chỉ thành viên được đọc
  run(@Query() raw: Raw, @MaybeUser() viewer: Principal | null) {
    const one = (name: string) => {
      const value = raw[name];
      if (Array.isArray(value)) throw new BadRequestException(`"${name}" chỉ dùng một lần`);
      return value ?? '';
    };
    const many = <T extends string>(name: string, valid: (value: string) => boolean): T[] => {
      const values = [raw[name] ?? []].flat();
      if (values.length > 10 || !values.every(valid)) throw new BadRequestException(`"${name}" không hợp lệ`);
      return values as T[];
    };
    const q = one('q').trim();
    if (q.length > 200) throw new BadRequestException('Câu tìm dài quá 200 ký tự');
    const page = Number(one('page') || 1);
    if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) throw new BadRequestException('"page" không hợp lệ');
    const sort = one('sort') || 'relevance';
    if (sort !== 'relevance' && sort !== 'newest') throw new BadRequestException('"sort" không hợp lệ');
    return this.search.run({
      q,
      kinds: many<KindGroup>('kind', (v) => Object.hasOwn(KINDS, v)),
      periods: many<Period>('period', (v) => Object.hasOwn(periods(), v)),
      languages: many('lang', (v) => /^[a-z]{2,3}$/.test(v)),
      units: many('unit', (v) => /^[A-Za-z0-9._-]{1,30}$/.test(v)),
      authors: many('author', (v) => /^(?:a:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|n:.{1,200})$/.test(v)),
      subjects: many('subject', UUID),
      collections: many('collection', UUID),
      ready: one('ready') === '1',
      sort,
      page,
    }, viewer);
  }
}
