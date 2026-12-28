import type { InstanceKind } from '../catalog/public.js';

/**
 * Loại tài nguyên COAR cho oai_openaire (docs/dac-ta/repo-chuan.md, mục 3.6). Mã lấy qua trang OpenAIRE, chưa đối chiếu với
 * bản COAR mới nhất (rủi ro R9). `thesis` luôn là luận văn thạc sĩ vì catalog chưa lưu cấp bậc (giả định 4).
 * Chỉ dùng ở oai_openaire: oai_dc giữ nguyên chữ "Thesis", "Book"... mà LMS đọc.
 */
export interface ResourceType {
  readonly uri: string;
  readonly label: string;
  /** resourceTypeGeneral của OpenAIRE. */
  readonly general: 'literature' | 'dataset';
}

const coar = (code: string) => `http://purl.org/coar/resource_type/${code}`;
const OTHER: ResourceType = { uri: coar('c_1843'), label: 'other', general: 'literature' };

export const RESOURCE_TYPE: Readonly<Record<InstanceKind, ResourceType>> = {
  thesis: { uri: coar('c_bdcc'), label: 'master thesis', general: 'literature' },
  book: { uri: coar('c_2f33'), label: 'book', general: 'literature' },
  textbook: { uri: coar('c_2f33'), label: 'book', general: 'literature' },
  article: { uri: coar('c_6501'), label: 'journal article', general: 'literature' },
  dataset: { uri: coar('c_ddb1'), label: 'dataset', general: 'dataset' },
  learning_object: { uri: coar('c_e059'), label: 'learning object', general: 'literature' },
  journal: OTHER, audio: OTHER, video: OTHER, map: OTHER, learning_resource: OTHER, other: OTHER,
};

/** Nhãn chữ đi cùng URI COAR Access Rights. */
export const ACCESS_LABEL = {
  open: 'open access', embargoed: 'embargoed access', restricted: 'restricted access', metadata_only: 'metadata only access',
} as const;

/** OpenAIRE khuyến nghị ISO 639-3; cơ sở dữ liệu lưu mã hai chữ. Mã lạ giữ nguyên. */
const ISO_639_3: Readonly<Record<string, string>> = {
  vi: 'vie', en: 'eng', fr: 'fra', de: 'deu', ru: 'rus', zh: 'zho', ja: 'jpn', ko: 'kor', es: 'spa', th: 'tha',
};
export const languageOf = (code: string) => ISO_639_3[code.toLowerCase()] ?? code;
