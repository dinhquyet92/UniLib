import type { Database, Tx } from '../database/database.js';
import { sql } from '../database/sql.js';
import type { RoleGrant } from './principal.js';

export type Account =
  | { readonly state: 'guest' }
  | { readonly state: 'blocked' }
  | { readonly state: 'member'; readonly id: string; readonly fullName: string; readonly roles: RoleGrant[] };

export type LinkResult = 'linked' | 'no_code' | 'not_found' | 'conflict';

/** Nối tài khoản đăng nhập với hồ sơ trong iam.person. */
export class Accounts {
  constructor(private readonly db: Database) {}

  find(sub: string): Promise<Account> {
    return this.db.transaction(async (tx) => {
      const [person] = await tx.query<{ id: string; fullName: string; status: string }>(sql`
        SELECT id, full_name AS "fullName", status FROM iam.person WHERE idp_subject = ${sub}`);
      if (!person) return { state: 'guest' };
      if (person.status !== 'active') return { state: 'blocked' };
      const roles = await tx.query<{ role: string; libraryId: string | null }>(sql`
        SELECT role, library_id AS "libraryId" FROM iam.role_grant
         WHERE person_id = ${person.id} AND (expires_at IS NULL OR expires_at > now())`);
      return { state: 'member', id: person.id, fullName: person.fullName, roles };
    });
  }

  /**
   * Lần đăng nhập đầu: khớp theo mã sinh viên/cán bộ rồi ghi nhớ `sub`. Đã nối thì chỉ
   * tin `sub`, mã đổi về sau cũng không chuyển sang hồ sơ khác. Không khớp theo email.
   */
  link(sub: string, code: string | null): Promise<LinkResult> {
    return this.db.transaction(async (tx) => {
      const [known] = await tx.query(sql`SELECT 1 FROM iam.person WHERE idp_subject = ${sub}`);
      if (known) return 'linked';
      if (!code) return 'no_code';

      // Điều kiện idp_subject IS NULL nằm ngay trong UPDATE, nên hai lần đăng nhập cùng
      // lúc không giành được cùng một hồ sơ.
      const [person] = await tx.query<{ id: string }>(sql`
        UPDATE iam.person SET idp_subject = ${sub}
         WHERE external_id = ${code} AND idp_subject IS NULL AND status = 'active'
        RETURNING id`);
      if (person) {
        await this.audit(tx, 'iam.account.linked', person.id, { sub });
        return 'linked';
      }
      const [owner] = await tx.query<{ id: string; idpSubject: string | null }>(sql`
        SELECT id, idp_subject AS "idpSubject" FROM iam.person WHERE external_id = ${code}`);
      if (owner?.idpSubject === sub) return 'linked'; // tab khác vừa nối xong
      const result = owner ? 'conflict' : 'not_found';
      await this.audit(tx, `iam.account.link_${result}`, code, { sub }); // thủ thư xem và xử lý
      return result;
    });
  }

  private async audit(tx: Tx, action: string, resource: string, detail: object): Promise<void> {
    await tx.query(sql`
      INSERT INTO platform.audit_log (actor_kind, action, resource, detail)
      VALUES ('system', ${action}, ${resource}, ${JSON.stringify(detail)})`);
  }
}
