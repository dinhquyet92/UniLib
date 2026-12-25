import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Database } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { redact } from '../assistant.js';
import type { Budget } from '../budget.js';
import type { Readiness } from '../readiness.js';
import { PROVIDER_TIMEOUT_MS } from '../metered.js';

export type Suggestions =
  | {
    readonly status: 'suggested';
    /** Đề mục đã có trong danh mục của trường. */
    readonly subjects: readonly string[];
    readonly keywords: readonly string[];
    readonly abstract: string | null;
    readonly basedOn: 'fulltext' | 'metadata';
    /** Số trang toàn văn đã gửi cho mô hình. */
    readonly pages: number;
  }
  | { readonly status: 'unknown' };

const PAGES = 8;
const TEXT_CHARS = 12_000;
const MAX_TOPICS = 10;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Gợi ý đề mục, từ khoá, tóm tắt cho biên mục viên. Không ghi gì vào biểu ghi (docs/dac-ta/assistant-ung-dung.md, mục 5). */
export class CatalogSuggester {
  constructor(
    private readonly db: Database,
    private readonly ready: Readiness,
    private readonly budget: Budget,
  ) {}

  async suggest(body: Readonly<Record<string, unknown>>, personId: string): Promise<Suggestions> {
    const title = field(body, 'title', 1_000);
    const subtitle = field(body, 'subtitle', 1_000);
    const abstracts = [field(body, 'abstractVi', 20_000), field(body, 'abstractEn', 20_000)];
    const instanceId = field(body, 'instanceId', 36);
    if (!title) throw new BadRequestException('Cần có nhan đề');
    if (instanceId && !UUID.test(instanceId)) throw new BadRequestException('"instanceId" không hợp lệ');

    const { provider } = await this.ready.require();
    const pages = instanceId ? await this.pages(instanceId) : [];
    const text = redact([subtitle, ...abstracts, ...pages].filter(Boolean).join('\n')).slice(0, TEXT_CHARS);
    const request = { title: redact(title), text, maxOutputTokens: 800 };
    const { value } = await this.budget.run({ personId }, provider.suggestCeiling(request), async () => {
      const reply = await provider.suggest(request, AbortSignal.timeout(PROVIDER_TIMEOUT_MS));
      return { value: reply, cost: reply.cost };
    });

    const topics = [...new Map(value.topics
      .map((topic) => topic.normalize('NFC').replace(/\s+/g, ' ').trim())
      .filter((topic) => topic.length > 1 && topic.length <= 300)
      .map((topic) => [topic.toLowerCase(), topic])).values()].slice(0, MAX_TOPICS);
    const abstract = value.abstract?.trim().slice(0, 20_000) || null;
    if (topics.length === 0 && !abstract) return { status: 'unknown' };

    const known = await this.db.transaction((tx) => tx.query<{ label: string }>(sql`
      SELECT DISTINCT ON (lower(label)) label FROM catalog.authority
       WHERE kind = 'subject' AND lower(label) = ANY (${topics.map((topic) => topic.toLowerCase())}::text[])
       ORDER BY lower(label), label`));
    const existing = new Set(known.map(({ label }) => label.toLowerCase()));
    return {
      status: 'suggested',
      subjects: known.map(({ label }) => label),
      keywords: topics.filter((topic) => !existing.has(topic.toLowerCase())),
      abstract,
      basedOn: pages.length ? 'fulltext' : 'metadata',
      pages: pages.length,
    };
  }

  /** Vài trang đầu, chỉ của bản đọc mà giấy phép cho đưa vào AI. */
  private pages(instanceId: string): Promise<string[]> {
    return this.db.transaction(async (tx) => {
      const [found] = await tx.query(sql`SELECT 1 AS ok FROM catalog.instance WHERE id = ${instanceId}`);
      if (!found) throw new NotFoundException();
      const rows = await tx.query<{ body: string }>(sql`
        SELECT t.body FROM assistant.licensed_object o
          JOIN repository.page_text t ON (t.tenant_id, t.file_id) = (o.tenant_id, o.file_id)
         WHERE o.instance_id = ${instanceId} AND btrim(t.body) <> ''
         ORDER BY o.digital_object_id, t.page LIMIT ${PAGES}`);
      return rows.map(({ body }) => body);
    });
  }
}

function field(body: Readonly<Record<string, unknown>>, name: string, max: number): string {
  const value = body[name];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || value.includes('\u0000')) throw new BadRequestException(`"${name}" không hợp lệ`);
  return value.trim();
}
