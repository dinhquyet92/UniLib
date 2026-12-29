import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../../auth/public.js';
import { Database, type Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { audit, history } from '../audit.js';
import { lockLinked, lockSubjects, touchList } from '../authority-touch.js';
import { type FieldErrors, LIMITS, oneLine } from '../record-form.js';
import { actorOf, invalid } from '../support.js';
import { INVERSE, type RefKind } from './merge-plan.js';

export type AuthorityKind = 'person' | 'organization' | 'subject';
export const AUTHORITY_KINDS: readonly AuthorityKind[] = ['person', 'organization', 'subject'];
export const PAGE_SIZE = 20;
const MAX_VARIANTS = 100;
const MAX_NOTE = 2_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const resourceOf = (id: string) => `authority:${id}`;

interface Input {
  readonly label: string;
  readonly variants: string[];
  readonly uri: string | null;
  readonly note: string | null;
  readonly scopeNote: string | null;
  /** Mã thẻ hoặc mã cán bộ của người trong trường; không trả tên, vì biên mục không có quyền xem hồ sơ bạn đọc. */
  readonly personCode: string | null;
}
interface Loaded extends Input {
  readonly id: string;
  readonly kind: AuthorityKind;
  readonly sameAs: string[];
  readonly source: string;
  /** Mốc sửa cuối, để hai người không ghi đè nhau. null: chưa ai bổ sung gì. */
  readonly updatedAt: string | null;
}

/** Tên dùng chung cả trường, nên chỉ biên mục viên toàn trường hoặc người quản lý tên kiểm soát được sửa. */
function mayEdit(user: Principal): string {
  if (!user.roles.some(({ role, libraryId }) => role === 'authority_manager' || (role === 'cataloger' && libraryId === null))) {
    throw new ForbiddenException('Tên chuẩn dùng chung cho cả trường. Hãy nhờ người phụ trách biên mục toàn trường.');
  }
  return actorOf(user);
}

/** Tên tác giả, đơn vị, đề mục đã kiểm soát (catalog.authority). Xem docs/dac-ta/ill-nhan-authority.md, mục 3.3. */
@Injectable()
export class Authorities {
  constructor(@Inject(Database) private readonly db: Database) {}

  list({ kind, q, page }: { kind: AuthorityKind | null; q: string; page: number }) {
    return this.db.transaction(async (tx) => {
      const patterns = await this.patterns(tx, q);
      if (q && patterns.length === 0) return { page, pageSize: PAGE_SIZE, total: 0, authorities: [] };
      const [count] = await tx.query<{ total: number }>(sql`
        SELECT count(*)::int AS total FROM catalog.authority a
         WHERE (${kind}::text IS NULL OR kind = ${kind}) AND a.id NOT IN (SELECT repository.hidden_headings())
           AND (${q} = '' OR EXISTS (SELECT FROM unnest(a.label || a.variants) n WHERE lower(public.unaccent(n)) LIKE ALL (${patterns})))`);
      const authorities = await tx.query(sql`
        SELECT id, kind, label, variants, uri, person_id IS NOT NULL AS "inSchool",
               (SELECT count(DISTINCT c.instance_id)::int FROM catalog.contribution c WHERE (c.tenant_id, c.authority_id) = (a.tenant_id, a.id))
             + (SELECT count(*)::int FROM catalog.instance_subject s WHERE (s.tenant_id, s.authority_id) = (a.tenant_id, a.id)) AS records
          FROM catalog.authority a
         WHERE (${kind}::text IS NULL OR kind = ${kind}) AND a.id NOT IN (SELECT repository.hidden_headings())
           AND (${q} = '' OR EXISTS (SELECT FROM unnest(a.label || a.variants) n WHERE lower(public.unaccent(n)) LIKE ALL (${patterns})))
         ORDER BY catalog.title_key(label) COLLATE "C", id LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`);
      return { page, pageSize: PAGE_SIZE, total: count?.total ?? 0, authorities };
    });
  }

  /** Gợi ý khi đang gõ. exact: trùng cả tên chuẩn hoặc một tên khác, không kể dấu và chữ hoa; vẫn phải do người chọn. */
  search(kinds: readonly AuthorityKind[], q: string) {
    return this.db.transaction(async (tx) => {
      const patterns = await this.patterns(tx, q);
      if (!patterns.length) return [];
      return tx.query(sql`
        SELECT id, kind, label, variants, uri, exact FROM (
          SELECT id, kind, label, variants, uri,
                 EXISTS (SELECT FROM unnest(label || variants) n WHERE catalog.title_key(n) = catalog.title_key(${q})) AS exact
            FROM catalog.authority a
           WHERE kind = ANY (${kinds}::text[]) AND a.id NOT IN (SELECT repository.hidden_headings())
             AND EXISTS (SELECT FROM unnest(label || variants) n WHERE lower(public.unaccent(n)) LIKE ALL (${patterns}))) x
         ORDER BY exact DESC, length(label), label, id LIMIT 10`);
    });
  }

  /** Các nhóm có tên giống nhau khi bỏ dấu, dấu câu, chữ hoa. Chỉ là nghi ngờ: hai người trùng tên cũng vào đây. */
  duplicates(kind: AuthorityKind) {
    return this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT set_config('statement_timeout', '10000', true)`);
      const groups = await tx.query(sql`
        WITH named AS MATERIALIZED (SELECT id, label, uri, tenant_id, catalog.title_key(label) AS key FROM catalog.authority a
                                          WHERE kind = ${kind} AND a.id NOT IN (SELECT repository.hidden_headings())),
        same AS (SELECT key FROM named WHERE key <> '' GROUP BY key HAVING count(*) > 1 ORDER BY count(*) DESC, key LIMIT 51)
        SELECT key, jsonb_agg(jsonb_build_object('id', id, 'label', label, 'uri', uri, 'records',
                 (SELECT count(DISTINCT c.instance_id) FROM catalog.contribution c WHERE (c.tenant_id, c.authority_id) = (n.tenant_id, n.id))
               + (SELECT count(*) FROM catalog.instance_subject s WHERE (s.tenant_id, s.authority_id) = (n.tenant_id, n.id))) ORDER BY id) AS authorities
          FROM named n JOIN same USING (key) GROUP BY key ORDER BY count(*) DESC, key`);
      return { groups: groups.slice(0, 50), more: groups.length > 50 };
    });
  }

  get(id: string) {
    return this.db.transaction((tx) => this.view(tx, id));
  }

  history(id: string) {
    return this.db.transaction(async (tx) => {
      await this.load(tx, id);
      return history(tx, resourceOf(id), 100);
    });
  }

  records(id: string, page: number) {
    return this.db.transaction(async (tx) => {
      await this.load(tx, id);
      const rows = await tx.query(sql`
        SELECT i.id, i.title, i.published_year AS "publishedYear", i.visibility,
               ARRAY(SELECT display_name FROM catalog.contribution c
                      WHERE (c.tenant_id, c.instance_id, c.authority_id) = (i.tenant_id, i.id, ${id}::uuid) ORDER BY position) AS names
          FROM catalog.instance i
         WHERE id IN (SELECT instance_id FROM catalog.contribution WHERE authority_id = ${id}
                      UNION SELECT instance_id FROM catalog.instance_subject WHERE authority_id = ${id})
           AND i.id NOT IN (SELECT repository.hidden_instances())
         ORDER BY id DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`);
      return { page, records: rows.slice(0, PAGE_SIZE), more: rows.length > PAGE_SIZE };
    });
  }

  create(body: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    const kind = body.kind as AuthorityKind;
    const input = parse(body, AUTHORITY_KINDS.includes(kind) ? {} : { kind: 'Hãy chọn loại' });
    return this.db.transaction(async (tx) => {
      if (kind === 'subject') await lockSubjects(tx);
      const personId = await this.check(tx, kind, input, null, body.acceptDuplicates === true ? 'accepted' : 'ask');
      const [row] = await uniqueUri(() => tx.query<{ id: string }>(sql`
        INSERT INTO catalog.authority (kind, label, variants, uri, person_id)
        VALUES (${kind}, ${input.label}, ${input.variants}, ${input.uri}, ${personId}) RETURNING id`));
      await this.extend(tx, row!.id, input, actor);
      await audit(tx, actor, 'catalog.authority.create', resourceOf(row!.id), { kind, label: input.label });
      return this.view(tx, row!.id);
    });
  }

  update(id: string, body: Record<string, unknown>, user: Principal) {
    const actor = mayEdit(user);
    const parsed = parse(body);
    return this.db.transaction(async (tx) => {
      const { kind } = await this.load(tx, id);
      const linked = await lockLinked(tx, [id]); // trigger trên authority cũng ghi vào các biểu ghi này
      if (kind === 'subject') await lockSubjects(tx);
      await tx.query(sql`SELECT 1 FROM catalog.authority WHERE id = ${id} FOR NO KEY UPDATE`);
      const before = await this.load(tx, id);
      if ((body.updatedAt ?? null) !== before.updatedAt) {
        throw new ConflictException({ code: 'conflict', message: 'Người khác vừa sửa tên chuẩn này. Hãy tải lại trang.', current: await this.view(tx, id) });
      }
      // Nối với người không có mã: biểu mẫu nhận chuỗi rỗng, gửi lại chuỗi rỗng thì giữ nguyên.
      const keepPerson = before.personCode === '' && body.personCode === '';
      const input = { ...parsed, personCode: keepPerson ? '' : parsed.personCode };
      const changes = Object.fromEntries((Object.keys(input) as (keyof Input)[])
        .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(input[key])).map((key) => [key, { from: before[key], to: input[key] }]));
      if (Object.keys(changes).length === 0) return this.view(tx, id);
      const personId = await this.check(tx, kind, parsed, id, !changes.label ? 'same' : body.acceptDuplicates === true ? 'accepted' : 'ask');
      if (changes.label || changes.variants) await touchList(tx, linked);
      if (changes.label || changes.variants || changes.uri || changes.personCode) {
        await uniqueUri(() => tx.query(sql`
          UPDATE catalog.authority SET label = ${input.label}, variants = ${input.variants}, uri = ${input.uri},
                 person_id = CASE WHEN ${keepPerson}::boolean THEN person_id ELSE ${personId}::uuid END
           WHERE id = ${id}`));
      }
      await this.extend(tx, id, input, actor);
      await audit(tx, actor, 'catalog.authority.update', resourceOf(id), { changes });
      return this.view(tx, id);
    });
  }

  /** Chỉ xoá tên chưa tài liệu nào dùng. Còn dùng thì gộp, vì gộp hoàn tác được. */
  remove(id: string, user: Principal) {
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ label: string; kind: string }>(sql`SELECT label, kind FROM catalog.authority WHERE id = ${id} FOR UPDATE`);
      if (!row) throw new NotFoundException();
      const [use] = await tx.query<{ records: boolean; merges: boolean }>(sql`
        SELECT EXISTS (SELECT FROM catalog.contribution WHERE authority_id = ${id})
            OR EXISTS (SELECT FROM catalog.instance_subject WHERE authority_id = ${id}) AS records,
               EXISTS (SELECT FROM catalog.authority_merge WHERE into_id = ${id} AND state = 'applied' AND merged_at > now() - interval '30 days') AS merges`);
      if (use?.records) throw new ConflictException({ code: 'in_use', message: 'Còn tài liệu dùng tên này nên không xoá được. Hãy gộp vào tên đúng.' });
      if (use?.merges) throw new ConflictException({ code: 'in_use', message: 'Vừa có tên khác gộp vào đây và còn hoàn tác được, nên chưa xoá được.' });
      await tx.query(sql`DELETE FROM catalog.authority WHERE id = ${id}`);
      await audit(tx, actor, 'catalog.authority.delete', resourceOf(id), row);
      return { ok: true };
    });
  }

  /** Đặt quan hệ hai chiều; đã có quan hệ khác giữa hai tên thì thay. kind: tên kia là gì của tên này. */
  link(id: string, body: Record<string, unknown>, user: Principal) {
    const actor = mayEdit(user);
    const kind = body.kind as RefKind;
    const to = body.toId;
    const errors: FieldErrors = {};
    if (!Object.hasOwn(INVERSE, String(kind))) errors.kind = 'Hãy chọn quan hệ';
    if (typeof to !== 'string' || !UUID.test(to)) errors.toId = 'Hãy chọn tên cần nối';
    else if (to.toLowerCase() === id.toLowerCase()) errors.toId = 'Không nối một tên với chính nó';
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      const both = await tx.query<{ id: string; kind: string }>(sql`
        SELECT id, kind FROM catalog.authority WHERE id = ANY (${[id, to]}::uuid[]) ORDER BY id FOR KEY SHARE`);
      if (!both.some((row) => row.id === id.toLowerCase())) throw new NotFoundException();
      if (both.length < 2) throw invalid({ toId: 'Tên này không còn, hãy tìm lại' });
      const subjects = both.filter((row) => row.kind === 'subject').length;
      if (subjects === 1) throw invalid({ toId: 'Đề mục chỉ nối được với đề mục' });
      if (kind !== 'see_also' && subjects !== 2) throw invalid({ kind: 'Rộng hơn, hẹp hơn chỉ dùng cho đề mục' });
      await tx.query(sql`
        INSERT INTO catalog.authority_ref (from_id, to_id, kind) VALUES (${id}, ${to}, ${kind}), (${to}, ${id}, ${INVERSE[kind]})
        ON CONFLICT (tenant_id, from_id, to_id) DO UPDATE SET kind = EXCLUDED.kind`);
      await audit(tx, actor, 'catalog.authority.link', resourceOf(id), { toId: to, kind });
      return this.view(tx, id);
    });
  }

  unlink(id: string, toId: string, user: Principal) {
    const actor = mayEdit(user);
    return this.db.transaction(async (tx) => {
      const gone = await tx.query(sql`
        DELETE FROM catalog.authority_ref WHERE (from_id, to_id) IN ((${id}::uuid, ${toId}::uuid), (${toId}::uuid, ${id}::uuid)) RETURNING kind`);
      if (gone.length === 0) throw new NotFoundException();
      await audit(tx, actor, 'catalog.authority.unlink', resourceOf(id), { toId });
      return this.view(tx, id);
    });
  }

  private async patterns(tx: Tx, q: string): Promise<string[]> {
    const [row] = await tx.query<{ key: string }>(sql`SELECT catalog.title_key(${q}) AS key`);
    return (row?.key ?? '').split(' ').filter(Boolean).map((word) => `%${word}%`);
  }

  private async load(tx: Tx, id: string): Promise<Loaded> {
    const [row] = await tx.query<Loaded & Record<string, unknown>>(sql`
      SELECT a.id, a.kind, a.label, a.variants, a.uri, coalesce(e.source, 'local') AS source, coalesce(e.same_as, '{}') AS "sameAs",
             e.note, e.scope_note AS "scopeNote", e.updated_at::text AS "updatedAt",
             (SELECT coalesce(p.external_id, '') FROM iam.person p WHERE (p.tenant_id, p.id) = (a.tenant_id, a.person_id)) AS "personCode"
        FROM catalog.authority a LEFT JOIN catalog.authority_ext e ON (e.tenant_id, e.authority_id) = (a.tenant_id, a.id)
       WHERE a.id = ${id} AND a.id NOT IN (SELECT repository.hidden_headings())`);
    if (!row) throw new NotFoundException();
    return row;
  }

  private async view(tx: Tx, id: string) {
    const record = await this.load(tx, id);
    const refs = await tx.query(sql`
      SELECT a.id, a.kind AS "authorityKind", a.label, r.kind FROM catalog.authority_ref r
        JOIN catalog.authority a ON (a.tenant_id, a.id) = (r.tenant_id, r.to_id) WHERE r.from_id = ${id} ORDER BY r.kind, a.label, a.id`);
    const [count] = await tx.query<{ records: number }>(sql`
      SELECT count(*)::int AS records FROM (SELECT instance_id FROM catalog.contribution WHERE authority_id = ${id}
                                            UNION SELECT instance_id FROM catalog.instance_subject WHERE authority_id = ${id}) x`);
    return { ...record, refs, records: count?.records ?? 0 };
  }

  /**
   * Trùng uri, trùng đề mục là lỗi; người hay đơn vị trùng tên thì hỏi lại. label: 'same' là tên không đổi nên không xét.
   * Trả mã người trong trường.
   */
  private async check(tx: Tx, kind: AuthorityKind, input: Input, except: string | null, label: 'same' | 'ask' | 'accepted'): Promise<string | null> {
    if (input.uri) {
      const [holder] = await tx.query(sql`
        SELECT a.id, a.label FROM catalog.authority a LEFT JOIN catalog.authority_ext e ON (e.tenant_id, e.authority_id) = (a.tenant_id, a.id)
         WHERE (a.uri = ${input.uri} OR ${input.uri} = ANY (e.same_as)) AND a.id IS DISTINCT FROM ${except}::uuid LIMIT 1`);
      if (holder) throw uriTaken(holder);
    }
    if (label === 'ask' || (label === 'accepted' && kind === 'subject')) {
      const existing = await tx.query(sql`
        SELECT id, label, variants, uri FROM catalog.authority
         WHERE kind = ${kind} AND id IS DISTINCT FROM ${except}::uuid
           AND CASE WHEN kind = 'subject' THEN label = ${input.label} ELSE catalog.title_key(label) = catalog.title_key(${input.label}) END
         ORDER BY id LIMIT 10`);
      if (existing.length) {
        throw new ConflictException({
          code: 'duplicate', existing, message: kind === 'subject' ? 'Đã có đề mục này. Hai đề mục cùng nghĩa thì hãy gộp.' : 'Đã có tên giống vậy. Có phải cùng một người hay đơn vị không?',
        });
      }
    }
    if (input.personCode === null) return null;
    if (kind !== 'person') throw invalid({ personCode: 'Chỉ tác giả là người mới nối được với người trong trường' });
    const [person] = await tx.query<{ id: string }>(sql`SELECT id FROM iam.person WHERE external_id = ${input.personCode}`);
    if (!person) throw invalid({ personCode: 'Không có ai trong trường mang mã này' });
    return person.id;
  }

  private async extend(tx: Tx, id: string, { note, scopeNote }: Input, actor: string): Promise<void> {
    await tx.query(sql`
      INSERT INTO catalog.authority_ext AS e (authority_id, note, scope_note, updated_by) VALUES (${id}, ${note}, ${scopeNote}, ${actor})
      ON CONFLICT (tenant_id, authority_id) DO UPDATE
        SET note = EXCLUDED.note, scope_note = EXCLUDED.scope_note, updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()`);
  }
}

export const uriTaken = (holder: object | null) => new ConflictException({
  code: 'uri_taken', holder, message: holder && 'label' in holder ? `“${String(holder.label)}” đang giữ địa chỉ định danh này` : 'Tên khác đang giữ địa chỉ định danh này',
});

/** Hai người cùng khai một uri trong cùng lúc: ràng buộc của CSDL chặn người sau. */
export async function uniqueUri<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw uriTaken(null);
    throw error;
  }
}

function parse(body: Record<string, unknown>, errors: FieldErrors = {}): Input {
  const text = (name: string, max: number, clean = oneLine): string | null => {
    const value = body[name];
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || value.includes('\u0000') || /\p{Surrogate}/u.test(value)) {
      errors[name] = 'Nội dung không hợp lệ';
      return null;
    }
    const result = clean(value);
    if (result.length > max) errors[name] = `Dài quá ${max.toLocaleString('vi')} ký tự`;
    return result || null;
  };
  const block = (value: string) => value.normalize('NFC').replaceAll('\r\n', '\n').trim();
  const label = text('label', LIMITS.name);
  if (!label) errors.label ??= 'Hãy nhập tên chuẩn';
  const raw = body.variants ?? [];
  let variants: string[] = [];
  if (!Array.isArray(raw) || raw.length > MAX_VARIANTS || raw.some((name) => typeof name !== 'string' || name.includes('\u0000') || /\p{Surrogate}/u.test(name) || name.length > LIMITS.name)) {
    errors.variants = `Tối đa ${MAX_VARIANTS} tên khác, mỗi tên không quá ${LIMITS.name} ký tự`;
  } else variants = [...new Set((raw as string[]).map(oneLine))].filter((name) => name && name !== label);
  const uri = text('uri', 500);
  if (uri && !errors.uri && !isWebAddress(uri)) errors.uri = 'Ghi cả địa chỉ, ví dụ https://orcid.org/0000-0002-1825-0097';
  const input = {
    label: label ?? '', variants, uri, note: text('note', MAX_NOTE, block), scopeNote: text('scopeNote', MAX_NOTE, block), personCode: text('personCode', 100),
  };
  if (Object.keys(errors).length) throw invalid(errors);
  return input;
}

function isWebAddress(value: string): boolean {
  if (/\s/.test(value)) return false;
  try {
    const { protocol, username, password } = new URL(value);
    return /^https?:$/.test(protocol) && !username && !password;
  } catch {
    return false;
  }
}
