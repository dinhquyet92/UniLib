import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { ItemStates } from '../circulation/public.js';
import { audit } from './audit.js';
import { type FieldErrors, oneLine } from './record-form.js';
import { actorOf, invalid } from './support.js';

const LOAN_TYPES = ['standard', 'short', 'reference'];
const CONDITIONS = ['normal', 'repair', 'lost', 'withdrawn'];
const MAX_AT_ONCE = 200;

interface ItemFields {
  readonly libraryId: string;
  readonly shelf: string | null;
  readonly callNumber: string | null;
  readonly loanType: string;
  readonly condition: string;
}
type ItemRow = ItemFields & { id: string; instanceId: string; barcode: string; version: number; library: Record<string, string> };

/** Vai trò biên mục có thể chỉ có hiệu lực ở một cơ sở: khi đó chỉ sửa được bản in của cơ sở đó. */
export const mayEditAt = ({ roles }: Principal, libraryId: string) =>
  roles.some((grant) => grant.role === 'cataloger' && (grant.libraryId === null || grant.libraryId === libraryId));

@Injectable()
export class ItemEditor {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(ItemStates) private readonly states: ItemStates,
  ) {}

  async libraries(user: Principal) {
    const rows = await this.db.transaction((tx) =>
      tx.query<{ id: string; code: string; name: Record<string, string> }>(sql`SELECT id, code, name FROM iam.library ORDER BY code`),
    );
    return rows.map((row) => ({ ...row, editable: mayEditAt(user, row.id) }));
  }

  list(instanceId: string, user: Principal) {
    return this.db.transaction(async (tx) => {
      const rows = await this.rows(tx, instanceId, null);
      const away = new Map((await this.states.away(rows.map(({ id }) => id))).map((s) => [s.itemId, s.state]));
      return rows.map(({ instanceId: _, ...row }) => ({
        ...row,
        away: away.get(row.id) ?? null,
        editable: mayEditAt(user, row.libraryId),
      }));
    });
  }

  add(instanceId: string, body: Record<string, unknown>, user: Principal) {
    const errors: FieldErrors = {};
    const fields = readFields(body, errors);
    const raw = Array.isArray(body.barcodes) ? body.barcodes : [];
    const barcodes = raw.map((code) => (typeof code === 'string' ? code.trim() : '')).filter(Boolean);
    const repeated = barcodes.find((code, i) => barcodes.indexOf(code) !== i);
    const bad = barcodes.find((code) => !validBarcode(code));
    if (!barcodes.length) errors.barcodes = 'Hãy nhập ít nhất một mã vạch';
    else if (barcodes.length > MAX_AT_ONCE) errors.barcodes = `Mỗi lần thêm tối đa ${MAX_AT_ONCE} bản`;
    else if (bad) errors.barcodes = `Mã vạch “${bad.slice(0, 80)}” không hợp lệ: không có dấu cách, tối đa 64 ký tự`;
    else if (repeated) errors.barcodes = `Mã vạch ${repeated} bị nhập hai lần`;
    if (Object.keys(errors).length) throw invalid(errors);

    return this.db.transaction(async (tx) => {
      await this.checkLibrary(tx, fields.libraryId, user);
      const [instance] = await tx.query(sql`SELECT 1 FROM catalog.instance WHERE id = ${instanceId} FOR KEY SHARE`);
      if (!instance) throw new NotFoundException();
      const added = await tx.query<{ barcode: string }>(sql`
        INSERT INTO catalog.item (instance_id, library_id, barcode, shelf, call_number, loan_type, condition)
        SELECT ${instanceId}, ${fields.libraryId}, code, ${fields.shelf}, ${fields.callNumber}, ${fields.loanType}, ${fields.condition}
          FROM unnest(${barcodes}::text[]) code ORDER BY code
        ON CONFLICT (tenant_id, barcode) DO NOTHING RETURNING barcode`);
      if (added.length < barcodes.length) {
        // Đã có thì không thêm bản nào: thêm dở dang khiến thủ thư không biết cuốn nào đã vào.
        const done = new Set(added.map(({ barcode }) => barcode));
        const taken = barcodes.filter((code) => !done.has(code));
        throw new ConflictException({
          code: 'barcode_taken',
          message: 'Mã vạch đã dùng cho bản khác',
          fields: { barcodes: `Mã vạch đã dùng cho bản khác: ${taken.slice(0, 10).join(', ')}. Chưa thêm bản nào.` },
        });
      }
      await audit(tx, actorOf(user), 'catalog.item.add', instanceId, { barcodes, ...fields, library: await this.libraryName(tx, fields.libraryId) });
      return this.list(instanceId, user);
    });
  }

  update(id: string, body: Record<string, unknown>, user: Principal) {
    const errors: FieldErrors = {};
    const fields = readFields(body, errors);
    const barcode = typeof body.barcode === 'string' ? body.barcode.trim() : '';
    if (!validBarcode(barcode)) errors.barcode = 'Mã vạch không được trống hay có dấu cách, tối đa 64 ký tự';
    if (!Number.isInteger(body.version)) errors.version = 'Thiếu số phiên bản';
    if (Object.keys(errors).length) throw invalid(errors);

    return this.db.transaction(async (tx) => {
      await tx.query(sql`SELECT 1 FROM catalog.item WHERE id = ${id} FOR UPDATE`);
      const [item] = await this.rows(tx, null, id);
      if (!item) throw new NotFoundException();
      await this.checkLibrary(tx, item.libraryId, user);
      if (fields.libraryId !== item.libraryId) await this.checkLibrary(tx, fields.libraryId, user);
      if (item.version !== body.version) {
        throw new ConflictException({ code: 'conflict', message: `Người khác vừa sửa bản ${item.barcode}. Đã tải lại, hãy xem rồi sửa tiếp.` });
      }
      const next = { barcode, ...fields };
      const changes = Object.fromEntries(
        (Object.keys(next) as (keyof typeof next)[]).filter((key) => next[key] !== item[key]).map((key) => [key, { from: item[key], to: next[key] }]),
      );
      if (Object.keys(changes).length === 0) return this.list(item.instanceId, user);
      if (changes.libraryId) {
        changes.libraryId = { from: await this.libraryName(tx, item.libraryId), to: await this.libraryName(tx, fields.libraryId) };
      }
      if (changes.condition && fields.condition === 'withdrawn' && (await this.states.away([id])).length) {
        throw invalid({ condition: 'Bản này đang có người mượn hoặc đặt giữ, chưa thanh lý được' });
      }
      const [taken] = await tx.query(sql`SELECT 1 FROM catalog.item WHERE barcode = ${barcode} AND id <> ${id}`);
      if (taken) throw invalid({ barcode: `Mã vạch ${barcode} đã dùng cho bản khác` });
      await tx.query(sql`
        UPDATE catalog.item SET barcode = ${barcode}, library_id = ${fields.libraryId}, shelf = ${fields.shelf},
               call_number = ${fields.callNumber}, loan_type = ${fields.loanType}, condition = ${fields.condition},
               version = version + 1 WHERE id = ${id}`);
      await audit(tx, actorOf(user), 'catalog.item.update', item.instanceId, { barcode: item.barcode, changes });
      return this.list(item.instanceId, user);
    });
  }

  /** Gỡ một tài liệu làm nó biến mất ở mọi cơ sở, nên phải có quyền ở mọi cơ sở đang giữ bản in. */
  async assertMayWithdraw(tx: Tx, instanceId: string, user: Principal): Promise<void> {
    const rows = await tx.query<{ id: string }>(sql`
      SELECT DISTINCT library_id AS id FROM catalog.item WHERE instance_id = ${instanceId} AND condition <> 'withdrawn'`);
    if (!rows.every(({ id }) => mayEditAt(user, id))) {
      throw new ForbiddenException('Cơ sở khác đang giữ bản in của tài liệu này. Hãy nhờ người phụ trách toàn trường gỡ.');
    }
  }

  private async checkLibrary(tx: Tx, libraryId: string, user: Principal): Promise<void> {
    if (!(await this.libraryName(tx, libraryId))) throw invalid({ libraryId: 'Không có cơ sở này' });
    if (!mayEditAt(user, libraryId)) throw new ForbiddenException('Bạn không phụ trách biên mục ở cơ sở này');
  }

  private async libraryName(tx: Tx, id: string): Promise<string | null> {
    const [row] = await tx.query<{ name: string }>(sql`SELECT coalesce(name->>'vi', code) AS name FROM iam.library WHERE id = ${id}`);
    return row?.name ?? null;
  }

  private rows(tx: Tx, instanceId: string | null, id: string | null): Promise<ItemRow[]> {
    return tx.query<ItemRow>(sql`
      SELECT t.id, t.instance_id AS "instanceId", t.barcode, t.library_id AS "libraryId", l.name AS library, t.shelf,
             t.call_number AS "callNumber", t.loan_type AS "loanType", t.condition, t.version
        FROM catalog.item t JOIN iam.library l ON (l.tenant_id, l.id) = (t.tenant_id, t.library_id)
       WHERE t.instance_id = ${instanceId}::uuid OR t.id = ${id}::uuid ORDER BY l.code, t.barcode`);
  }
}

const validBarcode = (code: string) => /^[^\s\p{C}]{1,64}$/u.test(code);

function readFields(body: Record<string, unknown>, errors: FieldErrors): ItemFields {
  const text = (key: string) => {
    const value = body[key];
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || value.includes('\u0000') || value.length > 100) {
      errors[key] = 'Tối đa 100 ký tự';
      return null;
    }
    return oneLine(value) || null;
  };
  const choice = (key: string, allowed: readonly string[], fallback: string) => {
    const value = body[key] ?? fallback;
    if (!allowed.includes(value as string)) errors[key] = 'Hãy chọn một mục trong danh sách';
    return value as string;
  };
  const libraryId = typeof body.libraryId === 'string' ? body.libraryId : '';
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(libraryId)) errors.libraryId = 'Hãy chọn cơ sở';
  return {
    libraryId: libraryId.toLowerCase(),
    shelf: text('shelf'),
    callNumber: text('callNumber'),
    loanType: choice('loanType', LOAN_TYPES, 'standard'),
    condition: choice('condition', CONDITIONS, 'normal'),
  };
}
