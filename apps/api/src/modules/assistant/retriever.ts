import type { Principal } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import { today } from '../access/public.js';
import { readableBy } from '../access/public/readable.js';
import { type OpenSearch, OpenSearchError } from '../discovery/public.js';
import type { Budget } from './budget.js';
import { type Candidate, chunksAliasOf, fuse, keywordQuery, vectorQuery } from './chunk-index.js';
import { cosine } from './chunks.js';
import type { AssistantProvider } from './public/provider.js';
import { modelVersion, type Readiness } from './readiness.js';

export interface SearchOptions {
  /** Chỉ tìm trong học liệu của một học phần. Người hỏi phải đang học hoặc dạy học phần đó. */
  readonly courseId?: string;
  readonly limit?: number;
}

/** Một đoạn văn người hỏi đọc được, chữ vừa đọc lại từ PostgreSQL. */
export interface Passage {
  readonly id: string;
  readonly objectId: string;
  readonly instanceId: string;
  readonly title: string;
  readonly label: string;
  readonly page: number;
  readonly text: string;
  /** Độ giống cosine với câu hỏi. */
  readonly similarity: number;
}

const DEFAULT_LIMIT = 8;
/** Mỗi cách tìm lấy chừng này đoạn trước khi trộn. */
const CANDIDATES = 40;
const SEARCH_TIMEOUT_MS = 3_000;
const EMBED_TIMEOUT_MS = 15_000;

/**
 * Tìm đoạn văn liên quan tới câu hỏi, trong học liệu của các lớp người hỏi đang học hoặc dạy. Lọc quyền TRƯỚC khi truy xuất: OpenSearch
 * chỉ được tìm trong danh sách tệp người này đọc được, và chữ trả về được PostgreSQL kiểm lại lần nữa (docs/dac-ta/assistant.md, mục 3).
 */
export class Retriever {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly ready: Readiness,
    private readonly budget: Budget,
  ) {}

  /** Báo AssistantOff khi chưa bật, BudgetExceeded khi hết hạn mức. Không có gì liên quan, hoặc không được đọc gì: danh sách rỗng. */
  async search(question: string, principal: Principal | null, { courseId, limit = DEFAULT_LIMIT }: SearchOptions = {}): Promise<Passage[]> {
    const { provider, search } = await this.ready.require();
    const personId = principal?.person?.id;
    if (!personId) return [];
    const allowed = await this.db.transaction((tx) => this.allowed(tx, personId, courseId ?? null, modelVersion(provider)));
    if (allowed.length === 0) return []; // chưa tốn đồng nào

    const { value: vector } = await this.budget.run({ personId }, provider.embedCeiling([question]), async () => {
      const { vectors, cost } = await provider.embed([question], 'question', AbortSignal.timeout(EMBED_TIMEOUT_MS));
      return { value: vectorOf(vectors[0], provider), cost };
    });
    const ids = await this.find(search, { files: allowed.map(({ fileId }) => fileId), vector, question, size: CANDIDATES });
    const passages = await this.read(ids, allowed.map(({ objectId }) => objectId), vector);
    return passages.filter(({ similarity }) => similarity >= provider.embedding.minSimilarity).slice(0, limit);
  }

  /** Bản đọc nào người này được dùng để hỏi, ngay lúc này. */
  private async allowed(tx: Tx, personId: string, courseId: string | null, model: string) {
    const found = await tx.query<{ objectId: string; instanceId: string; fileId: string }>(sql`
      SELECT DISTINCT e.digital_object_id AS "objectId", e.instance_id AS "instanceId", e.file_id AS "fileId"
        FROM course.enrolment n
        JOIN course.section s ON (s.tenant_id, s.id) = (n.tenant_id, n.section_id) AND s.valid @> ${today()}::date
        JOIN course.reading_item r ON (r.tenant_id, r.course_id) = (s.tenant_id, s.course_id) AND (r.section_id IS NULL OR r.section_id = s.id)
        JOIN assistant.eligible_object e ON (e.tenant_id, e.instance_id) = (r.tenant_id, r.instance_id)
        JOIN assistant.document d ON (d.tenant_id, d.digital_object_id, d.file_id) = (e.tenant_id, e.digital_object_id, e.file_id)
       WHERE n.person_id = ${personId} AND (${courseId}::uuid IS NULL OR s.course_id = ${courseId}::uuid)
         AND d.indexed_at IS NOT NULL AND d.model = ${model}
         AND NOT EXISTS (SELECT FROM assistant.course_off f WHERE (f.tenant_id, f.course_id) = (s.tenant_id, s.course_id))`);
    const readable = await readableBy(tx, personId, found.map(({ instanceId }) => instanceId));
    return found.filter(({ objectId }) => readable.has(objectId));
  }

  private async find(search: OpenSearch, candidate: Candidate): Promise<string[]> {
    const path = `/${chunksAliasOf(this.tenants.require().slug)}/_search`;
    const run = async (body: object) => {
      const reply = await search.call<{ hits: { hits: { _id: string }[] } }>('POST', path, body, SEARCH_TIMEOUT_MS);
      return reply.hits.hits.map(({ _id }) => _id);
    };
    try {
      return fuse(await Promise.all([run(vectorQuery(candidate)), run(keywordQuery(candidate))]));
    } catch (error) {
      if (error instanceof OpenSearchError && error.status === 404) return []; // chỉ mục chưa dựng
      throw error;
    }
  }

  /** Đọc lại chữ. Đoạn ngoài danh sách được phép, hay của tài liệu vừa hết điều kiện, thì không trả về dù chỉ mục có nói gì. */
  private async read(ids: readonly string[], objects: readonly string[], vector: readonly number[]): Promise<Passage[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.transaction((tx) => tx.query<Omit<Passage, 'text' | 'similarity'> & {
      start: number; length: number; body: string; embedding: number[];
    }>(sql`
      SELECT c.id, e.digital_object_id AS "objectId", e.instance_id AS "instanceId", i.title, o.label, c.page,
             c.start_at AS start, c.length, c.embedding, t.body
        FROM unnest(${ids}::uuid[]) WITH ORDINALITY w(id, rank)
        JOIN assistant.chunk c ON c.id = w.id
        JOIN assistant.eligible_object e ON (e.tenant_id, e.digital_object_id, e.file_id) = (c.tenant_id, c.digital_object_id, c.file_id)
        JOIN repository.page_text t ON (t.tenant_id, t.file_id, t.page) = (c.tenant_id, c.file_id, c.page)
        JOIN repository.digital_object o ON (o.tenant_id, o.id) = (c.tenant_id, c.digital_object_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (e.tenant_id, e.instance_id)
       WHERE e.digital_object_id = ANY (${objects}::uuid[])
       ORDER BY w.rank`));
    return rows.map(({ start, length, body, embedding, ...row }) => ({
      ...row, text: body.slice(start, start + length), similarity: cosine(vector, embedding),
    }));
  }
}

export function vectorOf(vector: readonly number[] | undefined, { name, embedding }: AssistantProvider): readonly number[] {
  if (vector?.length !== embedding.dimensions || !vector.every(Number.isFinite)) throw new Error(`Nhà cung cấp ${name} trả về vector sai số chiều`);
  return vector;
}
