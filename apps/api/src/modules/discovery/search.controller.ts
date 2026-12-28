import { BadRequestException, Controller, Get, Inject, Query } from '@nestjs/common';
import { Access, MaybeUser, type Principal } from '../../auth/public.js';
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
  suggest(@Query('q') q: unknown) {
    return this.search.suggest(typeof q === 'string' ? q : '');
  }

  /** ?q=&kind=thesis&period=recent&lang=vi&unit=CNTT&ready=1&sort=newest&page=2; kind, period, lang, unit, author, subject, collection lặp lại được (tối đa 10). */
  @Get()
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
