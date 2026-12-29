import { createHmac, timingSafeEqual } from 'node:crypto';
import { ConflictException, HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../../auth/public.js';
import { loadConfig } from '../../../config.js';
import { Database, type Tx } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { audit } from '../audit.js';
import { lockLinked, lockSubjects, touchList } from '../authority-touch.js';
import { actorOf, invalid } from '../support.js';
import { type AuthorityKind, PAGE_SIZE, resourceOf, uniqueUri, uriTaken } from './authority.service.js';
import { type Added, additions, INVERSE, type OtherMerge, refOf, release, type Snapshot } from './merge-plan.js';

export const MAX_LINKS = 5_000;
export const UNDO_DAYS = 30;
const SAMPLES = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Counts {
  /** Dòng người tham gia và dòng đề mục đang trỏ tới biểu ghi sẽ mất. */
  readonly contributions: number;
  readonly subjects: number;
  /** Tài liệu đã có sẵn đề mục đích: chỉ mất đề mục trùng. */
  readonly alreadyLinked: number;
  readonly instances: number;
  readonly publicInstances: number;
}
interface Pair { readonly from: Snapshot; readonly into: Snapshot; readonly counts: Counts; readonly fingerprint: string }

const refuse = (code: string, message: string) => new ConflictException({ code, message });
const stale = () => refuse('stale_preview', 'Dữ liệu đã đổi so với bản xem trước. Chưa gộp gì, hãy xem trước lại.');

/**
 * Gộp tên tác giả, đề mục (docs/dac-ta/ill-nhan-authority.md, mục 3.3.3). Không đổi tên ghi trên tài liệu (display_name).
 * Mọi thay đổi trong một giao dịch, có vết đủ để hoàn tác trong 30 ngày.
 */
@Injectable()
export class AuthorityMerges {
  constructor(@Inject(Database) private readonly db: Database) {}

  /** Không ghi gì. */
  preview(body: Record<string, unknown>) {
    const { fromId, intoId } = pairOf(body);
    return this.db.transaction(async (tx) => {
      const pair = await this.read(tx, fromId, intoId);
      if (!pair) throw new NotFoundException();
      this.assertMergeable(pair);
      const { from, into, counts } = pair;
      const samples = await tx.query(sql`
        SELECT id, title, visibility FROM catalog.instance i
         WHERE i.id NOT IN (SELECT repository.hidden_instances()) AND id IN (SELECT instance_id FROM catalog.contribution WHERE authority_id = ${fromId}
                      UNION SELECT instance_id FROM catalog.instance_subject WHERE authority_id = ${fromId})
         ORDER BY visibility = 'public' DESC, id DESC LIMIT ${SAMPLES}`);
      const { variants, sameAs } = additions(from, into);
      return {
        from: brief(from), into: brief(into), counts, samples, gains: { variants, sameAs }, effects: effectsOf(pair),
        undoDays: UNDO_DAYS, previewToken: this.sign(tx.tenantId, pair),
      };
    });
  }

  apply(body: Record<string, unknown>, user: Principal) {
    const { fromId, intoId } = pairOf(body);
    const token = body.previewToken;
    if (typeof token !== 'string') throw invalid({ previewToken: 'Hãy xem trước rồi mới gộp' });
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      await this.lockMerges(tx);
      // Khoá trước mọi biểu ghi sẽ bị chạm, kể cả của tên đích (trigger lập chỉ mục cũng ghi vào chúng).
      await lockLinked(tx, [fromId, intoId]);
      // Chỉ với đề mục: người biên mục nối tác giả trước rồi mới xin khoá này, giữ nó khi gộp tác giả thì hai bên khoá chéo.
      const [{ kind } = {}] = await tx.query<{ kind: string }>(sql`SELECT kind FROM catalog.authority WHERE id = ${fromId}`);
      if (kind === 'subject') await lockSubjects(tx);
      await tx.query(sql`SELECT 1 FROM catalog.authority WHERE id = ${fromId} FOR UPDATE`); // từ đây không ai nối thêm vào from
      await tx.query(sql`SELECT 1 FROM catalog.authority WHERE id = ${intoId} FOR NO KEY UPDATE`);
      const pair = await this.read(tx, fromId, intoId);
      if (!pair) throw stale(); // người khác vừa gộp hoặc xoá một trong hai
      this.assertMergeable(pair);
      if (!equal(token, this.sign(tx.tenantId, pair))) throw stale();

      const { from, into, counts } = pair;
      const added = additions(from, into);
      const [merge] = await tx.query<{ id: string }>(sql`
        INSERT INTO catalog.authority_merge (kind, from_id, into_id, from_snapshot, into_variants_before, added, counts, merged_by, merged_at)
        VALUES (${from.authority.kind}, ${fromId}, ${intoId}, ${JSON.stringify(from)}, ${into.authority.variants}, ${JSON.stringify(added)},
                ${JSON.stringify(counts)}, ${actor}, clock_timestamp()) RETURNING id`); // không dùng now(): giao dịch có thể đã chờ khoá lâu
      const mergeId = merge!.id;
      const links = await tx.query<{ instanceId: string }>(sql`
        INSERT INTO catalog.authority_merge_link (merge_id, relation, instance_id, position, display_name, was_linked_to_into)
        SELECT ${mergeId}::uuid, 'contribution', instance_id, position, display_name, false FROM catalog.contribution WHERE authority_id = ${fromId}
        UNION ALL
        SELECT ${mergeId}::uuid, 'subject', s.instance_id, 0, NULL,
               EXISTS (SELECT FROM catalog.instance_subject t WHERE (t.tenant_id, t.instance_id, t.authority_id) = (s.tenant_id, s.instance_id, ${intoId}::uuid))
          FROM catalog.instance_subject s WHERE s.authority_id = ${fromId}
        RETURNING instance_id AS "instanceId"`);

      await tx.query(sql`UPDATE catalog.contribution SET authority_id = ${intoId} WHERE authority_id = ${fromId}`);
      await tx.query(sql`
        INSERT INTO catalog.instance_subject (instance_id, authority_id)
        SELECT instance_id, ${intoId}::uuid FROM catalog.instance_subject WHERE authority_id = ${fromId} ORDER BY instance_id
        ON CONFLICT DO NOTHING`);
      await tx.query(sql`DELETE FROM catalog.instance_subject WHERE authority_id = ${fromId}`);
      await tx.query(sql`DELETE FROM catalog.authority WHERE id = ${fromId}`); // phần mở rộng và tham chiếu đi theo, đã nằm trong bản chụp

      await tx.query(sql`
        UPDATE catalog.authority SET variants = variants || ${added.variants}::text[], person_id = coalesce(person_id, ${added.person[0] ?? null}::uuid)
         WHERE id = ${intoId}`);
      await tx.query(sql`
        INSERT INTO catalog.authority_ext AS e (authority_id, same_as, updated_by) VALUES (${intoId}, ${added.sameAs}, ${actor})
        ON CONFLICT (tenant_id, authority_id) DO UPDATE
          SET same_as = e.same_as || EXCLUDED.same_as, updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()`);
      await this.addRefs(tx, intoId, added.refs);

      await touchList(tx, [...new Set(links.map(({ instanceId }) => instanceId))]);
      const names = { from: { id: fromId, label: from.authority.label }, into: { id: intoId, label: into.authority.label } };
      await audit(tx, actor, 'catalog.authority.merge', resourceOf(intoId), { mergeId, ...names, counts });
      return { mergeId, counts };
    });
  }

  list(page: number) {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query(sql`
        SELECT m.id, m.kind, m.from_id AS "fromId", m.from_snapshot #>> '{authority,label}' AS "fromLabel", m.into_id AS "intoId", a.label AS "intoLabel",
               m.state, m.counts, m.merged_at AS "mergedAt", p.full_name AS "mergedBy", m.undone_at AS "undoneAt", u.full_name AS "undoneBy",
               m.state = 'applied' AND a.id IS NOT NULL AND m.merged_at > now() - make_interval(days => ${UNDO_DAYS}) AS undoable
          FROM catalog.authority_merge m
          JOIN iam.person p ON (p.tenant_id, p.id) = (m.tenant_id, m.merged_by)
          LEFT JOIN iam.person u ON (u.tenant_id, u.id) = (m.tenant_id, m.undone_by)
          LEFT JOIN catalog.authority a ON (a.tenant_id, a.id) = (m.tenant_id, m.into_id)
         ORDER BY m.merged_at DESC, m.id DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}`);
      return { page, merges: rows.slice(0, PAGE_SIZE), more: rows.length > PAGE_SIZE };
    });
  }

  /** Dựng lại tên đã gộp và trả những liên kết chưa ai sửa. Liên kết đã sửa tay từ sau lúc gộp thì để nguyên và đếm vào skipped. */
  undo(id: string, user: Principal) {
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      await this.lockMerges(tx);
      const [merge] = await tx.query<{ kind: string; intoId: string; from: Snapshot; added: Added; counts: Counts; state: string; late: boolean; mergedAt: string }>(sql`
        SELECT kind, into_id AS "intoId", from_snapshot AS "from", added, counts, state, merged_at::text AS "mergedAt",
               merged_at <= now() - make_interval(days => ${UNDO_DAYS}) AS late
          FROM catalog.authority_merge WHERE id = ${id} FOR UPDATE`);
      if (!merge) throw new NotFoundException();
      const { intoId, from, added, counts } = merge;
      if (merge.state !== 'applied') throw refuse('already_undone', 'Lần gộp này đã được hoàn tác rồi.');
      if (merge.late) throw refuse('too_late', `Chỉ hoàn tác được trong ${UNDO_DAYS} ngày sau khi gộp.`);

      await lockLinked(tx, [intoId], id);
      if (merge.kind === 'subject') await lockSubjects(tx);
      const [target] = await tx.query(sql`SELECT 1 FROM catalog.authority WHERE id = ${intoId} FOR NO KEY UPDATE`);
      if (!target) {
        const [next] = await tx.query<{ label: string | null }>(sql`
          SELECT a.label FROM catalog.authority_merge m LEFT JOIN catalog.authority a ON (a.tenant_id, a.id) = (m.tenant_id, m.into_id)
           WHERE m.from_id = ${intoId} AND m.state = 'applied'`);
        if (next) throw refuse('merged_again', `Tên nhận đã được gộp tiếp vào “${next.label ?? 'tên khác'}”. Hãy hoàn tác lần gộp sau trước.`);
        throw refuse('into_missing', 'Tên nhận đã bị xoá nên không hoàn tác được.');
      }
      if (from.authority.uri) {
        // same_as của chính tên nhận giữ uri này là do lần gộp đang được hoàn tác.
        const [holder] = await tx.query(sql`SELECT id, label FROM catalog.authority WHERE uri = ${from.authority.uri}`);
        if (holder) throw uriTaken(holder);
      }

      await this.restore(tx, from);
      const people = await tx.query<{ instanceId: string }>(sql`
        UPDATE catalog.contribution c SET authority_id = ${from.authority.id}
          FROM catalog.authority_merge_link l
         WHERE l.merge_id = ${id} AND l.relation = 'contribution' AND c.authority_id = ${intoId}
           AND (c.tenant_id, c.instance_id, c.position, c.display_name) = (l.tenant_id, l.instance_id, l.position, l.display_name)
        RETURNING c.instance_id AS "instanceId"`);
      const subjects = await this.returnSubjects(tx, id, from.authority.id, intoId, merge.mergedAt);

      const others = await tx.query<OtherMerge & Record<string, unknown>>(sql`
        SELECT id, from_snapshot AS "from", added FROM catalog.authority_merge
         WHERE into_id = ${intoId} AND state = 'applied' AND id <> ${id} ORDER BY merged_at, id`);
      const { remove, heirs } = release(added, others, intoId);
      for (const [heirId, next] of heirs) {
        await tx.query(sql`UPDATE catalog.authority_merge SET added = ${JSON.stringify(next)} WHERE id = ${heirId}`);
      }
      await this.takeBack(tx, intoId, remove, actor);

      const touched = [...new Set([...people.map(({ instanceId }) => instanceId), ...subjects])];
      await touchList(tx, touched);
      await tx.query(sql`UPDATE catalog.authority_merge SET state = 'undone', undone_by = ${actor}, undone_at = now() WHERE id = ${id}`);
      const result = {
        authorityId: from.authority.id, restored: people.length + subjects.length,
        skipped: counts.contributions + counts.subjects - people.length - subjects.length,
      };
      await audit(tx, actor, 'catalog.authority.merge_undo', resourceOf(intoId), { mergeId: id, from: { id: from.authority.id, label: from.authority.label }, ...result });
      return result;
    });
  }

  /** Mỗi trường chỉ một lần gộp hay hoàn tác chạy một lúc. */
  private lockMerges(tx: Tx) {
    return tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`catalog:${tx.tenantId}:authority-merge`}, 0))`);
  }

  private async snapshot(tx: Tx, id: string): Promise<Snapshot | null> {
    const [row] = await tx.query<Snapshot & Record<string, unknown>>(sql`
      SELECT to_jsonb(a) - 'tenant_id' AS authority,
             (SELECT to_jsonb(e) - 'tenant_id' FROM catalog.authority_ext e WHERE (e.tenant_id, e.authority_id) = (a.tenant_id, a.id)) AS ext,
             coalesce((SELECT jsonb_agg(jsonb_build_object('to', r.to_id, 'kind', r.kind) ORDER BY r.to_id)
                FROM catalog.authority_ref r WHERE (r.tenant_id, r.from_id) = (a.tenant_id, a.id)), '[]') AS refs
        FROM catalog.authority a WHERE a.id = ${id}`);
    return row ?? null;
  }

  /** Hai biểu ghi và mọi liên kết của from, kèm dấu vân tay để biết từ lúc xem trước có gì đổi. */
  private async read(tx: Tx, fromId: string, intoId: string): Promise<Pair | null> {
    // Với 5.000 liên kết, truy vấn gom dấu vân tay chạy quá 10 giây mặc định trên máy chậm (CI); chỉ nới trong giao dịch này.
    await tx.query(sql`SELECT set_config('statement_timeout', '60000', true)`);
    const from = await this.snapshot(tx, fromId);
    const into = await this.snapshot(tx, intoId);
    if (!from || !into) return null;
    const [row] = await tx.query<Counts & { links: string } & Record<string, unknown>>(sql`
      WITH linked AS (
        SELECT 'c' AS relation, instance_id, position, display_name, false AS already FROM catalog.contribution WHERE authority_id = ${fromId}
        UNION ALL
        SELECT 's', s.instance_id, 0, NULL,
               EXISTS (SELECT FROM catalog.instance_subject t WHERE (t.tenant_id, t.instance_id, t.authority_id) = (s.tenant_id, s.instance_id, ${intoId}::uuid))
          FROM catalog.instance_subject s WHERE s.authority_id = ${fromId})
      SELECT count(*) FILTER (WHERE relation = 'c')::int AS contributions, count(*) FILTER (WHERE relation = 's')::int AS subjects,
             count(*) FILTER (WHERE already)::int AS "alreadyLinked", count(DISTINCT instance_id)::int AS instances,
             count(DISTINCT instance_id) FILTER (WHERE i.visibility = 'public')::int AS "publicInstances",
             md5(coalesce(string_agg(jsonb_build_array(relation, instance_id, position, display_name, already, i.visibility)::text, ','
                                     ORDER BY relation, instance_id, position), '')) AS links
        FROM linked JOIN catalog.instance i ON i.id = linked.instance_id`);
    const { links, ...counts } = row!;
    return { from, into, counts, fingerprint: JSON.stringify([from, into, counts, links]) };
  }

  private assertMergeable({ from, into, counts }: Pair): void {
    if (from.authority.kind !== into.authority.kind) throw invalid({ intoId: 'Chỉ gộp được hai tên cùng loại' });
    const [one, two] = [from.authority.person_id, into.authority.person_id];
    if (one && two && one !== two) {
      throw refuse('person_conflict', 'Hai tên này đang nối với hai người khác nhau trong trường, nên không gộp được. Sửa liên kết sai trước.');
    }
    const links = counts.contributions + counts.subjects;
    if (links > MAX_LINKS) {
      throw new HttpException({
        code: 'too_many_links', links, limit: MAX_LINKS,
        message: `Có ${links.toLocaleString('vi')} liên kết, mỗi lần gộp tối đa ${MAX_LINKS.toLocaleString('vi')}. Hãy chuyển bớt tài liệu sang tên đích, hoặc gộp theo chiều ngược lại.`,
      }, 422);
    }
  }

  private sign(tenantId: string, { from, into, fingerprint }: Pair): string {
    const { rateLimitSalt } = loadConfig();
    return createHmac('sha256', `authority-merge:${rateLimitSalt}:${tenantId}`)
      .update(JSON.stringify([from.authority.id, into.authority.id, fingerprint])).digest('base64url');
  }

  private async restore(tx: Tx, { authority, ext, refs }: Snapshot): Promise<void> {
    await uniqueUri(() => tx.query(sql`
      INSERT INTO catalog.authority (id, kind, label, variants, uri, person_id)
      SELECT id, kind, label, variants, uri, person_id FROM jsonb_populate_record(NULL::catalog.authority, ${JSON.stringify(authority)}::jsonb)`));
    if (ext) {
      await tx.query(sql`
        INSERT INTO catalog.authority_ext (authority_id, source, source_ref, same_as, note, scope_note, marc, updated_at, updated_by)
        SELECT authority_id, source, source_ref, same_as, note, scope_note, marc, updated_at, updated_by
          FROM jsonb_populate_record(NULL::catalog.authority_ext, ${JSON.stringify(ext)}::jsonb)`);
    }
    await this.addRefs(tx, authority.id, refs.map(({ to, kind }) => `${kind}:${to}`));
  }

  /** Tham chiếu tới tên đã bị xoá thì bỏ qua. */
  private async addRefs(tx: Tx, id: string, keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    const refs = keys.map(refOf);
    await tx.query(sql`
      INSERT INTO catalog.authority_ref (from_id, to_id, kind)
      SELECT x.from_id, x.to_id, x.kind
        FROM unnest(${[...refs.map(() => id), ...refs.map(({ to }) => to)]}::uuid[], ${[...refs.map(({ to }) => to), ...refs.map(() => id)]}::uuid[],
                    ${[...refs.map(({ kind }) => kind), ...refs.map(({ kind }) => INVERSE[kind])]}::text[]) AS x(from_id, to_id, kind)
       WHERE EXISTS (SELECT FROM catalog.authority a WHERE a.id = x.from_id) AND EXISTS (SELECT FROM catalog.authority a WHERE a.id = x.to_id)
      ON CONFLICT DO NOTHING`);
  }

  /** Trả lại đề mục from cho những biểu ghi còn đề mục into; gỡ into ở chỗ nó chỉ có mặt vì lần gộp này. */
  private async returnSubjects(tx: Tx, mergeId: string, fromId: string, intoId: string, mergedAt: string): Promise<string[]> {
    const rows = await tx.query<{ instanceId: string; drop: boolean }>(sql`
      SELECT l.instance_id AS "instanceId", NOT l.was_linked_to_into AS drop FROM catalog.authority_merge_link l
       WHERE l.merge_id = ${mergeId} AND l.relation = 'subject'
         AND EXISTS (SELECT FROM catalog.instance_subject s WHERE (s.tenant_id, s.instance_id, s.authority_id) = (l.tenant_id, l.instance_id, ${intoId}::uuid))
       ORDER BY l.instance_id`);
    const ids = rows.map(({ instanceId }) => instanceId);
    await tx.query(sql`
      INSERT INTO catalog.instance_subject (instance_id, authority_id) SELECT unnest(${ids}::uuid[]), ${fromId}::uuid ON CONFLICT DO NOTHING`);
    // Một đề mục khác gộp vào sau cũng cần into ở biểu ghi này: into ở lại, và từ đây là phần của lần gộp đó.
    const kept = await tx.query<{ instanceId: string }>(sql`
      UPDATE catalog.authority_merge_link l SET was_linked_to_into = false
        FROM (SELECT DISTINCT ON (o.instance_id) o.instance_id, o.merge_id
                FROM catalog.authority_merge_link o JOIN catalog.authority_merge m ON (m.tenant_id, m.id) = (o.tenant_id, o.merge_id)
               WHERE m.into_id = ${intoId} AND m.state = 'applied' AND m.id <> ${mergeId} AND m.merged_at >= ${mergedAt}::timestamptz
                 AND o.relation = 'subject' AND o.was_linked_to_into
                 AND o.instance_id = ANY (${rows.filter(({ drop }) => drop).map(({ instanceId }) => instanceId)}::uuid[])
               ORDER BY o.instance_id, m.merged_at, m.id) heir
       WHERE l.merge_id = heir.merge_id AND l.instance_id = heir.instance_id AND l.relation = 'subject'
      RETURNING l.instance_id AS "instanceId"`);
    const stays = new Set(kept.map(({ instanceId }) => instanceId));
    await tx.query(sql`
      DELETE FROM catalog.instance_subject
       WHERE authority_id = ${intoId} AND instance_id = ANY (${rows.filter(({ drop, instanceId }) => drop && !stays.has(instanceId)).map(({ instanceId }) => instanceId)}::uuid[])`);
    return ids;
  }

  private async takeBack(tx: Tx, intoId: string, remove: Added, actor: string): Promise<void> {
    await tx.query(sql`
      UPDATE catalog.authority
         SET variants = ARRAY(SELECT n FROM unnest(variants) WITH ORDINALITY AS x(n, at) WHERE n <> ALL (${remove.variants}::text[]) ORDER BY at),
             person_id = CASE WHEN person_id = ANY (${remove.person}::uuid[]) THEN NULL ELSE person_id END
       WHERE id = ${intoId}`);
    const targets = remove.refs.map((key) => refOf(key).to);
    await tx.query(sql`
      DELETE FROM catalog.authority_ref
       WHERE (from_id = ${intoId} AND to_id = ANY (${targets}::uuid[])) OR (to_id = ${intoId} AND from_id = ANY (${targets}::uuid[]))`);
    await tx.query(sql`
      UPDATE catalog.authority_ext
         SET same_as = ARRAY(SELECT n FROM unnest(same_as) WITH ORDINALITY AS x(n, at) WHERE n <> ALL (${remove.sameAs}::text[]) ORDER BY at),
             updated_by = ${actor}, updated_at = clock_timestamp()
       WHERE authority_id = ${intoId}`);
    if (remove.ext) {
      // Dòng mở rộng do lần gộp tạo ra, từ đó chưa ai ghi thêm gì.
      await tx.query(sql`
        DELETE FROM catalog.authority_ext
         WHERE authority_id = ${intoId} AND source = 'local' AND source_ref IS NULL AND same_as = '{}' AND note IS NULL AND scope_note IS NULL AND marc IS NULL`);
    }
  }
}

const brief = ({ authority: { id, kind, label, variants, uri, person_id: person } }: Snapshot) => ({
  id, kind: kind as AuthorityKind, label, variants, uri, inSchool: person !== null,
});

/** Người ngoài (LMS, bên thu thập OAI-PMH, bạn đọc) sẽ thấy gì khác. */
function effectsOf({ from, into, counts }: Pair): string[] {
  const n = counts.publicInstances.toLocaleString('vi');
  if (from.authority.kind === 'subject') {
    return [
      `dc.subject đổi từ “${from.authority.label}” sang “${into.authority.label}” trên ${n} tài liệu đang công khai.`,
      ...(counts.alreadyLinked ? [`${counts.alreadyLinked.toLocaleString('vi')} tài liệu đã có sẵn “${into.authority.label}”, chỉ bớt đề mục trùng.`] : []),
      'Trang duyệt kho của đề mục bị gộp không còn; tài liệu chuyển sang trang của đề mục đích.',
    ];
  }
  return [
    `Tên tác giả ghi trên tài liệu (dc.contributor.author) không đổi; ${n} tài liệu đang công khai được gom về “${into.authority.label}” khi duyệt và lọc theo tác giả.`,
  ];
}

function pairOf(body: Record<string, unknown>): { fromId: string; intoId: string } {
  const errors: Record<string, string> = {};
  const id = (name: string) => {
    const value = body[name];
    if (typeof value === 'string' && UUID.test(value)) return value.toLowerCase();
    errors[name] = 'Hãy chọn một tên';
    return '';
  };
  const [fromId, intoId] = [id('fromId'), id('intoId')];
  if (fromId && fromId === intoId) errors.intoId = 'Không gộp một tên vào chính nó';
  if (Object.keys(errors).length) throw invalid(errors);
  return { fromId, intoId };
}

function equal(given: string, expected: string): boolean {
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}
