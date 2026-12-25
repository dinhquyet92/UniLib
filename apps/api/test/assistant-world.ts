// Dữ liệu dùng chung cho các bài thử trợ lý AI: trường có lớp học phần, học liệu có chữ từng trang, và bản giả ghi lại mọi thứ nó nhận.
import { randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type pg from 'pg';
import { inject } from 'vitest';
import { createApp } from '../src/app.js';
import type { Principal } from '../src/auth/public.js';
import { ChunkIndexer } from '../src/modules/assistant/chunk-indexer.js';
import { FakeProvider } from '../src/modules/assistant/fake-provider.js';
import type { AnswerRequest, RecommendRequest, SuggestRequest } from '../src/modules/assistant/public/provider.js';
import { Readiness } from '../src/modules/assistant/readiness.js';
import { TenantContext } from '../src/tenancy/tenant-context.js';
import type { School } from './schools.js';

export const OPENSEARCH = process.env.TEST_OPENSEARCH_URL ?? 'http://127.0.0.1:9200';
export const opensearch = async (method: string, path: string, body?: object) => {
  const reply = await fetch(OPENSEARCH + path, { method, ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  return { status: reply.status, body: await reply.json() };
};

/** Bản giả, nhớ mọi đoạn chữ đã nhận: đây là thứ sẽ ra khỏi máy chủ nếu dùng nhà cung cấp thật. */
export class Recorder extends FakeProvider {
  embedded: string[] = [];
  questions: string[] = [];
  requests: AnswerRequest[] = [];
  /** Chữ đã gửi để giải thích kết quả tìm và để gợi ý biên mục. */
  recommended: string[] = [];
  suggested = '';
  /** Thay cho câu trả lời của bản giả. */
  reply: ((request: AnswerRequest) => ReturnType<FakeProvider['answer']>) | null = null;
  failEmbedding: Error | null = null;

  override async embed(texts: readonly string[], kind: 'document' | 'question', signal: AbortSignal) {
    if (this.failEmbedding) throw this.failEmbedding;
    (kind === 'document' ? this.embedded : this.questions).push(...texts);
    return super.embed(texts, kind, signal);
  }
  override async answer(request: AnswerRequest, signal: AbortSignal) {
    this.requests.push(request);
    return this.reply ? this.reply(request) : super.answer(request, signal);
  }
  override async recommend(request: RecommendRequest, signal: AbortSignal) {
    this.recommended.push(...request.sources.map(({ text }) => text));
    return super.recommend(request, signal);
  }
  override async suggest(request: SuggestRequest, signal: AbortSignal) {
    this.suggested += `${request.title}\n${request.text}\n`;
    return super.suggest(request, signal);
  }
  /** Mọi chữ của tài liệu mà mô hình đã thấy khi trả lời hay giải thích. */
  context(): string {
    return [...this.requests.flatMap(({ sources }) => sources.map(({ text }) => text)), ...this.recommended].join('\n');
  }
  forget(): void {
    [this.embedded, this.questions, this.requests, this.reply, this.failEmbedding] = [[], [], [], null, null];
    [this.recommended, this.suggested] = [[], ''];
  }
}

export async function startApp(): Promise<{ app: NestFastifyApplication; provider: Recorder }> {
  Object.assign(process.env, { DATABASE_URL: inject('appUrl'), DATABASE_POOL_MAX: '10', ALLOW_HTTP: '1', OPENSEARCH_URL: OPENSEARCH, ASSISTANT_PROVIDER: 'gia-lap' });
  const app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const provider = new Recorder();
  Object.assign(app.get(Readiness, { strict: false }), { provider });
  return { app, provider };
}

export interface DocOptions {
  readonly level?: string;
  readonly allowAi?: boolean;
  readonly visibility?: 'public' | 'staff' | 'withdrawn';
  readonly affiliations?: string[] | null;
  readonly courseIds?: string[] | null;
  readonly onsiteOnly?: boolean;
  readonly embargo?: string | null;
  readonly valid?: string;
}
export interface Doc { readonly instanceId: string; readonly objectId: string; readonly fileId: string; readonly licenceId: string }

export class World {
  constructor(readonly admin: pg.Pool, readonly app: NestFastifyApplication) {}

  async one<T = string>(text: string, ...values: unknown[]): Promise<T> {
    return Object.values((await this.admin.query(text, values)).rows[0])[0] as T;
  }
  in<T>(school: School, work: () => Promise<T>): Promise<T> {
    return this.app.get(TenantContext).run(school, work);
  }
  async turn(school: School, on: boolean): Promise<void> {
    await this.admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'assistant', $2)
                            ON CONFLICT (tenant_id, key) DO UPDATE SET enabled = EXCLUDED.enabled`, [school.id, on]);
  }
  /** Một học phần có một lớp đang mở. */
  async course(school: School): Promise<{ courseId: string; sectionId: string }> {
    const code = `AI${randomBytes(4).toString('hex')}`;
    const courseId = await this.one(`INSERT INTO course.course (tenant_id, code, title) VALUES ($1, $2, '{"vi":"x"}') RETURNING id`, school.id, code);
    const sectionId = await this.one(`INSERT INTO course.section (tenant_id, course_id, external_id, term, valid)
      VALUES ($1, $2, $3, 'HK1', daterange(current_date - 30, current_date + 30)) RETURNING id`, school.id, courseId, code);
    return { courseId, sectionId };
  }
  async person(school: School, sections: readonly string[], kind = 'undergraduate'): Promise<Principal & { person: { id: string } }> {
    const code = randomUUID();
    const id = await this.one(`INSERT INTO iam.person (tenant_id, external_id, idp_subject, full_name) VALUES ($1, $2, $2, 'Người thử') RETURNING id`, school.id, code);
    await this.admin.query(`INSERT INTO iam.affiliation (tenant_id, person_id, kind, valid) VALUES ($1, $2, $3, daterange(current_date - 30, current_date + 30))`, [school.id, id, kind]);
    for (const section of sections) await this.admin.query(`INSERT INTO course.enrolment (tenant_id, section_id, person_id, role) VALUES ($1, $2, $3, 'student')`, [school.id, section, id]);
    return { sub: code, app: 'web', person: { id, fullName: 'Người thử' }, roles: [] };
  }
  /** Tài liệu có chữ từng trang, gắn vào học liệu của các học phần. */
  async doc(school: School, courses: readonly string[], title: string, pages: readonly string[], options: DocOptions = {}): Promise<Doc> {
    const { level = 'authenticated', allowAi = true, visibility = 'public', affiliations = null, courseIds = null, onsiteOnly = false, embargo = null, valid = '[2020-01-01,2099-01-01)' } = options;
    const instanceId = await this.one(`INSERT INTO catalog.instance (tenant_id, kind, title, visibility, first_public_at) VALUES ($1, 'textbook', $2, $3, now()) RETURNING id`, school.id, title, visibility);
    const objectId = await this.one(`INSERT INTO repository.digital_object (tenant_id, instance_id, label) VALUES ($1, $2, 'Toàn văn') RETURNING id`, school.id, instanceId);
    const licenceId = await this.one(`INSERT INTO access.licence (tenant_id, name, basis, allow_ai, valid) VALUES ($1, 'x', 'author_grant', $2, $3) RETURNING id`, school.id, allowAi, valid);
    await this.admin.query(`INSERT INTO access.policy (tenant_id, digital_object_id, licence_id, level, affiliations, course_ids, onsite_only, embargo_until)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [school.id, objectId, licenceId, level, affiliations, courseIds, onsiteOnly, embargo]);
    for (const course of courses) await this.admin.query(`INSERT INTO course.reading_item (tenant_id, course_id, instance_id, requirement, matched_by) VALUES ($1, $2, $3, 'required', 'librarian')`, [school.id, course, instanceId]);
    return { instanceId, objectId, licenceId, fileId: await this.version(school, objectId, 1, pages) };
  }
  async version(school: School, objectId: string, version: number, pages: readonly string[]): Promise<string> {
    const fileId = await this.one(`INSERT INTO repository.file (tenant_id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status, page_count)
      VALUES ($1, $2, $3, 'reading', $4, 'application/pdf', 1, sha256('x'), 'clean', $5) RETURNING id`, school.id, objectId, version, randomUUID(), pages.length);
    for (const [n, body] of pages.entries()) await this.admin.query('INSERT INTO repository.page_text (tenant_id, file_id, page, body) VALUES ($1, $2, $3, $4)', [school.id, fileId, n + 1, body]);
    return fileId;
  }
  /** Chạy việc nền cho tới khi hết việc. */
  async index(school: School): Promise<void> {
    const indexer = this.app.get(ChunkIndexer, { strict: false });
    await this.in(school, async () => {
      while (await indexer.sync(new AbortController().signal));
    });
  }
  /** Mã tệp của mọi đoạn đang có trong OpenSearch. */
  async indexed(school: School): Promise<string[]> {
    const { status, body } = await opensearch('POST', `/${school.slug}-chunks/_search`, { size: 0, aggs: { files: { terms: { field: 'fileId', size: 1000 } } } });
    return status === 404 ? [] : body.aggregations.files.buckets.map(({ key }: { key: string }) => key);
  }
  async cleanUp(...schools: School[]): Promise<void> {
    for (const { slug } of schools) {
      const { body } = await opensearch('GET', `/${slug}-chunks-v*/_alias`);
      for (const name of Object.keys(body)) await opensearch('DELETE', `/${name}`);
    }
  }
}
