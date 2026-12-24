import { ANALYSIS } from '../discovery/public.js';

/** Tăng khi đổi settings, mappings hay cách dựng tài liệu: worker tự dựng lại chỉ mục trang. */
export const PAGE_SCHEMA = 1;

/** Cùng quy ước tên với chỉ mục biểu ghi của discovery: slug chỉ có a-z, 0-9 nên không trùng giữa hai trường. */
export const pagesAliasOf = (slug: string) => `${slug}-pages`;

const text = {
  type: 'text',
  analyzer: 'exact',
  fields: { folded: { type: 'text', analyzer: 'folded' }, pairs: { type: 'text', analyzer: 'pairs' } },
};

/**
 * Mỗi trang của bản đọc mới nhất là một tài liệu. Chỉ trả về mã: chữ, quyền đọc và việc bản này còn
 * là bản mới nhất đều được đọc lại từ PostgreSQL trước khi hiện ra (docs/16 mục 16.5).
 */
export const PAGE_INDEX_BODY = {
  settings: { number_of_shards: 1, auto_expand_replicas: '0-1', analysis: ANALYSIS },
  mappings: {
    _meta: { schema: PAGE_SCHEMA },
    dynamic: 'strict',
    _source: { enabled: false },
    properties: {
      instanceId: { type: 'keyword' },
      objectId: { type: 'keyword' },
      fileId: { type: 'keyword' },
      page: { type: 'integer' },
      body: text,
    },
  },
};

export interface PageRow {
  readonly instanceId: string;
  readonly objectId: string;
  readonly fileId: string;
  readonly page: number;
  readonly body: string;
}

export const pageDocId = (fileId: string, page: number) => `${fileId}:${page}`;

export const toPageDocument = ({ instanceId, objectId, fileId, page, body }: PageRow) => ({
  instanceId, objectId, fileId, page, body: body.normalize('NFC'),
});
