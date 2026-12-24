import { identifierForms, words } from './text.js';

/** Gợi ý khi gõ (docs/17, mục 17.1). */
export const SUGGEST_SIZE = 6;
export const SUGGEST_MIN = 2;
export const SUGGEST_MAX = 100;

export interface Suggestion {
  readonly id: string;
  readonly title: string;
  readonly authors: string[];
  readonly year: number | null;
  readonly kind: string;
}

/** Câu gõ đủ dài để gợi ý. null: không hỏi gì cả. */
export function suggestable(raw: string): string | null {
  const q = raw.normalize('NFC').trim();
  return q.length >= SUGGEST_MIN && q.length <= SUGGEST_MAX && words(q).length > 0 ? q : null;
}

/** Các từ trước phải có đủ, từ cuối khớp phần đầu: "giao tr" ra "Giáo trình". Gõ đúng ISBN, DOI thì tài liệu đó lên đầu. */
export function buildSuggestQuery(q: string): object {
  const identifiers = identifierForms(q);
  return {
    size: SUGGEST_SIZE,
    track_total_hits: false,
    stored_fields: '_none_',
    docvalue_fields: ['id'],
    query: {
      bool: {
        minimum_should_match: 1,
        should: [
          { multi_match: { query: q, type: 'bool_prefix', operator: 'and', fields: ['title.folded^4', 'subtitle.folded^2'] } },
          { multi_match: { query: q, type: 'bool_prefix', operator: 'and', fields: ['title.folded^4', 'subtitle.folded', 'authors.folded^2'], boost: 0.5 } },
          { match_phrase_prefix: { 'title.folded': { query: q, boost: 6 } } },
          ...(identifiers.length ? [{ constant_score: { filter: { terms: { identifiers } }, boost: 1000 } }] : []),
        ],
      },
    },
    sort: ['_score', { year: { order: 'desc', missing: '_last' } }, { id: 'desc' }],
  };
}
