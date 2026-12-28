import type { OnlineObject } from '../access/public.js';
import type { CatalogReader } from '../catalog/public.js';

/** Tăng khi đổi phần settings/mappings hay cách dựng tài liệu bên dưới: worker tự dựng lại chỉ mục. */
export const INDEX_SCHEMA = 4;

/** slug chỉ gồm a-z và 0-9 (ràng buộc trong tenancy.tenant), nên hai trường không thể trùng tên chỉ mục. */
export const aliasOf = (slug: string) => `${slug}-instance`;

// "hòa" và "hoà" là một chữ, hai cách đặt dấu. Đưa về một cách để khớp đúng từng chữ có dấu.
const TONE_PLACEMENT = [
  ['òa oà', 'óa oá', 'ỏa oả', 'õa oã', 'ọa oạ'],
  ['òe oè', 'óe oé', 'ỏe oẻ', 'õe oẽ', 'ọe oẹ'],
  ['ùy uỳ', 'úy uý', 'ủy uỷ', 'ũy uỹ', 'ụy uỵ'],
].flatMap((group) =>
  group.flatMap((pair) => {
    const [from = '', to = ''] = pair.split(' ');
    const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
    return [`${from}=>${to}`, `${title(from)}=>${title(to)}`, `${from.toUpperCase()}=>${to.toUpperCase()}`];
  }),
);

const text = {
  type: 'text',
  analyzer: 'exact',
  fields: { folded: { type: 'text', analyzer: 'folded' }, pairs: { type: 'text', analyzer: 'pairs' } },
};

/** Ba cách phân tích chữ tiếng Việt: giữ dấu, bỏ dấu, cụm hai tiếng. Chỉ mục trang (modules/fulltext) dùng chung. */
export const ANALYSIS = {
  char_filter: { tone_placement: { type: 'mapping', mappings: TONE_PLACEMENT } },
  filter: { two_syllables: { type: 'shingle', min_shingle_size: 2, max_shingle_size: 2, output_unigrams: false } },
  analyzer: {
    exact: { tokenizer: 'standard', char_filter: ['tone_placement'], filter: ['lowercase'] },
    folded: { tokenizer: 'standard', filter: ['lowercase', 'asciifolding'] },
    pairs: { tokenizer: 'standard', filter: ['lowercase', 'asciifolding', 'two_syllables'] },
  },
};

export const INDEX_BODY = {
  settings: {
    number_of_shards: 1,
    auto_expand_replicas: '0-1',
    analysis: ANALYSIS,
  },
  mappings: {
    _meta: { schema: INDEX_SCHEMA },
    dynamic: 'strict',
    _source: { enabled: false }, // chỉ mục chỉ trả về mã, nội dung luôn đọc từ PostgreSQL
    properties: {
      id: { type: 'keyword' },
      title: text,
      subtitle: text,
      authors: text,
      subjects: text,
      abstract: text,
      identifiers: { type: 'keyword' },
      kind: { type: 'keyword' },
      language: { type: 'keyword' },
      year: { type: 'short' },
      collections: { type: 'keyword' }, // chỉ bộ sưu tập gán thẳng; `scope` của LMS dựa vào đây, đừng đổi nghĩa
      authorKeys: { type: 'keyword' }, // "a:<authority>" hoặc "n:<name_key>", khớp khoá ở Duyệt kho
      subjectKeys: { type: 'keyword' }, // mã authority của chủ đề
      collectionPath: { type: 'keyword' }, // bộ sưu tập gán và mọi tổ tiên, để lọc gồm cả bộ con
      orgUnit: { type: 'keyword' }, // mã khoa (docs/17, mục 17.2); tên khoa đọc từ PostgreSQL
      digital: { type: 'boolean' }, // có bản số, kể cả bản hạn chế hay chưa tới ngày mở
      publicSince: { type: 'date', format: 'yyyy-MM-dd' },
      ready: { type: 'date_range', format: 'yyyy-MM-dd' }, // các khoảng ngày đọc online được
    },
  },
};

type Indexable = Awaited<ReturnType<CatalogReader['indexable']>>[number];

export function toDocument(instance: Indexable, online: readonly OnlineObject[]) {
  const nfc = (value: string) => value.normalize('NFC');
  return {
    id: instance.id,
    title: nfc(instance.title),
    ...(instance.subtitle && { subtitle: nfc(instance.subtitle) }),
    authors: instance.authors.map(nfc),
    subjects: instance.subjects.map(nfc),
    abstract: Object.values(instance.abstract ?? {}).filter((v) => typeof v === 'string').map(nfc),
    identifiers: instance.identifiers.map((value) => value.toLowerCase()),
    kind: instance.kind,
    language: instance.language,
    ...(instance.publishedYear !== null && { year: instance.publishedYear }),
    collections: instance.collections,
    authorKeys: instance.authorKeys,
    subjectKeys: instance.subjectKeys,
    collectionPath: instance.collectionPath,
    ...(instance.orgUnit && { orgUnit: instance.orgUnit }),
    digital: online.length > 0,
    publicSince: instance.publicSince.slice(0, 10),
    ready: online
      .filter(({ access }) => access !== 'restricted')
      .map(({ from, until }) => ({ ...(from && { gte: from }), ...(until && { lt: until }) }))
      // Khoảng không có đầu nào thì OpenSearch không nhận; thay bằng một ngày đủ xa.
      .map((range) => (Object.keys(range).length ? range : { gte: '1900-01-01' })),
  };
}
