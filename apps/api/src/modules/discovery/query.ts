import type { InstanceKind, Scope } from '../catalog/public.js';
import { identifierForms, words } from './text.js';

export const KINDS = {
  thesis: ['thesis'],
  book: ['book', 'textbook'],
  article: ['article', 'journal'],
  media: ['audio', 'video'],
  learning: ['learning_object', 'learning_resource'],
  other: ['dataset', 'map', 'other'],
} as const satisfies Record<string, readonly InstanceKind[]>;
export type KindGroup = keyof typeof KINDS;

export type Period = 'recent' | 'middle' | 'older';
/** Ba năm gần nhất, bốn năm trước đó, và cũ hơn. */
export function periods(year = new Date().getFullYear()): Record<Period, { from?: number; to?: number }> {
  return { recent: { from: year - 2 }, middle: { from: year - 6, to: year - 3 }, older: { to: year - 7 } };
}

export interface SearchRequest {
  readonly q: string;
  readonly kinds: readonly KindGroup[];
  readonly periods: readonly Period[];
  readonly languages: readonly string[];
  /** Mã khoa. Không gửi thì không lọc. */
  readonly units?: readonly string[];
  /** Khoá tác giả ("a:…" hoặc "n:…"), mã chủ đề, mã bộ sưu tập (gồm bộ con). */
  readonly authors?: readonly string[];
  readonly subjects?: readonly string[];
  readonly collections?: readonly string[];
  readonly ready: boolean;
  readonly sort: 'relevance' | 'newest';
  readonly page: number;
  /** Mặc định PAGE_SIZE. */
  readonly pageSize?: number;
  readonly scope?: Scope;
}
export const PAGE_SIZE = 20;
export const MAX_PAGE = 50;
/** Số mục mỗi nhóm lọc tác giả, chủ đề, bộ sưu tập. */
export const FACET_SIZE = 20;

const FIELDS = ['title', 'subtitle', 'authors', 'subjects', 'abstract'] as const;
const WEIGHT: Record<(typeof FIELDS)[number], number> = { title: 4, subtitle: 2, authors: 3, subjects: 2, abstract: 1 };
const fields = (suffix: string) => FIELDS.map((name) => `${name}${suffix}^${WEIGHT[name]}`);

function textQuery(q: string, loose: boolean): object {
  if (words(q).length === 0) return { match_all: {} };
  const identifiers = identifierForms(q);
  return {
    bool: {
      minimum_should_match: 1,
      should: [
        loose
          ? {
              multi_match: {
                query: q, fields: fields('.folded'), type: 'best_fields',
                fuzziness: 'AUTO:3,8', prefix_length: 1, minimum_should_match: '2<65%',
              },
            }
          : {
              bool: {
                // Các từ có thể nằm rải ở nhan đề, tác giả, chủ đề; câu dài được thiếu một ít từ.
                must: { multi_match: { query: q, fields: fields('.folded'), type: 'cross_fields', minimum_should_match: '6<85%' } },
                should: [
                  { multi_match: { query: q, fields: fields(''), type: 'most_fields' } }, // đúng cả dấu
                  { multi_match: { query: q, fields: fields('.pairs'), type: 'most_fields', boost: 2 } }, // đúng cụm hai tiếng
                  { match_phrase: { 'title.folded': { query: q, boost: 8 } } },
                ],
              },
            },
        ...(identifiers.length ? [{ constant_score: { filter: { terms: { identifiers } }, boost: 1000 } }] : []),
      ],
    },
  };
}

/** Khớp trong nội dung (modules/fulltext) thì cộng điểm theo thứ hạng ở đó; nhóm đầu được nhiều hơn. */
const TEXT_TIERS = [[20, 3], [Number.POSITIVE_INFINITY, 1]] as const;
function withText(query: object, ids: readonly string[]): object {
  if (ids.length === 0) return query;
  const tiers = TEXT_TIERS.map(([size, boost], i) => ({
    ids: ids.slice(i ? TEXT_TIERS[i - 1]?.[0] : 0, size), boost,
  })).filter(({ ids: some }) => some.length);
  return {
    bool: {
      minimum_should_match: 1,
      should: [query, ...tiers.map(({ ids: values, boost }) => ({ constant_score: { filter: { ids: { values } }, boost } }))],
    },
  };
}

/** textIds: tài liệu khớp trong nội dung, tốt nhất trước. */
export function buildQuery(request: SearchRequest, day: string, loose = false, textIds: readonly string[] = []): object {
  const q = request.q.normalize('NFC');
  const ranges = periods();
  const filters: Record<string, object[]> = {
    kinds: request.kinds.length ? [{ terms: { kind: request.kinds.flatMap((group) => [...KINDS[group]]) } }] : [],
    periods: request.periods.length
      ? [{ bool: { should: request.periods.map((p) => ({ range: { year: { gte: ranges[p].from, lte: ranges[p].to } } })) } }]
      : [],
    languages: request.languages.length ? [{ terms: { language: request.languages } }] : [],
    units: request.units?.length ? [{ terms: { orgUnit: request.units } }] : [],
    authors: request.authors?.length ? [{ terms: { authorKeys: request.authors } }] : [],
    subjects: request.subjects?.length ? [{ terms: { subjectKeys: request.subjects } }] : [],
    shelves: request.collections?.length ? [{ terms: { collectionPath: request.collections } }] : [],
    ready: request.ready ? [{ term: { ready: day } }] : [],
    collection: request.scope?.collection ? [{ term: { collections: request.scope.collection } }] : [],
    digital: request.scope?.digital ? [{ term: { digital: true } }] : [],
  };
  // Số bên cạnh mỗi lựa chọn tính theo các bộ lọc KHÁC, để biết chọn thêm thì được bao nhiêu.
  const facet = (own: string, count: object, extra: Record<string, object> = {}) => ({
    filter: { bool: { filter: Object.entries(filters).flatMap(([name, clauses]) => (name === own ? [] : clauses)) } },
    aggs: { count, ...extra },
  });
  // Mục đang chọn có thể rớt khỏi 20 mục đầu; hỏi riêng để vẫn có số đúng (kể cả 0 thì không có bucket).
  const top = (own: string, field: string, chosen: readonly string[] | undefined) =>
    facet(own, { terms: { field, size: FACET_SIZE } }, chosen?.length ? { chosen: { terms: { field, include: chosen, size: chosen.length } } } : {});
  const pageSize = request.pageSize ?? PAGE_SIZE;
  const newest = request.sort === 'newest' || words(q).length === 0;
  return {
    size: pageSize,
    from: (request.page - 1) * pageSize,
    track_total_hits: true,
    stored_fields: '_none_',
    docvalue_fields: ['id'],
    query: words(q).length ? withText(textQuery(q, loose), textIds) : textQuery(q, loose),
    post_filter: { bool: { filter: Object.values(filters).flat() } },
    sort: [
      ...(newest ? [] : ['_score']),
      { year: { order: 'desc', missing: '_last' } },
      { publicSince: 'desc' },
      { id: 'desc' }, // luôn có thứ tự cố định, sang trang không lặp hay sót
    ],
    aggs: {
      matched: { filter: { match_all: {} } },
      kinds: facet('kinds', { filters: { filters: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, { terms: { kind: v } }])) } }),
      periods: facet('periods', {
        filters: { filters: Object.fromEntries(Object.entries(ranges).map(([k, { from, to }]) => [k, { range: { year: { gte: from, lte: to } } }])) },
      }),
      languages: facet('languages', { terms: { field: 'language', size: 10 } }),
      units: facet('units', { terms: { field: 'orgUnit', size: 60 } }),
      authors: top('authors', 'authorKeys', request.authors),
      subjects: top('subjects', 'subjectKeys', request.subjects),
      shelves: top('shelves', 'collectionPath', request.collections),
    },
  };
}
