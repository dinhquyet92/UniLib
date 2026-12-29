// Dựng CSDL "a2_tai" với 100.000 biểu ghi (tests/load/du-lieu.mjs) cộng 155 bộ sưu tập, để đo duyệt kho.
// Chạy: PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=postgres node tests/load/duyet-kho/nap.mjs, rồi do.sh. Xem docs/dac-ta/repo-chuan-duyet-kho.md.
import { execFileSync } from 'node:child_process';
import { seedSql } from '../du-lieu.mjs';
const goc = new URL('../../..', import.meta.url).pathname.replace(/\/$/, '');
const db = 'a2_tai';
const psql = (d, script) => execFileSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', d], { input: script, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'inherit'] });
psql('postgres', `DROP DATABASE IF EXISTS ${db} WITH (FORCE); CREATE DATABASE ${db};`);
execFileSync('node', [`${goc}/scripts/db.mjs`, 'apply', db], { stdio: ['ignore', 'ignore', 'inherit'] });
execFileSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-d', db, '-v', 'ma=taia2', '-v', 'ten=Trường thử tải', '-v', 'ten_mien=tai.a2.example', '-f', `${goc}/docs/database/seed-truong-dau-tien.sql`], { stdio: ['ignore', 'ignore', 'inherit'] });
console.time('seed');
psql(db, seedSql({ slug: 'taia2', soBieuGhi: 100000, soBanIn: 2000, soBanDoc: 100, soThuThu: 2 }));
console.timeEnd('seed');
// Cây bộ sưu tập: 5 gốc x 6 con x 4 cháu = 150 bộ; mỗi tài liệu vào 1 bộ cháu, 1 phần vào thêm một bộ con.
psql(db, `
SELECT set_config('app.tenant_id', id::text, true) FROM tenancy.tenant WHERE slug = 'taia2' \\g /dev/null
BEGIN;
SELECT set_config('app.tenant_id', id::text, true) FROM tenancy.tenant WHERE slug = 'taia2' \\g /dev/null
INSERT INTO catalog.collection (id, code, name) SELECT uuidv7(), 'g' || r, jsonb_build_object('vi', 'Gốc ' || r) FROM generate_series(1,5) r;
INSERT INTO catalog.collection (id, parent_id, code, name)
  SELECT uuidv7(), p.id, p.code || '-c' || c, jsonb_build_object('vi', 'Con ' || p.code || c) FROM catalog.collection p, generate_series(1,6) c WHERE p.parent_id IS NULL;
INSERT INTO catalog.collection (id, parent_id, code, name)
  SELECT uuidv7(), p.id, p.code || '-h' || c, jsonb_build_object('vi', 'Cháu ' || p.code || c) FROM catalog.collection p, generate_series(1,4) c WHERE p.parent_id IS NOT NULL AND p.code LIKE '%-c_';
INSERT INTO catalog.instance_collection (instance_id, collection_id)
  SELECT i.id, l.id FROM (SELECT id, row_number() OVER () n FROM catalog.instance) i
  JOIN (SELECT id, row_number() OVER () n FROM catalog.collection WHERE code LIKE '%-h_') l ON l.n = 1 + i.n % 120;
COMMIT;
UPDATE catalog.contribution SET name_key = catalog.title_key(display_name) WHERE name_key IS NULL;
ANALYZE;
`);
console.log(psql(db, `SELECT 'instances', count(*) FROM catalog.instance UNION ALL SELECT 'contrib', count(*) FROM catalog.contribution UNION ALL SELECT 'collections', count(*) FROM catalog.collection UNION ALL SELECT 'inst_coll', count(*) FROM catalog.instance_collection UNION ALL SELECT 'subjects', count(*) FROM catalog.instance_subject;`));
