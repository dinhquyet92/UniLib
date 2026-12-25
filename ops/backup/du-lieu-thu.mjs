// Dữ liệu cho bài thử và diễn tập: lược đồ thật, dữ liệu mẫu của docs/database/verify/ (chạm gần hết các bảng)
// ở trường "mau1", nhân bản sang "mau2", thêm khối lượng tuỳ chọn. Chỉ dùng cho CSDL tạm.
import { spawnSync } from 'node:child_process';
import { files, schemaSql, verifyScript } from '../../scripts/db.mjs';

export const A = '0000000a-0000-0000-0000-000000000000';
export const B = '0000000b-0000-0000-0000-000000000000';

export function run(connection, script) {
  const done = spawnSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-At', '-d', connection], {
    input: script, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
  });
  if (done.error) throw done.error;
  if (done.status !== 0) throw new Error(done.stderr.split('\n').filter((l) => !/NOTICE: {2}OK /.test(l)).join('\n'));
  return done.stdout.trim();
}

/** Mọi bảng có tenant_id (bảng cha của phân vùng), để bài thử tự đối chiếu độc lập với công cụ. */
const TENANT_TABLES = `FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r','p') AND NOT c.relispartition AND c.relpersistence = 'p'
    AND EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)`;

/** Dấu vân tay từng (bảng, trường): "bảng|trường|số dòng|md5". Cộng cả dòng tenancy.tenant. */
export function fingerprint(connection, { keepStatus = true } = {}) {
  const tenantRow = keepStatus ? 't::text' : "(to_jsonb(t) - 'status' - 'closing_at')::text";
  return run(connection, `SET timezone = 'UTC';
    SELECT format($f$SELECT %L, tenant_id, count(*), md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))) FROM %s t GROUP BY tenant_id ORDER BY tenant_id$f$,
                  c.oid::regclass, c.oid::regclass) ${TENANT_TABLES} ORDER BY c.oid::regclass::text \\gexec
    SELECT 'tenancy.tenant', id, 1, md5(${tenantRow}) FROM tenancy.tenant t ORDER BY id;`).split('\n');
}
export const ofTenant = (print, id) => print.filter((line) => line.split('|')[1] === id);

/** Nạp lược đồ và dữ liệu vào một CSDL trống. rows: số bạn đọc, sách, lượt mượn, dòng nhật ký thêm cho mỗi trường. */
export function load(connection, { rows = 0 } = {}) {
  run(connection, schemaSql());
  const checks = files('verify').map((f) => f.split('/').at(-1).slice(0, 2)).filter((n) => n !== '00' && n !== '99');
  // Các tệp kiểm tra kết thúc bằng ROLLBACK; ở đây giữ lại dữ liệu chúng tạo ra.
  run(connection, verifyScript(checks).replace(/ROLLBACK;\n$/, 'COMMIT;\n'));
  disaster(connection, B); // bỏ vài dòng lẻ các tệp kiểm tra tạo cho mau2 trước khi nhân bản
  run(connection, `BEGIN;
    SET LOCAL session_replication_role = replica;
    SELECT format('INSERT INTO %s (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM %s WHERE tenant_id = %L',
        c.oid::regclass, x.cols, x.vals, c.oid::regclass, '${A}')
      ${TENANT_TABLES.replace('FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace', `FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN LATERAL (SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) AS cols,
          string_agg(CASE WHEN a.attname = 'tenant_id' THEN quote_literal('${B}') ELSE quote_ident(a.attname) END, ', ' ORDER BY a.attnum) AS vals
          FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '') x`)}
        AND n.nspname <> 'tenancy'
        \\gexec
    INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ('${B}', 'oidc', '{"issuer":"https://idp.mau2.example"}')
      ON CONFLICT DO NOTHING;
    COMMIT;`);
  if (rows > 0) for (const tenant of [A, B]) bulk(connection, tenant, rows);
}

/** Thêm khối lượng cho một trường, bằng đường ghi bình thường (trigger và khoá ngoại đều chạy). */
export function bulk(connection, tenant, rows, tag = 'x') {
  run(connection, `BEGIN;
    SELECT set_config('app.tenant_id', '${tenant}', true);
    CREATE TEMP TABLE n ON COMMIT DROP AS SELECT i, uuidv7() AS person, uuidv7() AS instance, uuidv7() AS item, uuidv7() AS loan
      FROM generate_series(1, ${Number(rows)}) i;
    INSERT INTO iam.library (code, name) VALUES ('KHO-${tag}', '{"vi":"Kho thêm"}') ON CONFLICT DO NOTHING;
    INSERT INTO iam.person (id, full_name, external_id) SELECT person, 'Người ' || i || E'\\t"tab, nháy"\\n\\\\', '${tag}-' || i FROM n;
    INSERT INTO catalog.instance (id, kind, title) SELECT instance, 'book', 'Sách ${tag} ' || i FROM n;
    INSERT INTO catalog.item (id, instance_id, library_id, barcode)
      SELECT item, instance, (SELECT id FROM iam.library WHERE tenant_id = '${tenant}' AND code = 'KHO-${tag}'), '${tag}-' || i FROM n;
    INSERT INTO circulation.loan (id, item_id, person_id, library_id, due_at, rule_snapshot)
      SELECT loan, item, person, (SELECT id FROM iam.library WHERE tenant_id = '${tenant}' AND code = 'KHO-${tag}'),
             now() + interval '14 days', '{"loan_days":14}' FROM n;
    INSERT INTO circulation.ledger (person_id, loan_id, kind, amount) SELECT person, loan, 'fine', 1000 + i FROM n;
    INSERT INTO platform.audit_log (actor_kind, action, resource, ip, detail)
      SELECT 'system', 'thu.${tag}', 'n/' || i, '10.0.0.1', jsonb_build_object('i', i) FROM n;
    COMMIT;`);
}

/** Sự cố: xoá sạch dữ liệu nghiệp vụ của một trường (như một lệnh DELETE chạy nhầm bằng superuser). */
export function disaster(connection, tenant) {
  run(connection, `BEGIN;
    SET LOCAL session_replication_role = replica;
    SELECT format('DELETE FROM %s WHERE tenant_id = %L', c.oid::regclass, '${tenant}') ${TENANT_TABLES} AND n.nspname <> 'tenancy' \\gexec
    COMMIT;`);
}
