import type { InstanceKind, PublicRecord } from '../catalog/public.js';

export interface DublinCore {
  /** Tên trường kiểu DSpace: dc.contributor.author */
  readonly field: string;
  readonly value: string;
  readonly language: string | null;
}

const TYPE: Record<InstanceKind, string> = {
  book: 'Book', textbook: 'Textbook', thesis: 'Thesis', article: 'Article', journal: 'Journal', dataset: 'Dataset',
  audio: 'Audio', video: 'Video', map: 'Map', learning_object: 'Learning Object', learning_resource: 'Learning Resource', other: 'Other',
};

export const fullTitle = ({ title, subtitle }: PublicRecord) => (subtitle ? `${title}: ${subtitle}` : title);

/** Trang tài liệu trên cổng bạn đọc. Dạng này không đổi khi nhan đề hay phần mềm thay đổi. */
export const pageOf = (web: string, { id, handle }: PublicRecord) => (handle ? `${web}/handle/${handle}` : `${web}/items/${id}`);

/**
 * Mô tả của một tài liệu, dùng chung cho REST và OAI-PMH (bảng ánh xạ ở docs/08 mục 8.4). Người hướng dẫn và
 * dịch giả không đưa vào, vì LMS hiển thị mọi dc:contributor như tác giả. Địa chỉ trang luôn là định danh đầu tiên.
 */
export function dublinCore(record: PublicRecord, web: string): DublinCore[] {
  const { abstract, language } = record;
  const list: [string, string | null, (string | null)?][] = [
    ['dc.title', fullTitle(record), language],
    ...record.authors.map((name): [string, string] => ['dc.contributor.author', name]),
    ...record.subjects.map((label): [string, string] => ['dc.subject', label]),
    ['dc.description.abstract', abstract?.vi ?? null, 'vi'],
    ['dc.description.abstract', abstract?.en ?? null, 'en'],
    ['dc.publisher', record.publisher],
    ['dc.date.issued', record.publishedYear === null ? null : String(record.publishedYear)],
    ['dc.type', TYPE[record.kind]],
    ...record.mediaTypes.map((type): [string, string] => ['dc.format.mimetype', type]),
    ['dc.identifier.uri', pageOf(web, record)],
    ...record.identifiers.map(({ scheme, value }): [string, string] => [
      `dc.identifier.${scheme}`, scheme === 'doi' ? `https://doi.org/${value}` : value,
    ]),
    ['dc.language.iso', language],
  ];
  return list.flatMap(([field, value, lang = null]) => (value ? { field, value, language: lang } : []));
}
