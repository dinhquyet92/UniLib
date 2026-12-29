import { type AccessState, EU_REPO_ACCESS } from '../access/public/rights.js';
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

/** Phần giấy phép của một tài liệu, đủ để ra dc:rights. */
export interface DcRights {
  readonly status: AccessState;
  /** Chỉ cần biết có bản số hay không: sách chỉ có bản in không có quyền truy cập nào để khai. */
  readonly files: readonly unknown[];
  readonly licence: { readonly rightsUri: string | null; readonly statement: Readonly<Record<string, string>> | null } | null;
}

/**
 * Mô tả của một tài liệu, dùng chung cho REST và OAI-PMH (bảng ánh xạ ở docs/08 mục 8.4). Người hướng dẫn và
 * dịch giả không đưa vào, vì LMS hiển thị mọi dc:contributor như tác giả. Địa chỉ trang luôn là định danh đầu tiên.
 */
export function dublinCore(record: PublicRecord, web: string, rights?: DcRights): DublinCore[] {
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
    // Luôn ở cuối: LMS đọc theo tên và thứ tự các phần tử cũ, nên phần mới chỉ được thêm vào sau (docs/dac-ta/repo-chuan.md, mục 6).
    ...rightsOf(language, rights),
  ];
  return list.flatMap(([field, value, lang = null]) => (value ? { field, value, language: lang } : []));
}

/** Địa chỉ giấy phép, câu bản quyền, rồi trạng thái truy cập theo info:eu-repo (chỉ khi tài liệu có bản số). */
function rightsOf(language: string, rights: DcRights | undefined): [string, string | null, (string | null)?][] {
  if (!rights) return [];
  const statement = rights.licence?.statement;
  const lang = statement && (language in statement ? language : 'vi' in statement ? 'vi' : Object.keys(statement)[0]);
  return [
    ['dc.rights', rights.licence?.rightsUri ?? null],
    ['dc.rights', (statement && lang && statement[lang]) || null, lang ?? null],
    ['dc.rights', rights.files.length > 0 ? EU_REPO_ACCESS[rights.status] : null],
  ];
}
