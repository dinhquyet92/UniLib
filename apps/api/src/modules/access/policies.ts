import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { loadObjects } from './access-facts.js';
import { decide, type ReasonCode, type Resource } from './decide.js';
import { assertException } from './exceptions.js';
import { today } from './online-access.js';
import type { PolicySettings } from './policy-settings.js';

export interface PolicyView {
  /** 0: chưa có chính sách. */
  readonly version: number;
  readonly settings: PolicySettings | null;
  /** Số học phần được đọc; null là không giới hạn theo học phần. Màn hình quản trị chưa sửa được mục này. */
  readonly courses: number | null;
  /** 'ok': hôm nay đang mở cho người đủ điều kiện. Còn lại: vì sao không một ai đọc được. */
  readonly status: ReasonCode;
}
export type Changes = Record<string, { from: unknown; to: unknown }>;

interface Row extends PolicySettings {
  readonly objectId: string;
  readonly licenceId: string;
  readonly version: number;
  readonly courses: number | null;
}

/** Người khác đã đổi quyền từ lúc màn hình này được tải. */
export class StalePolicyError extends Error {}

/** Quyền đọc của tài liệu số. Bên gọi khoá dòng digital_object trước khi đổi, và ghi nhật ký cùng giao dịch. */
@Injectable()
export class Policies {
  constructor(@Inject(Database) private readonly db: Database) {}

  views(instanceId: string): Promise<Map<string, PolicyView>> {
    return this.db.transaction(async (tx) => {
      const rows = new Map((await load(tx, { instanceId })).map((row) => [row.objectId, row]));
      return new Map((await loadObjects(tx, { instanceId }, null)).map((object) => {
        const row = rows.get(object.id);
        return [object.id, {
          version: row?.version ?? 0, settings: row ? settingsOf(row) : null, courses: row?.courses ?? null, status: statusFor(object, today()),
        }];
      }));
    });
  }

  /** Biểu ghi đang hạn chế công bố: chỉ nhận mức 'closed'. CSDL cũng chặn, đây là để báo cho rõ. */
  async create(objectId: string, settings: PolicySettings): Promise<void> {
    await this.db.transaction(async (tx) => {
      await assertOpenable(tx, objectId, settings);
      const licence = await insertLicence(tx, settings);
      await tx.query(sql`
        INSERT INTO access.policy (digital_object_id, licence_id, level, affiliations, onsite_only, embargo_until, offline_allowed)
        VALUES (${objectId}, ${licence}, ${settings.level}, ${settings.affiliations}, ${settings.onsiteOnly}, ${settings.embargoUntil}, ${settings.offlineAllowed})`);
    });
  }

  /** settings null: chỉ ngừng cho đọc, giữ nguyên giấy phép và các điều kiện khác. Trả về những gì đã đổi. */
  update(objectId: string, version: number, settings: PolicySettings | null): Promise<Changes> {
    return this.db.transaction(async (tx) => {
      const [row] = await load(tx, { objectId }, true);
      if ((row?.version ?? 0) !== version) throw new StalePolicyError();
      if (!settings) return this.close(objectId);
      if (!row) {
        await this.create(objectId, settings);
        return changesBetween(null, settings);
      }
      await assertOpenable(tx, objectId, settings);
      const changes = changesBetween(settingsOf(row), settings);
      if (Object.keys(changes).length === 0) return changes;
      // Một giấy phép có thể đứng sau nhiều tài liệu: đổi ở đây không được đổi lây sang tài liệu khác.
      const [shared] = await tx.query(sql`
        SELECT 1 FROM access.policy WHERE licence_id = ${row.licenceId} AND digital_object_id <> ${objectId} LIMIT 1`);
      const licence = shared ? await insertLicence(tx, settings, row.licenceId) : row.licenceId;
      // Căn cứ ngoại lệ phải đủ điều kiện ở từng câu lệnh, mà ở đây giấy phép đổi trước mức đọc: đóng lại rồi mới đổi.
      if (settings.basis === 'statutory_exception' && row.level !== 'closed') {
        await tx.query(sql`UPDATE access.policy SET level = 'closed' WHERE digital_object_id = ${objectId}`);
      }
      if (!shared) {
        await tx.query(sql`
          UPDATE access.licence
             SET name = ${settings.licenceName}, basis = ${settings.basis}, allow_download = ${settings.allowDownload},
                 concurrent_limit = ${settings.concurrentLimit}, valid = daterange(${settings.validFrom}::date, ${settings.validUntil}::date),
                 allow_ai = ${settings.allowAi}
           WHERE id = ${licence}`);
      }
      await tx.query(sql`
        UPDATE access.policy
           SET licence_id = ${licence}, level = ${settings.level}, affiliations = ${settings.affiliations},
               onsite_only = ${settings.onsiteOnly}, embargo_until = ${settings.embargoUntil}, offline_allowed = ${settings.offlineAllowed},
               version = version + 1
         WHERE digital_object_id = ${objectId}`);
      return changes;
    });
  }

  /** Ngừng cho đọc. Không cần số phiên bản: đây là nút dừng khẩn cấp, luôn phải thắng. */
  close(objectId: string): Promise<Changes> {
    return this.db.transaction(async (tx): Promise<Changes> => {
      const [row] = await load(tx, { objectId }, true);
      if (!row || row.level === 'closed') return {};
      await tx.query(sql`UPDATE access.policy SET level = 'closed', version = version + 1 WHERE digital_object_id = ${objectId}`);
      return { level: { from: row.level, to: 'closed' } };
    });
  }

  /** Trường đã khai báo mạng của cơ sở nào chưa. Chưa thì tài liệu "chỉ đọc tại chỗ" không ai mở được. */
  async onsiteReady(): Promise<boolean> {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ ready: boolean }>(sql`SELECT EXISTS (SELECT FROM iam.library WHERE cardinality(networks) > 0) AS ready`));
    return row?.ready ?? false;
  }
}

async function assertOpenable(tx: Tx, objectId: string, settings: PolicySettings): Promise<void> {
  if (settings.level === 'closed') return;
  if (!(await isRestricted(tx, objectId))) return assertException(tx, objectId, settings);
  throw new ConflictException({ code: 'restricted', message: 'Tài liệu đang bị hạn chế công bố nên chỉ để được mức "không cho đọc". Người phụ trách tài liệu hạn chế gỡ hạn chế trước.' });
}

export async function isRestricted(tx: Tx, objectId: string): Promise<boolean> {
  const [row] = await tx.query(sql`
    SELECT 1 FROM repository.digital_object o JOIN repository.restriction r ON (r.tenant_id, r.instance_id) = (o.tenant_id, o.instance_id)
     WHERE o.id = ${objectId} AND r.state = 'active'`);
  return !!row;
}

/** Hỏi decide() cho một người đủ mọi điều kiện: nếu người đó còn bị từ chối thì không ai đọc được. */
export function statusFor(object: Resource, day: string): ReasonCode {
  const ideal = {
    signedIn: true, personId: 'bat-ky', affiliations: object.affiliations ?? [], courseIds: object.courseIds ?? [],
  };
  const resource = { ...object, copies: { ...object.copies, inUse: 0 } };
  return decide(ideal, 'read', resource, { today: day, onsite: true, pagesPerHour: 1 }).reason;
}

async function load(tx: Tx, by: { instanceId: string } | { objectId: string }, lock = false): Promise<Row[]> {
  const instanceId = 'instanceId' in by ? by.instanceId : null;
  const objectId = 'objectId' in by ? by.objectId : null;
  if (lock) await tx.query(sql`SELECT 1 FROM access.policy WHERE digital_object_id = ${objectId} FOR UPDATE`);
  return tx.query<Row>(sql`
    SELECT p.digital_object_id AS "objectId", p.licence_id AS "licenceId", p.version, cardinality(p.course_ids) AS courses,
           p.level, l.name AS "licenceName", l.basis, l.allow_download AS "allowDownload", l.concurrent_limit AS "concurrentLimit",
           lower(l.valid)::text AS "validFrom", upper(l.valid)::text AS "validUntil", p.affiliations,
           p.onsite_only AS "onsiteOnly", p.embargo_until::text AS "embargoUntil", l.allow_ai AS "allowAi", p.offline_allowed AS "offlineAllowed"
      FROM access.policy p
      JOIN access.licence l ON (l.tenant_id, l.id) = (p.tenant_id, p.licence_id)
      JOIN repository.digital_object o ON (o.tenant_id, o.id) = (p.tenant_id, p.digital_object_id)
     WHERE o.instance_id = ${instanceId}::uuid OR o.id = ${objectId}::uuid`);
}

const settingsOf = ({ objectId: _o, licenceId: _l, version: _v, courses: _c, ...settings }: Row): PolicySettings => settings;

/** from: chép phần màn hình không sửa (số hợp đồng, quyền in) từ giấy phép cũ. */
async function insertLicence(tx: Tx, settings: PolicySettings, from: string | null = null): Promise<string> {
  const [row] = await tx.query<{ id: string }>(sql`
    INSERT INTO access.licence (name, basis, allow_download, concurrent_limit, valid, document_ref, allow_print, allow_ai)
    SELECT ${settings.licenceName}, ${settings.basis}, ${settings.allowDownload}, ${settings.concurrentLimit}::int,
           daterange(${settings.validFrom}::date, ${settings.validUntil}::date),
           old.document_ref, coalesce(old.allow_print, false), ${settings.allowAi}
      FROM (SELECT 1) one LEFT JOIN access.licence old ON old.id = ${from}::uuid
    RETURNING id`);
  if (!row) throw new Error('Không ghi được giấy phép');
  // Giấy phép nhân bản vẫn giữ địa chỉ giấy phép và câu bản quyền đã khai (docs/dac-ta/repo-chuan.md, mục 4.7).
  if (from) {
    await tx.query(sql`
      INSERT INTO access.licence_rights (licence_id, rights_uri, statement, holder)
      SELECT ${row.id}, rights_uri, statement, holder FROM access.licence_rights WHERE licence_id = ${from}`);
  }
  return row.id;
}

function changesBetween(before: PolicySettings | null, after: PolicySettings): Changes {
  return Object.fromEntries(
    (Object.keys(after) as (keyof PolicySettings)[])
      .filter((key) => JSON.stringify(before?.[key] ?? null) !== JSON.stringify(after[key]))
      .map((key) => [key, { from: before?.[key] ?? null, to: after[key] }]),
  );
}
