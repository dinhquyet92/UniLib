import { NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { KbartError, MAX_BYTES, parseKbart, readBytes } from './kbart.js';
import type { Licences } from './licence.js';

const BATCH = 5000;

/** Nhập KBART và tra nhan đề (docs/dac-ta/ill-nhan-authority.md, mục 3.4.4). */
export class Titles {
  constructor(
    private readonly db: Database,
    private readonly licences: Licences,
  ) {}

  /** Mỗi cơ sở dữ liệu: số nhan đề và lần nhập gần nhất. */
  async overview() {
    return this.db.transaction(async (tx) => {
      const resources = await tx.query<{
        id: string; name: string; titles: number; importedAt: string | null; rowsOk: number | null; rowsBad: number | null; errors: unknown;
      }>(sql`
        SELECT r.id, r.name,
               (SELECT count(*)::int FROM eresource.title t WHERE (t.tenant_id, t.resource_id) = (r.tenant_id, r.id)) AS titles,
               i.imported_at AS "importedAt", i.rows_ok AS "rowsOk", i.rows_bad AS "rowsBad", i.errors
          FROM eresource.resource r
          LEFT JOIN LATERAL (SELECT * FROM eresource.kbart_import k WHERE (k.tenant_id, k.resource_id) = (r.tenant_id, r.id) ORDER BY k.imported_at DESC, k.id DESC LIMIT 1) i ON true
         ORDER BY r.name`);
      return { maxBytes: MAX_BYTES, resources };
    });
  }

  /** Thay toàn bộ nhan đề của cơ sở dữ liệu, nên nhập lại không nhân đôi. Dòng lỗi báo từng dòng và bỏ qua. */
  async import(resourceId: string, file: Buffer, filename: string | null, user: Principal) {
    await this.licences.requireOn();
    const actor = actorOf(user);
    let parsed;
    try {
      parsed = parseKbart(readBytes(file));
    } catch (error) {
      if (error instanceof KbartError) throw invalid({ file: error.message });
      throw error;
    }
    const { titles, errors, bad } = parsed;
    if (!titles.length) throw invalid({ file: bad ? `Không có dòng nào hợp lệ (${bad} dòng lỗi)` : 'Tệp không có dòng dữ liệu nào' });
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query(sql`SELECT 1 FROM eresource.resource WHERE id = ${resourceId} FOR UPDATE`); // hai lần nhập cùng lúc xếp hàng
      if (!row) throw new NotFoundException();
      await tx.query(sql`DELETE FROM eresource.title WHERE resource_id = ${resourceId}`);
      for (let from = 0; from < titles.length; from += BATCH) {
        const part = titles.slice(from, from + BATCH).map((t) => ({
          row_key: t.rowKey, publication_title: t.publicationTitle, print_id: t.printId, online_id: t.onlineId, title_url: t.titleUrl,
          coverage_from: t.coverageFrom, coverage_to: t.coverageTo, embargo: t.embargo, depth: t.depth, extra: t.extra,
        }));
        await tx.query(sql`
          INSERT INTO eresource.title (resource_id, row_key, publication_title, print_id, online_id, title_url, coverage_from, coverage_to, embargo, depth, extra)
          SELECT ${resourceId}, x.row_key, x.publication_title, x.print_id, x.online_id, x.title_url, x.coverage_from, x.coverage_to, x.embargo, x.depth, x.extra
            FROM jsonb_to_recordset(${JSON.stringify(part)}::jsonb) AS x(row_key text, publication_title text, print_id text, online_id text, title_url text,
                 coverage_from text, coverage_to text, embargo text, depth text, extra jsonb)`);
      }
      const name = filename ? filename.replace(/[^\P{C}]/gu, '').slice(0, 200) : null;
      await tx.query(sql`
        INSERT INTO eresource.kbart_import (resource_id, filename, rows_ok, rows_bad, errors, imported_by)
        VALUES (${resourceId}, ${name}, ${titles.length}, ${bad}, ${JSON.stringify(errors)}, ${actor})`);
      await audit(tx, actor, 'eresource.kbart.import', `eresource:${resourceId}`, { rowsOk: titles.length, rowsBad: bad, filename: name });
      return { rowsOk: titles.length, rowsBad: bad, errors };
    });
  }

  /** Tra "nhan đề này có ở CSDL nào": ISSN/ISBN khớp đúng, hoặc nhan đề chứa chuỗi. */
  async find(raw: unknown) {
    const q = typeof raw === 'string' ? raw.replace(/[\p{C}]+/gu, ' ').trim().slice(0, 200) : '';
    if (q.length < 2) throw invalid({ q: 'Gõ ít nhất 2 ký tự' });
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    return this.db.transaction(async (tx) => ({
      items: await tx.query<{ resourceId: string; resourceName: string; title: string; printId: string | null; onlineId: string | null; titleUrl: string | null; coverageFrom: string | null; coverageTo: string | null }>(sql`
        SELECT t.resource_id AS "resourceId", r.name AS "resourceName", t.publication_title AS title, t.print_id AS "printId", t.online_id AS "onlineId",
               t.title_url AS "titleUrl", t.coverage_from AS "coverageFrom", t.coverage_to AS "coverageTo"
          FROM eresource.title t JOIN eresource.resource r ON (r.tenant_id, r.id) = (t.tenant_id, t.resource_id)
         WHERE t.print_id = ${q} OR t.online_id = ${q} OR t.publication_title ILIKE ${like}
         ORDER BY t.publication_title, r.name LIMIT 50`),
    }));
  }
}
