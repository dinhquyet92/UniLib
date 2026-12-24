import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';

export interface OrgUnit {
  readonly code: string;
  readonly name: { readonly vi: string; readonly en?: string };
  readonly active: boolean;
  readonly position: number;
}

const CODE = /^[A-Za-z0-9._-]{1,30}$/;

/** Danh mục khoa, viện của trường (docs/17, mục 17.2). Mã là khoá mà nơi khác dùng nên không đổi được. */
@Injectable()
export class OrgUnits {
  constructor(@Inject(Database) private readonly db: Database) {}

  list(): Promise<OrgUnit[]> {
    return this.db.transaction((tx) =>
      tx.query<OrgUnit>(sql`SELECT code, name, active, position FROM iam.org_unit ORDER BY position, code`),
    );
  }

  create(body: Record<string, unknown>, user: Principal): Promise<OrgUnit[]> {
    const actor = actorOf(user);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const errors: Record<string, string> = {};
    if (!CODE.test(code)) errors.code = 'Mã gồm 1 đến 30 ký tự: chữ không dấu, số, dấu chấm, gạch ngang hoặc gạch dưới';
    const fields = parseFields(body, errors);
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query(sql`
        INSERT INTO iam.org_unit (code, name, position) VALUES (${code}, ${JSON.stringify(fields.name)}, ${fields.position})
        ON CONFLICT (tenant_id, code) DO NOTHING RETURNING code`);
      if (!row) throw new ConflictException({ code: 'duplicate', message: `Đã có khoa mang mã “${code}”` });
      await audit(tx, actor, 'iam.org_unit.create', `org_unit:${code}`, { name: fields.name });
      return this.list();
    });
  }

  update(code: string, body: Record<string, unknown>, user: Principal): Promise<OrgUnit[]> {
    const actor = actorOf(user);
    const errors: Record<string, string> = {};
    const fields = parseFields(body, errors);
    if (typeof body.active !== 'boolean') errors.active = 'Thiếu trạng thái dùng hay ngừng dùng';
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      const [before] = await tx.query<OrgUnit>(sql`SELECT code, name, active, position FROM iam.org_unit WHERE code = ${code} FOR UPDATE`);
      if (!before) throw new NotFoundException();
      await tx.query(sql`
        UPDATE iam.org_unit SET name = ${JSON.stringify(fields.name)}, position = ${fields.position}, active = ${body.active}
         WHERE code = ${code}`);
      await audit(tx, actor, 'iam.org_unit.update', `org_unit:${code}`, {
        from: { name: before.name, active: before.active, position: before.position },
        to: { name: fields.name, active: body.active, position: fields.position },
      });
      return this.list();
    });
  }
}

function parseFields(body: Record<string, unknown>, errors: Record<string, string>) {
  const raw = (body.name && typeof body.name === 'object' ? body.name : {}) as Record<string, unknown>;
  const text = (value: unknown, field: string) => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || /[\u0000<>]/.test(value)) {
      errors[field] = 'Nội dung không hợp lệ';
      return null;
    }
    const clean = value.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (clean.length > 200) errors[field] = 'Dài quá 200 ký tự';
    return clean || null;
  };
  const vi = text(raw.vi, 'nameVi');
  if (!vi && !errors.nameVi) errors.nameVi = 'Hãy nhập tên tiếng Việt';
  const en = text(raw.en, 'nameEn');
  const position = body.position ?? 0;
  if (!Number.isInteger(position) || (position as number) < 0 || (position as number) > 10_000) errors.position = 'Thứ tự là số nguyên từ 0 đến 10.000';
  return { name: { vi: vi ?? '', ...(en && { en }) }, position: position as number };
}
