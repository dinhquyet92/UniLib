import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';

/** Điều thủ thư khai ở form quyền đọc: địa chỉ giấy phép và câu bản quyền (docs/dac-ta/repo-chuan.md, mục 4.7). */
export interface LicenceRightsForm {
  readonly rightsUri: string;
  readonly statement: string;
  /** Số tài liệu khác dùng chung giấy phép này: sửa ở đây là sửa cho cả chúng. */
  readonly sharedWith: number;
}

const MAX_STATEMENT = 2000;
const MAX_URI = 500;

/** Cùng điều kiện với bản đọc online: tài liệu số dùng chung cả trường nên phải là biên mục viên toàn trường. */
const mayEdit = ({ roles }: Principal) => roles.some(({ role, libraryId }) => role === 'cataloger' && libraryId === null);

type Stored = { licenceId: string; instanceId: string; rightsUri: string | null; statement: Record<string, string> | null; holder: string | null; sharedWith: number };

@Injectable()
export class LicenceRights {
  constructor(@Inject(Database) private readonly db: Database) {}

  get(objectId: string): Promise<LicenceRightsForm> {
    return this.db.transaction(async (tx) => form(await this.load(tx, objectId, false)));
  }

  async save(objectId: string, body: Record<string, unknown>, user: Principal): Promise<LicenceRightsForm> {
    if (!mayEdit(user)) throw new ForbiddenException('Giấy phép dùng chung cho cả trường. Hãy nhờ người phụ trách biên mục toàn trường.');
    const actor = actorOf(user);
    const uri = typeof body.rightsUri === 'string' ? body.rightsUri.trim() : '';
    const text = typeof body.statement === 'string' ? body.statement.normalize('NFC').trim() : '';
    const errors: Record<string, string> = {};
    if (uri && (uri.length > MAX_URI || !/^https?:\/\/[^\s<>"]+$/.test(uri) || !URL.canParse(uri))) errors.rightsUri = 'Hãy nhập địa chỉ đầy đủ, bắt đầu bằng http:// hoặc https://';
    if (text.length > MAX_STATEMENT || text.includes('\u0000')) errors.statement = `Tối đa ${MAX_STATEMENT} ký tự`;
    if (Object.keys(errors).length) throw invalid(errors);

    return this.db.transaction(async (tx) => {
      const old = await this.load(tx, objectId, true);
      const { vi: _, ...others } = old.statement ?? {};
      const statement = text ? { ...others, vi: text } : Object.keys(others).length ? others : null;
      if (!uri && !statement && !old.holder) {
        await tx.query(sql`DELETE FROM access.licence_rights WHERE licence_id = ${old.licenceId}`);
      } else {
        await tx.query(sql`
          INSERT INTO access.licence_rights (licence_id, rights_uri, statement)
          VALUES (${old.licenceId}, ${uri || null}, ${statement === null ? null : JSON.stringify(statement)}::jsonb)
          ON CONFLICT (tenant_id, licence_id) DO UPDATE SET rights_uri = EXCLUDED.rights_uri, statement = EXCLUDED.statement`);
      }
      const changes = {
        ...(uri !== (old.rightsUri ?? '') && { rightsUri: { from: old.rightsUri, to: uri || null } }),
        ...(text !== (old.statement?.vi ?? '') && { statement: { from: old.statement?.vi ?? null, to: text || null } }),
      };
      if (Object.keys(changes).length) await audit(tx, actor, 'access.licence_rights.update', old.instanceId, { objectId, changes });
      return { rightsUri: uri, statement: text, sharedWith: old.sharedWith };
    });
  }

  private async load(tx: Tx, objectId: string, lock: boolean): Promise<Stored> {
    if (lock) await tx.query(sql`SELECT 1 FROM access.policy WHERE digital_object_id = ${objectId} FOR UPDATE`);
    const [row] = await tx.query<Stored>(sql`
      SELECT p.licence_id AS "licenceId", o.instance_id AS "instanceId", r.rights_uri AS "rightsUri", r.statement, r.holder,
             (SELECT count(*)::int FROM access.policy other
               WHERE other.licence_id = p.licence_id AND other.digital_object_id <> p.digital_object_id) AS "sharedWith"
        FROM repository.digital_object o
        LEFT JOIN access.policy p ON (p.tenant_id, p.digital_object_id) = (o.tenant_id, o.id)
        LEFT JOIN access.licence_rights r ON (r.tenant_id, r.licence_id) = (p.tenant_id, p.licence_id)
       WHERE o.id = ${objectId}`);
    if (!row) throw new NotFoundException();
    if (!row.licenceId) throw invalid({ rightsUri: 'Hãy đặt quyền đọc cho tài liệu này trước, rồi mới khai giấy phép' });
    return row;
  }
}

const form = ({ rightsUri, statement, sharedWith }: Stored): LicenceRightsForm => ({ rightsUri: rightsUri ?? '', statement: statement?.vi ?? '', sharedWith });
