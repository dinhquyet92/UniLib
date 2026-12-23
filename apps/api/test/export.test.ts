import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Pool } from 'pg';
import pg from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { exportTenant } from '../src/export.js';
import { TenancyModule } from '../src/tenancy/tenancy.module.js';
import { createSchool, type School } from './schools.js';

let admin: Pool;
let app: INestApplicationContext;
let folder: string;
let a: School;
let b: School;

const close = (school: School, ago: string) =>
  admin.query(`UPDATE tenancy.tenant SET status = 'closing', closing_at = now() - $2::interval WHERE id = $1`, [school.id, ago]);
const exportedAt = async (school: School) =>
  (await admin.query('SELECT exported_at FROM tenancy.tenant WHERE id = $1', [school.id])).rows[0].exported_at;
const purge = (school: School) => admin.query('SELECT tenancy.purge_tenant($1)', [school.slug]);

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 2 });
  [a, b] = [await createSchool(admin, 'xa'), await createSchool(admin, 'xb')];
  for (const school of [a, b]) {
    await admin.query(`UPDATE iam.person SET full_name = '=HYPERLINK("x"), ' || $2 WHERE tenant_id = $1`, [school.id, school.slug]);
    await admin.query(
      `INSERT INTO circulation.ledger (tenant_id, person_id, kind, amount, external_ref)
       SELECT $1, id, v.kind, v.amount, v.ref FROM iam.person, (VALUES ('fine', 15000, NULL), ('payment', -5000, 'GD-1')) v(kind, amount, ref)
        WHERE tenant_id = $1`, [school.id]);
    await admin.query(
      `INSERT INTO platform.audit_log (tenant_id, actor_kind, actor_id, action, resource, detail)
       SELECT $1, 'person', p.id, 'thu', 'dong/' || n, '{"cũ":"x"}' FROM iam.person p, generate_series(1, 2500) n WHERE p.tenant_id = $1`, [school.id]);
  }
  process.env.DATABASE_URL = inject('workerUrl');
  app = await NestFactory.createApplicationContext(TenancyModule, { logger: ['error'], abortOnError: false });
  folder = await mkdtemp(join(tmpdir(), 'unilib-xuat-'));
});
afterAll(async () => {
  await app?.close();
  await admin?.end();
  await rm(folder, { recursive: true, force: true });
});

it('Trường đang hoạt động hoặc vừa đóng thì chưa xuất được', async () => {
  await expect(exportTenant(app, a.slug, join(folder, 'som'))).rejects.toThrow('ít nhất 5 phút');
  await close(a, '1 minute');
  await expect(exportTenant(app, a.slug, join(folder, 'som'))).rejects.toThrow('ít nhất 5 phút');
  await expect(stat(join(folder, 'som'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('Ghi tệp hỏng thì không đánh dấu đã xuất, nên không xoá được trường', async () => {
  await close(a, '31 days');
  await expect(exportTenant(app, a.slug, folder)).rejects.toThrow('Không tạo được thư mục mới'); // đã có sẵn
  expect(await exportedAt(a)).toBeNull();
  await expect(purge(a)).rejects.toThrow('not ready to purge');
});

it('Xuất đủ dòng của đúng một trường, rồi mới xoá được trường đó', async () => {
  const target = join(folder, 'a');
  const summary = await exportTenant(app, a.slug, target);
  expect(summary).toMatchObject({ truong: a.slug, soDuPhiPhatVnd: '10000', tep: [{ soDong: 2 }, { soDong: 2500 }] });
  for (const { tep, sha256 } of summary.tep) {
    expect(createHash('sha256').update(await readFile(join(target, tep))).digest('hex')).toBe(sha256);
    expect((await stat(join(target, tep))).mode & 0o777).toBe(0o600);
  }
  expect(JSON.parse(await readFile(join(target, 'tom-tat.json'), 'utf8'))).toEqual(summary);

  const ledger = (await readFile(join(target, 'so-phi-phat.csv'), 'utf8')).split('\r\n');
  expect(ledger[0]).toMatch(/^\uFEFFma_but_toan,thoi_diem,ma_ban_doc,ho_ten/);
  expect(ledger.slice(1, 3).join()).toContain(`,SV1,"'=HYPERLINK(""x""), ${a.slug}",fine,15000,`); // không thành công thức
  expect(ledger.slice(1, 3).join()).toContain(',payment,-5000,GD-1,');

  const audit = (await readFile(join(target, 'nhat-ky.jsonl'), 'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line));
  expect(new Set(audit.map(({ resource }) => resource)).size).toBe(2500);
  expect(audit[0]).toMatchObject({ actor_code: 'SV1', action: 'thu', detail: { cũ: 'x' } });
  expect(JSON.stringify([ledger, audit])).not.toContain(b.slug);

  // Có dòng ghi thêm sau khi xuất: phải xuất lại.
  expect(await exportedAt(a)).toEqual(new Date(summary.xuatLuc));
  await admin.query(`INSERT INTO platform.audit_log (tenant_id, actor_kind, action, resource) VALUES ($1, 'system', 'muon', 'x')`, [a.id]);
  await expect(purge(a)).rejects.toThrow('newer than its export');
  expect((await exportTenant(app, a.slug, join(folder, 'a2'))).tep[1]!.soDong).toBe(2501);
  await purge(a);
  const { rows } = await admin.query(`SELECT tenant_id, count(*)::int AS n FROM platform.audit_log WHERE tenant_id = ANY ($1) GROUP BY 1`, [[a.id, b.id]]);
  expect(rows).toEqual([{ tenant_id: b.id, n: 2500 }]);
});
