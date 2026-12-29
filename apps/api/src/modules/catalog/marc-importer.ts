import { createHash } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from './audit.js';
import { insertRecord } from './cataloging.service.js';
import { type ParsedRecord, parseIso2709 } from './marc/iso2709.js';
import { derive } from './marc/mapping.js';
import { parseMarcXml } from './marc/marcxml.js';
import { MarcError, type MarcRecord } from './marc/record.js';
import type { RecordForm } from './record-form.js';
import { actorOf, invalid } from './support.js';

export const MAX_RECORDS = 1000;

interface Entry {
  /** Thứ tự trong tệp, từ 1. */
  readonly number: number;
  /** new: sẽ nhập. duplicate: nghi trùng, thủ thư quyết. imported: đã nhập từ trước. error: không nhập được. */
  readonly status: 'new' | 'duplicate' | 'imported' | 'error';
  readonly title: string | null;
  readonly authors: string[];
  readonly publishedYear: number | null;
  readonly isbn: readonly string[];
  readonly errors: string[];
  readonly warnings: string[];
  /** Biểu ghi có sẵn, hoặc biểu ghi đứng trước trong cùng tệp. */
  readonly duplicateOf: { readonly id: string | null; readonly title: string } | null;
}
type Checked = { entry: Entry; record: MarcRecord | null; form: RecordForm | null; key: Buffer | null };

/**
 * Nhập tệp MARC qua hai lần gửi cùng một tệp: lần đầu xem trước, lần sau nhập những biểu ghi đã chọn.
 * Máy chủ không giữ tệp ở giữa; `digest` bảo đảm tệp lần sau đúng là tệp đã xem.
 */
@Injectable()
export class MarcImporter {
  constructor(@Inject(Database) private readonly db: Database) {}

  async preview(data: Buffer) {
    const checked = await this.check(data);
    return { digest: digestOf(data), entries: checked.map(({ entry }) => entry) };
  }

  /** Từng biểu ghi một giao dịch: đứt giữa chừng thì gửi lại, những biểu ghi đã vào không vào lần hai. */
  async run(data: Buffer, options: { digest: string; fileName: string; numbers: readonly number[] }, user: Principal) {
    if (digestOf(data) !== options.digest) throw invalid({ file: 'Tệp đã thay đổi sau khi xem trước. Hãy xem trước lại.' });
    const chosen = new Set(options.numbers);
    const picked = (await this.check(data)).filter(({ entry }) => chosen.has(entry.number));
    if (picked.length !== chosen.size || picked.some(({ entry }) => entry.status === 'error')) {
      throw invalid({ numbers: 'Có biểu ghi không nhập được trong danh sách đã chọn' });
    }
    if (!picked.length) throw invalid({ numbers: 'Hãy chọn ít nhất một biểu ghi' });

    const actor = actorOf(user);
    const importId = await this.db.transaction(async (tx) => {
      const [batch] = await tx.query<{ id: string }>(sql`
        INSERT INTO catalog.marc_import (file_name, created_by) VALUES (${options.fileName}, ${actor}) RETURNING id`);
      return batch!.id;
    });
    let created = 0;
    let skipped = 0;
    for (const { form, record, key } of picked) {
      const id = await this.db.transaction(async (tx) => {
        const inserted = await insertRecord(tx, form!, record, { id: importId, key: key! });
        if (inserted) await audit(tx, actor, 'catalog.instance.import', inserted, { title: form!.title, file: options.fileName, importId });
        return inserted;
      });
      if (id) created++;
      else skipped++;
    }
    return { importId, created, skipped };
  }

  recent() {
    return this.db.transaction((tx) =>
      tx.query(sql`
        SELECT m.id, m.file_name AS "fileName", m.format, m.created_at AS "createdAt", m.undone_at AS "undoneAt", p.full_name AS by,
               (SELECT count(*)::int FROM catalog.instance i WHERE i.tenant_id = m.tenant_id AND i.import_id = m.id) AS records,
               (SELECT count(*)::int FROM catalog.instance i WHERE i.tenant_id = m.tenant_id AND i.import_id = m.id
                   AND i.version = 1 AND i.visibility = 'staff'
                   AND NOT EXISTS (SELECT FROM catalog.item t WHERE t.tenant_id = i.tenant_id AND t.instance_id = i.id)
                   AND NOT EXISTS (SELECT FROM repository.digital_object o WHERE o.tenant_id = i.tenant_id AND o.instance_id = i.id)
                   AND NOT EXISTS (SELECT FROM repository.upload u WHERE u.tenant_id = i.tenant_id AND u.instance_id = i.id)) AS untouched
          FROM catalog.marc_import m JOIN iam.person p ON (p.tenant_id, p.id) = (m.tenant_id, m.created_by)
         ORDER BY m.id DESC LIMIT 10`),
    );
  }

  /** Xoá những bản nháp của lần nhập mà chưa ai sửa, công bố hay thêm bản in. Phần đã làm tiếp thì giữ. */
  undo(id: string, user: Principal) {
    return this.db.transaction(async (tx) => {
      const [batch] = await tx.query<{ fileName: string }>(sql`
        SELECT file_name AS "fileName" FROM catalog.marc_import WHERE id = ${id} FOR UPDATE`);
      if (!batch) throw new NotFoundException();
      let removed: { id: string; title: string }[];
      try {
        removed = await tx.query(sql`
          DELETE FROM catalog.instance i
           WHERE import_id = ${id} AND version = 1 AND visibility = 'staff' AND first_public_at IS NULL
             AND NOT EXISTS (SELECT FROM catalog.item t WHERE t.tenant_id = i.tenant_id AND t.instance_id = i.id)
             -- Đã gắn tệp số (thường là lần nhập bảng tính kèm ZIP): giữ lại, đếm vào "giữ lại".
             AND NOT EXISTS (SELECT FROM repository.digital_object o WHERE o.tenant_id = i.tenant_id AND o.instance_id = i.id)
             AND NOT EXISTS (SELECT FROM repository.upload u WHERE u.tenant_id = i.tenant_id AND u.instance_id = i.id)
          RETURNING id, title`);
      } catch (error) {
        if ((error as { code?: string }).code !== '23503') throw error;
        throw new ConflictException({ code: 'in_use', message: 'Có biểu ghi trong lô đã được đưa vào học phần, nên không hoàn tác được.' });
      }
      await tx.query(sql`UPDATE catalog.marc_import SET undone_at = now() WHERE id = ${id}`);
      await audit(tx, actorOf(user), 'catalog.import.undo', id, { file: batch.fileName, removed });
      const [left] = await tx.query<{ n: number }>(sql`SELECT count(*)::int AS n FROM catalog.instance WHERE import_id = ${id}`);
      return { removed: removed.length, kept: left?.n ?? 0 };
    });
  }

  private async check(data: Buffer): Promise<Checked[]> {
    let parsed: ParsedRecord[];
    try {
      const isXml = /^(\ufeff|\s)*</.test(data.toString('utf8', 0, 200));
      parsed = isXml ? parseMarcXml(data, MAX_RECORDS + 1).records : parseIso2709(data, MAX_RECORDS + 1);
    } catch (error) {
      if (error instanceof MarcError) throw invalid({ file: error.message });
      throw error;
    }
    if (parsed.length === 0) throw invalid({ file: 'Không thấy biểu ghi MARC nào trong tệp' });
    if (parsed.length > MAX_RECORDS) throw invalid({ file: `Mỗi tệp tối đa ${MAX_RECORDS.toLocaleString('vi')} biểu ghi. Hãy tách nhỏ tệp rồi nhập từng phần.` });

    const items = parsed.map(({ record, errors, warnings }) => {
      if (!record || errors.length) return { record: null, form: null, key: null, errors, warnings };
      const { form, warnings: more } = derive(record);
      if (!form.title) return { record: null, form: null, key: null, errors: ['Thiếu nhan đề (trường 245 $a)'], warnings };
      return { record, form, key: keyOf(record), errors, warnings: [...warnings, ...more] };
    });
    const { imported, byIsbn, byTitle, titleKeys } = await this.known(items);

    const seen = new Map<string, string>();
    return items.map(({ record, form, key, errors, warnings }, index) => {
      const marks = form ? [...form.isbn.map((isbn) => `isbn:${isbn}`), `title:${titleKeys.get(form.title)}|${form.publishedYear}|${form.contributors[0]?.name ?? ''}`] : [];
      const before = marks.map((mark) => seen.get(mark)).find((title) => title !== undefined);
      if (form) for (const mark of marks) if (!seen.has(mark)) seen.set(mark, `${form.title} (số ${index + 1} trong tệp)`);
      const existing = form && (form.isbn.map((isbn) => byIsbn.get(isbn)).find(Boolean) ?? byTitle.get(titleKeys.get(form.title) ?? ''));
      const entry: Entry = {
        number: index + 1,
        status: !form ? 'error' : imported.has(key!.toString('hex')) ? 'imported' : existing || before ? 'duplicate' : 'new',
        title: form?.title ?? null,
        authors: form?.contributors.filter(({ role }) => role === 'author').map(({ name }) => name) ?? [],
        publishedYear: form?.publishedYear ?? null,
        isbn: form?.isbn ?? [],
        errors,
        warnings,
        duplicateOf: existing ?? (before ? { id: null, title: before } : null),
      };
      return { entry, record, form, key };
    });
  }

  /** Đối chiếu cả tệp với danh mục trong vài câu truy vấn. Nhan đề chỉ so khớp cả câu, không dấu. */
  private known(items: readonly { form: RecordForm | null; key: Buffer | null }[]) {
    const forms = items.flatMap(({ form }) => form ?? []);
    return this.db.transaction(async (tx) => {
      const titles = await tx.query<{ title: string; key: string }>(sql`
        SELECT title, catalog.title_key(title) AS key FROM unnest(${[...new Set(forms.map(({ title }) => title))]}::text[]) title`);
      const imported = await tx.query<{ key: string }>(sql`
        SELECT encode(import_key, 'hex') AS key FROM catalog.instance
         WHERE import_key = ANY (${items.flatMap(({ key }) => key ?? [])}::bytea[])`);
      const same = await tx.query<{ id: string; title: string; isbn: string | null; key: string | null }>(sql`
        SELECT i.id, i.title, d.value AS isbn, NULL AS key FROM catalog.identifier d
          JOIN catalog.instance i ON (i.tenant_id, i.id) = (d.tenant_id, d.instance_id)
         WHERE i.id NOT IN (SELECT repository.hidden_instances()) AND d.scheme = 'isbn' AND d.value = ANY (${forms.flatMap(({ isbn }) => isbn)}::text[])
        UNION ALL
        SELECT id, title, NULL, title_key FROM catalog.instance i
         WHERE i.id NOT IN (SELECT repository.hidden_instances()) AND title_key <> '' AND title_key = ANY (${titles.map(({ key }) => key)}::text[])`);
      const brief = ({ id, title }: { id: string; title: string }) => ({ id, title });
      return {
        imported: new Set(imported.map(({ key }) => key)),
        titleKeys: new Map(titles.map(({ title, key }) => [title, key])),
        byIsbn: new Map(same.filter(({ isbn }) => isbn).map((row) => [row.isbn as string, brief(row)])),
        byTitle: new Map(same.filter(({ key }) => key).map((row) => [row.key as string, brief(row)])),
      };
    });
  }
}

const digestOf = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** Bỏ qua các ô độ dài trong đầu biểu, vốn khác nhau giữa ISO 2709 và MARCXML của cùng một biểu ghi. */
function keyOf({ leader, fields }: MarcRecord): Buffer {
  const stable = leader.slice(5, 9) + leader.slice(17, 20);
  return createHash('sha256').update(JSON.stringify([stable, fields])).digest();
}
