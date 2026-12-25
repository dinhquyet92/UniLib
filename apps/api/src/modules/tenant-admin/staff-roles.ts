import { ConflictException, NotFoundException } from '@nestjs/common';
import type { RoleRegistry } from '../../auth/public.js';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit, invalid } from '../catalog/public.js';

export const ADMIN = 'tenant_admin';

export interface GrantView {
  readonly id: string;
  readonly role: string;
  readonly person: { readonly name: string; readonly code: string | null; readonly status: string };
  readonly library: { readonly id: string; readonly name: Record<string, string> } | null;
  readonly expiresAt: string | null;
  readonly expired: boolean;
  readonly grantedBy: string | null;
  readonly mine: boolean;
}

/** Hạn cấp quyền tính hết ngày theo giờ Việt Nam. */
const ZONE = 'Asia/Ho_Chi_Minh';
const refuse = (code: string, message: string) => new ConflictException({ code, message });

/**
 * Quản trị trường cấp và thu hồi vai trò (iam.role_grant). Quản trị trường không tự cấp cho mình được, nên không tự mở
 * được dữ liệu nghiệp vụ (docs/09, mục 9.5); mọi thay đổi vào nhật ký.
 */
export class StaffRoles {
  constructor(
    private readonly db: Database,
    private readonly roles: RoleRegistry,
  ) {}

  view(me: string) {
    return this.db.transaction(async (tx) => ({
      roles: this.roles.list(),
      libraries: await tx.query<{ id: string; name: Record<string, string> }>(sql`SELECT id, name FROM iam.library ORDER BY code`),
      grants: await this.grants(tx, me, null),
    }));
  }

  /** Tra hồ sơ theo đúng mã trước khi cấp quyền. Không tìm gần đúng: đây không phải danh bạ bạn đọc. */
  lookup(code: unknown) {
    const exact = cleanCode(code);
    if (!exact) throw invalid({ code: 'Hãy nhập mã cán bộ hoặc sinh viên' });
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ name: string; code: string; status: string; linked: boolean }>(sql`
        SELECT full_name AS name, external_id AS code, status, idp_subject IS NOT NULL AS linked FROM iam.person WHERE external_id = ${exact}`);
      return row ?? null;
    });
  }

  grant(input: { code?: unknown; role?: unknown; libraryId?: unknown; expiresOn?: unknown }, me: string): Promise<GrantView> {
    const errors: Record<string, string> = {};
    const code = cleanCode(input.code);
    if (!code) errors.code = 'Hãy nhập mã cán bộ hoặc sinh viên';
    const known = this.roles.get(input.role);
    if (!known) errors.role = 'Hãy chọn vai trò';
    const libraryId = input.libraryId === null || input.libraryId === undefined || input.libraryId === '' ? null : String(input.libraryId);
    if (libraryId && !/^[0-9a-f-]{36}$/.test(libraryId)) errors.libraryId = 'Cơ sở không đúng';
    if (libraryId && known && !known.perLibrary) errors.libraryId = 'Vai trò này luôn áp dụng cho cả trường';
    const expiresOn = input.expiresOn === null || input.expiresOn === undefined || input.expiresOn === '' ? null : String(input.expiresOn);
    if (expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) errors.expiresOn = 'Ngày hết hạn không đúng';
    if (Object.keys(errors).length) throw invalid(errors);
    const role = input.role as string;

    return this.db.transaction(async (tx) => {
      const [person] = await tx.query<{ id: string; status: string }>(sql`SELECT id, status FROM iam.person WHERE external_id = ${code}`);
      if (!person) throw invalid({ code: `Không có hồ sơ nào mang mã ${code}` });
      if (person.id === me) throw refuse('self', 'Không tự cấp vai trò cho chính mình. Hãy nhờ một quản trị trường khác.');
      if (person.status !== 'active') throw refuse('inactive', 'Hồ sơ này không còn hoạt động (đã rời trường hoặc bị khoá).');
      if (libraryId) {
        const [library] = await tx.query(sql`SELECT 1 AS ok FROM iam.library WHERE id = ${libraryId}::uuid`);
        if (!library) throw invalid({ libraryId: 'Không có cơ sở này' });
      }
      if (expiresOn) {
        const [future] = await tx.query<{ ok: boolean }>(sql`
          SELECT (${expiresOn}::date + 1)::timestamp AT TIME ZONE ${ZONE} > now() AND ${expiresOn}::date < current_date + 3650 AS ok`);
        if (!future?.ok) throw invalid({ expiresOn: 'Ngày hết hạn phải từ hôm nay trở đi và trong vòng 10 năm' });
      }
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO iam.role_grant (person_id, role, library_id, granted_by, expires_at)
        VALUES (${person.id}, ${role}, ${libraryId}::uuid, ${me},
                CASE WHEN ${expiresOn}::date IS NOT NULL THEN (${expiresOn}::date + 1)::timestamp AT TIME ZONE ${ZONE} END)
        ON CONFLICT (tenant_id, person_id, role, library_id) DO NOTHING RETURNING id`);
      if (!row) throw refuse('exists', 'Người này đã có đúng vai trò này. Muốn đổi hạn thì thu hồi rồi cấp lại.');
      await audit(tx, me, 'iam.role.granted', person.id, { role, libraryId, expiresOn });
      return (await this.grants(tx, me, row.id))[0]!;
    });
  }

  revoke(id: string, me: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new NotFoundException();
    return this.db.transaction(async (tx) => {
      // Vai trò của một dòng không đổi, nên đọc trước không khoá để biết phải khoá những gì.
      const [seen] = await tx.query<{ role: string }>(sql`SELECT role FROM iam.role_grant WHERE id = ${id}`);
      if (!seen) throw new NotFoundException();
      // Thu hồi quyền quản trị: khoá mọi dòng quản trị còn hiệu lực cùng dòng đích, trong MỘT câu và theo thứ tự id.
      // Khoá dòng đích trước rồi mới tới các dòng khác thì hai người thu hồi của nhau cùng lúc sẽ khoá chết.
      const others =
        seen.role === ADMIN
          ? (
              await tx.query<{ id: string }>(sql`
                SELECT g.id FROM iam.role_grant g JOIN iam.person p ON p.id = g.person_id
                 WHERE g.role = ${ADMIN} AND (g.id = ${id} OR ((g.expires_at IS NULL OR g.expires_at > now()) AND p.status = 'active'))
                 ORDER BY g.id FOR UPDATE OF g`)
            ).filter((g) => g.id !== id).length
          : null;
      const [row] = await tx.query<{ personId: string; role: string; libraryId: string | null; expiresAt: string | null }>(sql`
        SELECT person_id AS "personId", role, library_id AS "libraryId", expires_at AS "expiresAt" FROM iam.role_grant WHERE id = ${id} FOR UPDATE`);
      if (!row) throw new NotFoundException(); // người khác vừa thu hồi trong lúc chờ khoá
      if (others === 0) throw refuse('last_admin', 'Đây là quản trị trường cuối cùng còn hiệu lực. Hãy cấp cho người khác trước rồi mới thu hồi.');
      await tx.query(sql`DELETE FROM iam.role_grant WHERE id = ${id}`);
      await audit(tx, me, 'iam.role.revoked', row.personId, { role: row.role, libraryId: row.libraryId, expiresAt: row.expiresAt });
    });
  }

  private grants(tx: Tx, me: string, id: string | null): Promise<GrantView[]> {
    return tx.query<GrantView & Record<string, unknown>>(sql`
      SELECT g.id, g.role,
             jsonb_build_object('name', p.full_name, 'code', p.external_id, 'status', p.status) AS person,
             CASE WHEN l.id IS NOT NULL THEN jsonb_build_object('id', l.id, 'name', l.name) END AS library,
             g.expires_at AS "expiresAt", coalesce(g.expires_at <= now(), false) AS expired, b.full_name AS "grantedBy", g.person_id = ${me}::uuid AS mine
        FROM iam.role_grant g JOIN iam.person p ON p.id = g.person_id
        LEFT JOIN iam.library l ON l.id = g.library_id
        LEFT JOIN iam.person b ON b.id = g.granted_by
       WHERE ${id}::uuid IS NULL OR g.id = ${id}::uuid
       ORDER BY p.full_name, g.role, g.id`);
  }
}

const cleanCode = (value: unknown): string | null =>
  typeof value === 'string' && /^[\p{L}\p{N}._-]{1,100}$/u.test(value.trim()) ? value.trim() : null;
