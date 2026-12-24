import {
  Body, ConflictException, Controller, Delete, ForbiddenException, Get, Inject, Injectable, NotFoundException, Param,
  ParseUUIDPipe, Post, Put,
} from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from './audit.js';
import { actorOf, invalid } from './support.js';

export interface Collection {
  readonly id: string;
  readonly parentId: string | null;
  readonly code: string;
  readonly name: { readonly vi: string; readonly en?: string };
  readonly records: number;
  readonly children: number;
}
export interface Placement {
  readonly orgUnit: string | null;
  readonly collections: string[];
}

const CODE = /^[a-z0-9][a-z0-9._-]{0,49}$/;
const MAX_COLLECTIONS_PER_RECORD = 20;

/** Bộ sưu tập, khoa của một biểu ghi dùng chung cả trường, nên chỉ biên mục viên toàn trường được đổi. */
export function wholeSchool(user: Principal): string {
  if (!user.roles.some(({ role, libraryId }) => role === 'cataloger' && libraryId === null)) {
    throw new ForbiddenException('Bộ sưu tập và khoa dùng chung cho cả trường. Hãy nhờ người phụ trách biên mục toàn trường.');
  }
  return actorOf(user);
}

/** Bộ sưu tập (catalog.collection) và chỗ của từng biểu ghi trong đó. Xem docs/13, mục 13.6. */
@Injectable()
export class Collections {
  constructor(@Inject(Database) private readonly db: Database) {}

  list(): Promise<Collection[]> {
    return this.db.transaction((tx) => this.all(tx));
  }

  create(body: Record<string, unknown>, user: Principal): Promise<Collection[]> {
    const actor = wholeSchool(user);
    const code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : '';
    const errors: Record<string, string> = {};
    if (!CODE.test(code)) errors.code = 'Mã gồm 1 đến 50 ký tự: chữ thường không dấu, số, dấu chấm, gạch; bắt đầu bằng chữ hoặc số';
    const name = nameOf(body.name, errors);
    const parentId = parentOf(body.parentId, errors);
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      if (parentId) await this.mustExist(tx, parentId, 'parentId');
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO catalog.collection (code, name, parent_id) VALUES (${code}, ${JSON.stringify(name)}, ${parentId})
        ON CONFLICT (tenant_id, code) DO NOTHING RETURNING id`);
      if (!row) throw new ConflictException({ code: 'duplicate', message: `Đã có bộ sưu tập mang mã “${code}”` });
      await audit(tx, actor, 'catalog.collection.create', `collection:${row.id}`, { code, name, parentId });
      return this.all(tx);
    });
  }

  update(id: string, body: Record<string, unknown>, user: Principal): Promise<Collection[]> {
    const actor = wholeSchool(user);
    const errors: Record<string, string> = {};
    const name = nameOf(body.name, errors);
    const parentId = parentOf(body.parentId, errors);
    if (parentId === id) errors.parentId = 'Bộ sưu tập không nằm trong chính nó được';
    if (Object.keys(errors).length) throw invalid(errors);
    return this.db.transaction(async (tx) => {
      const [before] = await tx.query<{ name: object; parentId: string | null }>(sql`
        SELECT name, parent_id AS "parentId" FROM catalog.collection WHERE id = ${id} FOR UPDATE`);
      if (!before) throw new NotFoundException();
      if (parentId) await this.mustExist(tx, parentId, 'parentId');
      try {
        await tx.query(sql`UPDATE catalog.collection SET name = ${JSON.stringify(name)}, parent_id = ${parentId} WHERE id = ${id}`);
      } catch (error) {
        if ((error as { code?: string }).code === '23514') throw invalid({ parentId: 'Không chuyển được vào bộ con của chính nó' });
        throw error;
      }
      await audit(tx, actor, 'catalog.collection.update', `collection:${id}`, { from: before, to: { name, parentId } });
      return this.all(tx);
    });
  }

  remove(id: string, user: Principal): Promise<Collection[]> {
    const actor = wholeSchool(user);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ code: string; records: number; children: number }>(sql`
        SELECT code,
               (SELECT count(*)::int FROM catalog.instance_collection m WHERE m.tenant_id = c.tenant_id AND m.collection_id = c.id) AS records,
               (SELECT count(*)::int FROM catalog.collection k WHERE k.tenant_id = c.tenant_id AND k.parent_id = c.id) AS children
          FROM catalog.collection c WHERE id = ${id} FOR UPDATE`);
      if (!row) throw new NotFoundException();
      if (row.records || row.children) {
        throw new ConflictException({
          code: 'in_use',
          message: `Bộ sưu tập còn ${row.records} tài liệu và ${row.children} bộ con. Hãy chuyển chúng đi trước khi xoá.`,
        });
      }
      try {
        await tx.query(sql`DELETE FROM catalog.collection WHERE id = ${id}`);
      } catch (error) {
        // Bài nộp luận văn cũng trỏ tới bộ sưu tập.
        if ((error as { code?: string }).code === '23503') {
          throw new ConflictException({ code: 'in_use', message: 'Bộ sưu tập đang được dùng ở nơi khác, nên chưa xoá được.' });
        }
        throw error;
      }
      await audit(tx, actor, 'catalog.collection.delete', `collection:${id}`, { code: row.code });
      return this.all(tx);
    });
  }

  placement(instanceId: string): Promise<Placement> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<Placement>(sql`
        SELECT org_unit AS "orgUnit",
               ARRAY(SELECT collection_id::text FROM catalog.instance_collection m
                      WHERE m.tenant_id = i.tenant_id AND m.instance_id = i.id ORDER BY 1) AS collections
          FROM catalog.instance i WHERE id = ${instanceId}`);
      if (!row) throw new NotFoundException();
      return row;
    });
  }

  /** Không đổi số phiên bản của biểu ghi, để người đang sửa biểu mẫu không bị báo "người khác vừa sửa". */
  setPlacement(instanceId: string, body: Record<string, unknown>, user: Principal): Promise<Placement> {
    const actor = wholeSchool(user);
    const orgUnit = body.orgUnit === null || body.orgUnit === '' || body.orgUnit === undefined ? null : body.orgUnit;
    const errors: Record<string, string> = {};
    if (orgUnit !== null && (typeof orgUnit !== 'string' || orgUnit.length > 30)) errors.orgUnit = 'Khoa không hợp lệ';
    const ids = Array.isArray(body.collections) ? body.collections : [];
    if (!Array.isArray(body.collections) || ids.length > MAX_COLLECTIONS_PER_RECORD
        || !ids.every((v) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v))) {
      errors.collections = `Tối đa ${MAX_COLLECTIONS_PER_RECORD} bộ sưu tập`;
    }
    if (Object.keys(errors).length) throw invalid(errors);
    const collections = [...new Set(ids as string[])].sort();
    return this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT 1 FROM catalog.instance WHERE id = ${instanceId} FOR UPDATE`);
      const before = await this.placement(instanceId);
      await assignPlacement(tx, instanceId, { orgUnit: orgUnit as string | null, collections }, before);
      await audit(tx, actor, 'catalog.instance.placement', instanceId, { from: before, to: { orgUnit, collections } });
      return this.placement(instanceId);
    });
  }

  private all(tx: Tx): Promise<Collection[]> {
    return tx.query<Collection>(sql`
      SELECT id, parent_id AS "parentId", code, name,
             (SELECT count(*)::int FROM catalog.instance_collection m WHERE m.tenant_id = c.tenant_id AND m.collection_id = c.id) AS records,
             (SELECT count(*)::int FROM catalog.collection k WHERE k.tenant_id = c.tenant_id AND k.parent_id = c.id) AS children
        FROM catalog.collection c ORDER BY name->>'vi', code`);
  }

  private async mustExist(tx: Tx, id: string, field: string): Promise<void> {
    const [row] = await tx.query(sql`SELECT 1 FROM catalog.collection WHERE id = ${id}`);
    if (!row) throw invalid({ [field]: 'Không có bộ sưu tập này' });
  }
}

/** Ghi khoa và bộ sưu tập của một biểu ghi. Dùng chung với nhập bảng tính. */
export async function assignPlacement(tx: Tx, instanceId: string, next: Placement, before: Placement | null): Promise<void> {
  if (next.orgUnit !== (before?.orgUnit ?? null)) {
    if (next.orgUnit !== null) {
      const [unit] = await tx.query<{ active: boolean }>(sql`SELECT active FROM iam.org_unit WHERE code = ${next.orgUnit}`);
      if (!unit) throw invalid({ orgUnit: 'Không có khoa này trong danh mục' });
      if (!unit.active) throw invalid({ orgUnit: 'Khoa này đã ngừng dùng' });
    }
    await tx.query(sql`UPDATE catalog.instance SET org_unit = ${next.orgUnit} WHERE id = ${instanceId}`);
  }
  const old = new Set(before?.collections ?? []);
  const wanted = new Set(next.collections);
  const added = next.collections.filter((id) => !old.has(id));
  const removed = [...old].filter((id) => !wanted.has(id));
  if (added.length) {
    const found = await tx.query<{ id: string }>(sql`SELECT id FROM catalog.collection WHERE id = ANY (${added}::uuid[])`);
    if (found.length !== added.length) throw invalid({ collections: 'Có bộ sưu tập không còn nữa. Hãy tải lại trang.' });
    await tx.query(sql`
      INSERT INTO catalog.instance_collection (instance_id, collection_id)
      SELECT ${instanceId}, unnest(${added}::uuid[]) ON CONFLICT DO NOTHING`);
  }
  if (removed.length) {
    await tx.query(sql`
      DELETE FROM catalog.instance_collection WHERE instance_id = ${instanceId} AND collection_id = ANY (${removed}::uuid[])`);
  }
}

function nameOf(raw: unknown, errors: Record<string, string>) {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const clean = (text: unknown, field: string) => {
    if (text === undefined || text === null || text === '') return null;
    if (typeof text !== 'string' || /[\u0000<>]/.test(text)) {
      errors[field] = 'Nội dung không hợp lệ';
      return null;
    }
    const result = text.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (result.length > 200) errors[field] = 'Dài quá 200 ký tự';
    return result || null;
  };
  const vi = clean(value.vi, 'nameVi');
  if (!vi && !errors.nameVi) errors.nameVi = 'Hãy nhập tên tiếng Việt';
  const en = clean(value.en, 'nameEn');
  return { vi: vi ?? '', ...(en && { en }) };
}

function parentOf(raw: unknown, errors: Record<string, string>): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !/^[0-9a-f-]{36}$/i.test(raw)) {
    errors.parentId = 'Bộ cha không hợp lệ';
    return null;
  }
  return raw;
}

@Controller('v1/cataloging')
@Access({ roles: ['cataloger'] })
export class CollectionsController {
  constructor(@Inject(Collections) private readonly collections: Collections, @Inject(Database) private readonly db: Database) {}

  @Get('collections')
  list() {
    return this.collections.list();
  }

  @Post('collections')
  create(@Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    return this.collections.create(body ?? {}, user);
  }

  @Put('collections/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    return this.collections.update(id, body ?? {}, user);
  }

  @Delete('collections/:id')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.collections.remove(id, user);
  }

  @Get('records/:id/placement')
  placement(@Param('id', ParseUUIDPipe) id: string) {
    return this.collections.placement(id);
  }

  @Put('records/:id/placement')
  setPlacement(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    return this.collections.setPlacement(id, body ?? {}, user);
  }

  /** Khoa đang dùng, để chọn cho biểu ghi. Danh mục do quản trị trường sửa ở v1/settings/org-units. */
  @Get('org-units')
  orgUnits() {
    return this.db.transaction((tx) =>
      tx.query(sql`SELECT code, name FROM iam.org_unit WHERE active ORDER BY position, code`),
    );
  }
}
