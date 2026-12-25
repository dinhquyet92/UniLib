import { ANALYSIS } from '../discovery/public.js';

/** Tăng khi đổi settings hay mappings: worker tự dựng lại chỉ mục từ vector trong PostgreSQL. */
export const CHUNK_SCHEMA = 1;

/** Cùng quy ước tên với chỉ mục biểu ghi và chỉ mục trang: slug chỉ có a-z, 0-9 nên không trùng giữa hai trường. */
export const chunksAliasOf = (slug: string) => `${slug}-chunks`;

/** Chỉ trả về mã đoạn. Chữ và quyền đọc lại từ PostgreSQL trước khi dùng (docs/dac-ta/assistant.md, mục 3). */
export const chunkIndexBody = (model: string, dimensions: number) => ({
  settings: { number_of_shards: 1, auto_expand_replicas: '0-1', 'index.knn': true, analysis: ANALYSIS },
  mappings: {
    _meta: { schema: CHUNK_SCHEMA, model },
    dynamic: 'strict',
    _source: { enabled: false },
    properties: {
      objectId: { type: 'keyword' },
      fileId: { type: 'keyword' },
      body: { type: 'text', analyzer: 'folded', fields: { pairs: { type: 'text', analyzer: 'pairs' } } },
      // Bộ lọc của Lucene chạy trong lúc tìm hàng xóm, không phải lọc bớt kết quả sau khi tìm.
      embedding: { type: 'knn_vector', dimension: dimensions, method: { name: 'hnsw', engine: 'lucene', space_type: 'cosinesimil' } },
    },
  },
});

export interface Candidate {
  readonly files: readonly string[];
  readonly vector: readonly number[];
  readonly question: string;
  readonly size: number;
}

/** Danh sách tệp được phép nằm bên trong cả hai truy vấn: đoạn ngoài danh sách không bao giờ được xét tới. */
export const vectorQuery = ({ files, vector, size }: Candidate) => ({
  size, stored_fields: [], query: { knn: { embedding: { vector, k: size, filter: { terms: { fileId: files } } } } },
});
export const keywordQuery = ({ files, question, size }: Candidate) => ({
  size, stored_fields: [],
  query: {
    bool: {
      filter: { terms: { fileId: files } },
      must: { match: { body: { query: question.normalize('NFC'), minimum_should_match: '2<40%' } } },
      should: { match: { 'body.pairs': { query: question.normalize('NFC'), boost: 2 } } },
    },
  },
});

/** Reciprocal Rank Fusion: trộn các danh sách theo thứ hạng, không cần quy đổi điểm của từng cách tìm. */
export function fuse(lists: readonly (readonly string[])[]): string[] {
  const scores = new Map<string, number>();
  for (const list of lists) list.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + rank)));
  return [...scores].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}
