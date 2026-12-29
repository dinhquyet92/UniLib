import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit, history } from './audit.js';
import { assignHandle } from './handles.js';
import { findDuplicates } from './duplicates.js';
import { instanceEvent } from './events.js';
import { normalizeIsbn } from './identifiers.js';
import { ItemEditor } from './item-editor.js';
import { derive, kindFits, merge } from './marc/mapping.js';
import { fromText, MarcError, type MarcRecord, toText } from './marc/record.js';
import { changesBetween, parseForm, type RecordForm } from './record-form.js';
import { actorOf, invalid } from './support.js';

export type Visibility = 'staff' | 'public' | 'withdrawn';
export const VISIBILITIES: readonly Visibility[] = ['staff', 'public', 'withdrawn'];

/** Nháp chưa từng công bố thì không có gì để gỡ; đã công bố thì chỉ gỡ được, vì OAI-PMH phải báo "đã gỡ". */
const MOVES: Record<Visibility, readonly Visibility[]> = { staff: ['public'], public: ['withdrawn'], withdrawn: ['public'] };

export interface StoredRecord {
  readonly id: string;
  readonly version: number;
  readonly visibility: Visibility;
  readonly firstPublicAt: string | null;
  readonly createdAt: Date;
  readonly updatedAt: string;
  readonly form: RecordForm;
  readonly marc: MarcRecord | null;
}

const conflict = (current: object) =>
  new ConflictException({ code: 'conflict', message: 'Người khác vừa sửa biểu ghi này', current });

@Injectable()
export class CatalogingService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(ItemEditor) private readonly items: ItemEditor,
  ) {}

  /** Mới sửa nhất trước. Không đếm tổng: đếm cả danh mục mỗi lần gõ là quá đắt. */
  list({ q, status, page, pageSize }: { q: string; status: Visibility | null; page: number; pageSize: number }) {
    return this.db.transaction(async (tx) => {
      const { patterns, number } = await this.terms(tx, q);
      const rows = await tx.query(sql`
        SELECT id, kind, title, subtitle, published_year AS "publishedYear", visibility, updated_at AS "updatedAt",
               ARRAY(SELECT display_name FROM catalog.contribution c
                      WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id AND c.role = 'author' ORDER BY position) AS authors,
               (SELECT count(*)::int FROM catalog.item t WHERE t.tenant_id = i.tenant_id AND t.instance_id = i.id) AS copies
          FROM catalog.instance i
         WHERE (${status}::text IS NULL OR visibility = ${status})
           -- Luận văn đang nộp, duyệt là việc của kho số; công bố xong mới vào danh sách biên mục (docs/13).
           AND NOT EXISTS (SELECT FROM repository.submission s
                            WHERE (s.tenant_id, s.instance_id) = (i.tenant_id, i.id) AND s.state <> 'published')
           -- Tài liệu bị ẩn (hạn chế công bố) không hiện ở biên mục, kể cả bản xuất và lịch sử.
           AND i.id NOT IN (SELECT repository.hidden_instances())
           AND (${q} = '' OR (cardinality(${patterns}::text[]) > 0 AND title_key LIKE ALL (${patterns}))
                OR id IN (SELECT instance_id FROM catalog.identifier WHERE value = ANY (${number}))
                OR id IN (SELECT instance_id FROM catalog.item WHERE barcode IN (${q}, ${q.toUpperCase()}))
                OR (cardinality(${patterns}::text[]) > 0 AND id IN (SELECT instance_id FROM catalog.contribution
                     WHERE lower(public.unaccent(display_name)) LIKE ALL (${patterns}))))
         ORDER BY updated_at DESC, id DESC LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}`);
      return { page, records: rows.slice(0, pageSize), more: rows.length > pageSize };
    });
  }

  private async terms(tx: Tx, q: string) {
    const [row] = await tx.query<{ key: string }>(sql`SELECT catalog.title_key(${q}) AS key`);
    const compact = q.replace(/[\s-]/g, '');
    const isbn = normalizeIsbn(q) ?? '';
    return {
      patterns: (row?.key ?? '').split(' ').filter(Boolean).map((word) => `%${word}%`),
      number: [q.toLowerCase(), compact, isbn, `${compact.slice(0, 4)}-${compact.slice(4)}`.toUpperCase()],
    };
  }

  get(id: string, user: Principal) {
    return this.db.transaction(async (tx) => this.view(tx, await this.load(tx, id), user));
  }

  private async view(tx: Tx, record: StoredRecord, user: Principal) {
    const { marc, createdAt: _, ...rest } = record;
    const [last] = await history(tx, record.id, 1);
    const linked = record.form.contributors.flatMap(({ authorityId }) => authorityId ?? []);
    const names = linked.length === 0 ? [] : await tx.query<{ id: string; label: string }>(sql`
      SELECT id, label FROM catalog.authority WHERE id = ANY (${linked}::uuid[])`);
    return { ...rest, authorities: Object.fromEntries(names.map(({ id, label }) => [id, label])), hasMarc: marc !== null, updatedBy: last?.by ?? null, items: await this.items.list(record.id, user) };
  }

  history(id: string) {
    return this.db.transaction(async (tx) => {
      await this.load(tx, id);
      return history(tx, id, 100);
    });
  }

  /** marcText: biểu ghi lấy từ thư viện khác, giữ làm bản gốc; biểu mẫu là phần thủ thư đã xem lại. */
  create(body: { form?: unknown; marcText?: unknown; acceptDuplicates?: unknown }, user: Principal) {
    const form = this.form(body.form);
    const marc = typeof body.marcText === 'string' ? this.marc(body.marcText).record : null;
    return this.db.transaction(async (tx) => {
      await this.guardDuplicates(tx, form, null, body.acceptDuplicates === true);
      const id = await insertRecord(tx, form, marc, null);
      await audit(tx, actorOf(user), 'catalog.instance.create', id as string, { title: form.title, ...(marc && { from: 'marc' }) });
      return this.view(tx, await this.load(tx, id as string), user);
    });
  }

  update(id: string, body: { form?: unknown; version?: unknown; acceptDuplicates?: unknown }, user: Principal) {
    const form = this.form(body.form);
    return this.db.transaction(async (tx) => {
      const record = await this.lock(tx, id, body.version, user);
      const changes = changesBetween(record.form, form);
      if (Object.keys(changes).length === 0) return this.view(tx, record, user);
      if (changes.title || changes.isbn || changes.doi) await this.guardDuplicates(tx, form, id, body.acceptDuplicates === true);
      await this.write(tx, record, form, record.marc);
      await audit(tx, actorOf(user), 'catalog.instance.update', id, { changes });
      return this.view(tx, await this.load(tx, id), user);
    });
  }

  setVisibility(id: string, body: { visibility?: unknown; version?: unknown }, user: Principal) {
    return this.db.transaction(async (tx) => {
      const record = await this.lock(tx, id, body.version, user);
      const to = body.visibility as Visibility;
      if (!MOVES[record.visibility].includes(to)) throw invalid({ visibility: 'Không chuyển được sang trạng thái này' });
      if (to === 'withdrawn') await this.items.assertMayWithdraw(tx, id, user);
      if (to === 'public') await assertNotInReview(tx, id);
      await tx.query(sql`
        UPDATE catalog.instance
           SET visibility = ${to}, version = version + 1, updated_at = now(),
               first_public_at = CASE WHEN ${to} = 'public' THEN coalesce(first_public_at, now()) ELSE first_public_at END
         WHERE id = ${id}`);
      if (to === 'public') await assignHandle(tx, id);
      await instanceEvent(tx, to === 'public' ? 'published' : 'withdrawn', id);
      await audit(tx, actorOf(user), to === 'public' ? 'catalog.instance.publish' : 'catalog.instance.withdraw', id, {});
      return this.view(tx, await this.load(tx, id), user);
    });
  }

  /** Bản MARC hiện tại: bản gốc cộng những gì đã sửa bằng biểu mẫu. */
  async marcOf(id: string): Promise<{ version: number; record: MarcRecord; text: string }> {
    const record = await this.db.transaction((tx) => this.load(tx, id));
    const marc = current(record);
    return { version: record.version, record: marc, text: toText(marc) };
  }

  updateMarc(id: string, body: { text?: unknown; version?: unknown; acceptDuplicates?: unknown }, user: Principal) {
    const { record: marc, form: derived } = this.marc(body.text);
    return this.db.transaction(async (tx) => {
      const record = await this.lock(tx, id, body.version, user);
      const kind = kindFits(record.form.kind, derived.kind) ? record.form.kind : derived.kind;
      const form = { ...derived, kind };
      const [before, after] = [toText(current(record)).split('\n'), toText(marc).split('\n')];
      const removed = without(before, after);
      const added = without(after, before);
      if (!removed.length && !added.length && before.join('\n') === after.join('\n')) return this.view(tx, record, user);
      const changes = changesBetween(record.form, form);
      if (changes.title || changes.isbn || changes.doi) await this.guardDuplicates(tx, form, id, body.acceptDuplicates === true);
      await this.write(tx, record, form, marc);
      await audit(tx, actorOf(user), 'catalog.instance.update_marc', id, { removed, added });
      return this.view(tx, await this.load(tx, id), user);
    });
  }

  /** Bản MARC của nhiều biểu ghi, cùng bộ lọc với danh sách. null: nhiều quá limit. */
  exportMany(q: string, status: Visibility | null, limit: number): Promise<MarcRecord[] | null> {
    return this.db.transaction(async (tx) => {
      const { records, more } = await this.list({ q, status, page: 1, pageSize: limit });
      if (more) return null;
      const byId = new Map((await this.loadMany(tx, records.map(({ id }) => id as string))).map((r) => [r.id, r]));
      return records.flatMap(({ id }) => byId.get(id as string) ?? []).map(current);
    });
  }

  /** Bản MARC hiện tại của đúng các biểu ghi này, cho gói gửi ra ngoài (public/marc.ts). Người gọi tự xét biểu ghi nào được đưa ra. */
  async marcMany(tx: Tx, ids: readonly string[]): Promise<Map<string, MarcRecord>> {
    return new Map((await this.loadMany(tx, ids)).map((record) => [record.id, current(record)]));
  }

  subjects(q: string): Promise<string[]> {
    return this.db.transaction(async (tx) => {
      const { patterns } = await this.terms(tx, q);
      if (!patterns.length) return [];
      const rows = await tx.query<{ label: string }>(sql`
        SELECT DISTINCT label, length(label) FROM catalog.authority a
         WHERE kind = 'subject' AND a.id NOT IN (SELECT repository.hidden_headings()) AND lower(public.unaccent(label)) LIKE ALL (${patterns})
         ORDER BY length(label), label LIMIT 10`);
      return rows.map(({ label }) => label);
    });
  }

  private form(raw: unknown): RecordForm {
    const parsed = parseForm(raw);
    if ('errors' in parsed) throw invalid(parsed.errors);
    return parsed.form;
  }

  private marc(text: unknown): { record: MarcRecord; form: RecordForm } {
    try {
      if (typeof text !== 'string') throw new MarcError('Thiếu nội dung MARC');
      const record = fromText(text);
      const { form } = derive(record);
      if (!form.title) throw new MarcError('Thiếu nhan đề: trường 245 phải có $a');
      return { record, form };
    } catch (error) {
      if (error instanceof MarcError) throw invalid({ marc: error.message });
      throw error;
    }
  }

  private async guardDuplicates(tx: Tx, form: RecordForm, except: string | null, accepted: boolean): Promise<void> {
    // Hai người cùng nhập một cuốn trong cùng lúc: người sau chờ người trước xong rồi mới dò trùng.
    const keys = [...form.isbn, ...form.doi, form.title.toLowerCase()].map((key) => `catalog:${tx.tenantId}:${key}`).sort();
    for (const key of keys) await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    if (accepted) return;
    const duplicates = await findDuplicates(tx, form, except);
    if (duplicates.length) {
      throw new ConflictException({ code: 'duplicate', message: 'Có thể đã có biểu ghi này', duplicates });
    }
  }

  private async lock(tx: Tx, id: string, version: unknown, user: Principal): Promise<StoredRecord> {
    if (!Number.isInteger(version)) throw invalid({ version: 'Thiếu số phiên bản' });
    await tx.query(sql`SELECT 1 FROM catalog.instance WHERE id = ${id} FOR UPDATE`);
    const record = await this.load(tx, id);
    if (record.version !== version) throw conflict(await this.view(tx, record, user));
    return record;
  }

  /** Cũng dùng cho sửa hàng loạt (public/bulk-edit.ts): cùng một đường ghi, cùng updated_at, cùng sự kiện. */
  async write(tx: Tx, before: StoredRecord, form: RecordForm, marc: MarcRecord | null): Promise<void> {
    await tx.query(sql`
      UPDATE catalog.instance
         SET kind = ${form.kind}, title = ${form.title}, subtitle = ${form.subtitle}, language = ${form.language},
             publisher = ${form.publisher}, published_year = ${form.publishedYear}, abstract = ${abstractJson(form)},
             marc = ${marc && JSON.stringify(marc)}, version = version + 1, updated_at = now()
       WHERE id = ${before.id}`);
    await writeParts(tx, before.id, form, before.form);
    await instanceEvent(tx, 'updated', before.id);
  }

  private async load(tx: Tx, id: string): Promise<StoredRecord> {
    const [record] = await this.loadMany(tx, [id]);
    if (!record) throw new NotFoundException();
    return record;
  }

  async loadMany(tx: Tx, ids: readonly string[]): Promise<StoredRecord[]> {
    const rows = await tx.query(sql`
      SELECT id, version, visibility, first_public_at AS "firstPublicAt", created_at AS "createdAt",
             updated_at AS "updatedAt", marc, kind, title, subtitle, language, publisher,
             published_year AS "publishedYear", abstract,
             coalesce((SELECT jsonb_agg(jsonb_build_object('name', display_name, 'role', role)
                                        || CASE WHEN authority_id IS NULL THEN '{}' ELSE jsonb_build_object('authorityId', authority_id) END ORDER BY position)
                FROM catalog.contribution c WHERE c.tenant_id = i.tenant_id AND c.instance_id = i.id), '[]') AS contributors,
             ARRAY(SELECT a.label FROM catalog.instance_subject s
                     JOIN catalog.authority a ON (a.tenant_id, a.id) = (s.tenant_id, s.authority_id)
                    WHERE s.tenant_id = i.tenant_id AND s.instance_id = i.id ORDER BY 1) AS subjects,
             coalesce((SELECT jsonb_agg(jsonb_build_object('scheme', scheme, 'value', value) ORDER BY scheme, value)
                FROM catalog.identifier d WHERE d.tenant_id = i.tenant_id AND d.instance_id = i.id), '[]') AS identifiers
        FROM catalog.instance i WHERE id = ANY (${ids}::uuid[]) AND i.id NOT IN (SELECT repository.hidden_instances())`);
    return rows.map((row) => {
      const values = (scheme: string) =>
        (row.identifiers as { scheme: string; value: string }[]).filter((d) => d.scheme === scheme).map(({ value }) => value);
      return {
        id: row.id, version: row.version, visibility: row.visibility, firstPublicAt: row.firstPublicAt,
        createdAt: row.createdAt, updatedAt: row.updatedAt, marc: row.marc,
        form: {
          kind: row.kind, title: row.title, subtitle: row.subtitle, language: row.language, publisher: row.publisher,
          publishedYear: row.publishedYear, abstract: { vi: row.abstract?.vi ?? null, en: row.abstract?.en ?? null },
          contributors: row.contributors, subjects: row.subjects, isbn: values('isbn'), issn: values('issn'), doi: values('doi'),
        },
      };
    });
  }
}

/** Luận văn đang nộp, duyệt thì công bố ở màn hình kho số; CSDL cũng chặn (docs/13). */
async function assertNotInReview(tx: Tx, id: string): Promise<void> {
  const [pending] = await tx.query(sql`
    SELECT 1 FROM repository.submission WHERE instance_id = ${id} AND state NOT IN ('approved','published')`);
  if (pending) {
    throw new ConflictException({ code: 'submission', message: 'Luận văn này chưa được duyệt xong. Hãy công bố ở mục Luận văn sau khi duyệt.' });
  }
}

/** MARC chỉ mang tên và vai trò: liên kết tên chuẩn không được làm các trường 100, 700 bị ghi lại. */
const current = ({ id, createdAt, form, marc }: StoredRecord) =>
  merge(marc, { ...form, contributors: form.contributors.map(({ name, role }) => ({ name, role })) }, { id, at: createdAt });

const abstractJson = ({ abstract: { vi, en } }: RecordForm) =>
  vi || en ? JSON.stringify({ ...(vi && { vi }), ...(en && { en }) }) : null;

function without(lines: readonly string[], others: readonly string[]): string[] {
  const left = [...others];
  return lines.filter((line) => {
    const at = left.indexOf(line);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

/** null: chính biểu ghi này đã được nhập từ trước. */
export async function insertRecord(
  tx: Tx,
  form: RecordForm,
  marc: MarcRecord | null,
  batch: { id: string; key: Buffer } | null,
): Promise<string | null> {
  const [row] = await tx.query<{ id: string }>(sql`
    INSERT INTO catalog.instance
      (kind, title, subtitle, language, publisher, published_year, abstract, marc, import_id, import_key)
    VALUES (${form.kind}, ${form.title}, ${form.subtitle}, ${form.language}, ${form.publisher}, ${form.publishedYear},
            ${abstractJson(form)}, ${marc && JSON.stringify(marc)}, ${batch?.id ?? null}, ${batch?.key ?? null})
    ON CONFLICT (tenant_id, import_key) DO NOTHING RETURNING id`);
  if (row) await writeParts(tx, row.id, form, null);
  return row?.id ?? null;
}

/** Chỉ ghi phần đã đổi. Handle, OCLC và các số khác ngoài biểu mẫu được giữ nguyên. */
export async function writeParts(tx: Tx, id: string, form: RecordForm, before: RecordForm | null): Promise<void> {
  const changes: Partial<Record<keyof RecordForm, unknown>> = before
    ? changesBetween(before, form)
    : { contributors: 1, subjects: 1, isbn: 1, issn: 1, doi: 1 };
  if (changes.contributors) {
    const old = await tx.query<{ name: string; authority: string | null }>(sql`
      DELETE FROM catalog.contribution WHERE instance_id = ${id} RETURNING display_name AS name, authority_id AS authority`);
    const authority = new Map(old.map((row) => [row.name, row.authority])); // tên không đổi thì giữ liên kết đã có
    const chosen = [...new Set(form.contributors.flatMap(({ authorityId }) => authorityId ?? []))];
    if (chosen.length) {
      // Tên vừa bị gộp hay xoá: báo để chọn lại, không âm thầm bỏ liên kết. FOR KEY SHARE chờ lần gộp đang chạy xong.
      const found = await tx.query<{ id: string }>(sql`
        SELECT id FROM catalog.authority WHERE id = ANY (${chosen}::uuid[]) AND kind IN ('person','organization') ORDER BY id FOR KEY SHARE`);
      if (found.length < chosen.length) {
        const missing = form.contributors.find(({ authorityId }) => authorityId && !found.some((row) => row.id === authorityId));
        throw invalid({ contributors: `Tên chuẩn đã chọn cho “${missing?.name}” không còn, có thể vừa được gộp. Hãy chọn lại.` });
      }
    }
    if (form.contributors.length) {
      await tx.query(sql`
        INSERT INTO catalog.contribution (instance_id, position, display_name, role, authority_id)
        SELECT ${id}, n, name, role, authority
          FROM unnest(${form.contributors.map(({ name }) => name)}::text[], ${form.contributors.map(({ role }) => role)}::text[],
                      ${form.contributors.map(({ name, authorityId }) => (authorityId === undefined ? authority.get(name) ?? null : authorityId))}::uuid[])
               WITH ORDINALITY AS x(name, role, authority, n)`);
    }
  }
  for (const scheme of ['isbn', 'issn', 'doi'] as const) {
    if (!changes[scheme]) continue;
    if (before) await tx.query(sql`DELETE FROM catalog.identifier WHERE instance_id = ${id} AND scheme = ${scheme}`);
    if (form[scheme].length) {
      await tx.query(sql`
        INSERT INTO catalog.identifier (instance_id, scheme, value) SELECT ${id}, ${scheme}, unnest(${form[scheme]}::text[])`);
    }
  }
  if (changes.subjects) {
    if (before) await tx.query(sql`DELETE FROM catalog.instance_subject WHERE instance_id = ${id}`);
    if (form.subjects.length) {
      // Hai người cùng thêm một đề mục mới thì chỉ tạo một.
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`catalog:${tx.tenantId}:subjects`}, 0))`);
      await tx.query(sql`
        INSERT INTO catalog.authority (kind, label)
        SELECT 'subject', label FROM unnest(${form.subjects}::text[]) label
         WHERE NOT EXISTS (SELECT FROM catalog.authority a WHERE a.kind = 'subject' AND a.label = label.label)`);
      await tx.query(sql`
        INSERT INTO catalog.instance_subject (instance_id, authority_id)
        SELECT DISTINCT ON (label) ${id}::uuid, id FROM catalog.authority
         WHERE kind = 'subject' AND label = ANY (${form.subjects}) ORDER BY label, id`);
    }
  }
}
