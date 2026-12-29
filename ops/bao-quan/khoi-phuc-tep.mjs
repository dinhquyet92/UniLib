// Khôi phục MỘT tệp số bị báo hỏng hay mất từ một bản ứng viên (docs/dac-ta/bao-quan-thong-ke.md, mục 3.2). Cách dùng: ops/bao-quan/README.md.
//
// Công cụ ghi vào kho nên mặc định chỉ xem trước. Quy tắc:
//   * Ứng viên chỉ được nhận khi SHA-256 của nó bằng đúng repository.file.sha256 (và đúng cỡ). Không bằng thì từ chối.
//   * Không bao giờ sửa sha256 trong CSDL để "khớp" tệp hỏng: tệp trong repository.file bất biến.
//   * Ghi bằng ObjectStorage.put vào đúng khoá cũ (bucket có phiên bản hoá nên bản hỏng vẫn còn trong Object Lock đến hết hạn),
//     đọc lại và băm lại ngay; chỉ khi đúng mới ghi sự kiện bảo quản (restore), audit và đặt tệp về ok.
//   * Chạy bằng tài khoản thuộc unilib_worker (kho tệp: khoá S3 `worker`). Chỉ cần Node và psql.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export class RestoreError extends Error {}

const HELP = `Khôi phục một tệp số bị báo hỏng hay mất từ bản ứng viên.

  node ops/bao-quan/khoi-phuc-tep.mjs --truong <mã trường> --tep <mã tệp> --ung-vien <đường dẫn tệp> [--xac-nhan <mã tệp>]
  node ops/bao-quan/khoi-phuc-tep.mjs --truong <mã trường> --tep <mã tệp> --danh-dau-mat --ly-do "<lý do>" --xac-nhan <mã tệp>

Không có --xac-nhan thì chỉ xem trước (tính SHA-256 của ứng viên, so với bản ghi), không ghi gì.
Kết nối CSDL: --db hoặc biến UNILIB_DB (URL hay conninfo của psql, tài khoản thuộc unilib_worker, nối thẳng PostgreSQL;
mật khẩu để trong ~/.pgpass). Kho tệp: biến S3_ENDPOINT (mặc định http://127.0.0.1:8333) và SECRETS_DIR.
`;

const BUCKETS = { original: 'originals', reading: 'serving' };
const FAILED = ['mismatch', 'missing', 'lost'];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z][a-z0-9]{1,20}$/;
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;

/** Chạy một kịch bản psql, trả về các dòng 'J {...}' đã phân tích. Không đặt row_security = off: tài khoản worker vẫn qua RLS. */
export function psql(connection, script) {
  const run = spawnSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', connection], {
    input: script, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, PGCLIENTENCODING: 'UTF8' },
  });
  if (run.error) throw new RestoreError(`Không chạy được psql: ${run.error.message}`);
  if (run.status !== 0) throw new RestoreError(run.stderr.trim() || `psql thoát với mã ${run.status}`);
  return run.stdout.split('\n').filter((line) => line.startsWith('J ')).map((line) => JSON.parse(line.slice(2)));
}
const emit = (json) => `SELECT 'J ' || ${json}::text;`;

/** Một giao dịch trong ngữ cảnh một trường, như Database.transaction() của API. */
const inTenant = (tenantId, body) => `BEGIN;\nSELECT set_config('app.tenant_id', ${quote(tenantId)}, true), set_config('app.person_id', '', true), set_config('app.section_ids', '', true);\n${body}\nCOMMIT;`;

/** SHA-256 và cỡ của một luồng, không nạp cả tệp vào bộ nhớ. */
export async function digest(stream) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of stream) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { sha256: hash.digest('hex'), size };
}

function locate(connection, slug, fileId) {
  const [tenant] = psql(connection, emit(`(SELECT to_jsonb(t) FROM (SELECT tenant_id AS id FROM tenancy.active_tenants() WHERE slug = ${quote(slug)}) t)`));
  if (!tenant) throw new RestoreError(`Không có trường đang hoạt động mã "${slug}"`);
  const [file] = psql(connection, inTenant(tenant.id, emit(`(SELECT to_jsonb(f) FROM (
    SELECT id, digital_object_id AS "objectId", role, storage_key AS key, media_type AS "mediaType", byte_size::text AS size,
           encode(sha256, 'hex') AS sha256, fixity_state AS state
      FROM repository.file WHERE tenant_id = ${quote(tenant.id)} AND id = ${quote(fileId)} AND role IN ('original','reading')) f)`)));
  if (!file) throw new RestoreError('Không có tệp này ở trường đã chọn (chỉ khôi phục bản gốc và bản đọc)');
  return { tenantId: tenant.id, file };
}

const record = (tenantId, fileId, { type, outcome, detail, audit, state, ok }) => inTenant(tenantId, `
  INSERT INTO preservation.event (event_type, outcome, outcome_detail, linking_type, linking_object, agent_kind)
  VALUES (${quote(type)}, ${quote(outcome)}, ${quote(detail)}, 'file', ${quote(fileId)}, 'system');
  INSERT INTO platform.audit_log (actor_kind, action, resource, detail)
  VALUES ('system', ${quote(audit.action)}, ${quote(`files/${fileId}`)}, ${quote(JSON.stringify(audit.detail))}::jsonb);
  ${ok ? `INSERT INTO preservation.fixity_check (file_id, bucket, outcome, attempt, expected_sha256, actual_sha256, bytes)
          SELECT id, ${quote(ok.bucket)}, 'ok', 2, sha256, sha256, byte_size FROM repository.file WHERE id = ${quote(fileId)};` : ''}
  UPDATE repository.file SET fixity_state = ${quote(state)}, fixity_checked_at = now(), fixity_lease_until = NULL
   WHERE tenant_id = ${quote(tenantId)} AND id = ${quote(fileId)};`);

/**
 * Khôi phục một tệp. Trả về { applied, verdict, ... }.
 *   storage: { put(slug, bucket, key, body, length, mediaType), get(slug, bucket, key) } (ObjectStorage danh tính worker).
 *   confirm phải bằng mã tệp thì mới ghi.
 */
export async function restoreFile({ connection, slug, fileId, candidate, confirm, markLost = false, reason, storage, log = () => {} }) {
  if (!SLUG.test(slug ?? '')) throw new RestoreError(`Mã trường không hợp lệ: ${slug}`);
  if (!UUID.test(fileId ?? '')) throw new RestoreError(`Mã tệp không hợp lệ: ${fileId}`);
  if (confirm !== undefined && confirm !== fileId) throw new RestoreError('--xac-nhan phải bằng đúng mã tệp của --tep');
  const apply = confirm === fileId;
  const { tenantId, file } = locate(connection, slug, fileId);
  const bucket = BUCKETS[file.role];
  if (!FAILED.includes(file.state)) throw new RestoreError(`Tệp đang ở trạng thái "${file.state}", không báo hỏng hay mất nên không có gì để khôi phục`);
  const base = { fileId, role: file.role, bucket, state: file.state, expected: file.sha256, size: Number(file.size) };

  if (markLost) {
    if (!reason?.trim()) throw new RestoreError('--danh-dau-mat cần --ly-do');
    if (!apply) return { ...base, applied: false, verdict: 'lost', message: `Chỉ xem trước. Sẽ đánh dấu tệp là đã mất. Thêm --xac-nhan ${fileId} để ghi.` };
    psql(connection, record(tenantId, fileId, {
      type: 'restore', outcome: 'failure', detail: `Không còn ứng viên đúng SHA-256, đánh dấu mất: ${reason.trim()}`.slice(0, 2000),
      audit: { action: 'repository.file.fixity_marked_lost', detail: { role: file.role, from: file.state, reason: reason.trim(), by: 'khoi-phuc-tep.mjs' } }, state: 'lost',
    }));
    return { ...base, applied: true, verdict: 'lost', message: 'Đã đánh dấu tệp là mất. Hãy xin lại bản từ tác giả hoặc nơi nộp.' };
  }

  if (!candidate) throw new RestoreError('Thiếu --ung-vien <đường dẫn tệp>');
  if (!existsSync(candidate) || !statSync(candidate).isFile()) throw new RestoreError(`Không đọc được tệp ứng viên: ${candidate}`);
  const found = await digest(createReadStream(candidate));
  const same = found.sha256 === file.sha256 && found.size === base.size;
  const seen = { ...base, candidate: found.sha256, candidateSize: found.size };
  if (!same) {
    const why = found.sha256 === file.sha256 ? 'khác cỡ' : 'SHA-256 khác bản ghi';
    throw new RestoreError(`Từ chối: ứng viên ${why} (ứng viên ${found.sha256}, ${found.size} byte; bản ghi ${file.sha256}, ${base.size} byte). Không ghi gì.`);
  }
  if (!apply) return { ...seen, applied: false, verdict: 'match', message: `Chỉ xem trước. Ứng viên KHỚP. Sẽ ghi vào bucket ${bucket}. Thêm --xac-nhan ${fileId} để ghi.` };

  log(`Đang ghi vào kho (${bucket})...`);
  await storage.put(slug, bucket, file.key, createReadStream(candidate), found.size, file.mediaType);
  // Đọc lại từ kho và băm lại: chỉ coi là xong khi kho trả đúng bản vừa ghi.
  const back = await digest((await storage.get(slug, bucket, file.key)).body);
  if (back.sha256 !== file.sha256 || back.size !== base.size) {
    psql(connection, inTenant(tenantId, `
      INSERT INTO preservation.event (event_type, outcome, outcome_detail, linking_type, linking_object, agent_kind)
      VALUES ('restore', 'failure', 'Ghi xong nhưng đọc lại không khớp SHA-256', 'file', ${quote(fileId)}, 'system');`));
    throw new RestoreError('Đã ghi nhưng đọc lại từ kho KHÔNG khớp SHA-256. Tệp vẫn báo hỏng; kiểm tra kho rồi thử lại.');
  }
  psql(connection, record(tenantId, fileId, {
    type: 'restore', outcome: 'success', detail: 'Khôi phục từ bản ứng viên có SHA-256 đúng, đã đọc lại kiểm tra',
    audit: { action: 'repository.file.fixity_restored', detail: { role: file.role, from: file.state, bucket, by: 'khoi-phuc-tep.mjs' } }, state: 'ok', ok: { bucket },
  }));
  return { ...seen, applied: true, verdict: 'restored', message: 'Đã khôi phục, đọc lại từ kho khớp SHA-256. Tệp trở về trạng thái ok.' };
}

/** Kho tệp thật, danh tính worker. Nạp từ gói đã build (pnpm packages) để công cụ không phải có node_modules riêng. */
async function realStorage() {
  const url = pathToFileURL(fileURLToPath(new URL('../../packages/storage/dist/index.js', import.meta.url))).href;
  const { ObjectStorage } = await import(url).catch(() => {
    throw new RestoreError('Chưa build gói kho tệp. Chạy: pnpm packages');
  });
  return new ObjectStorage(process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333', process.env.SECRETS_DIR ?? '/run/secrets/unilib', 'worker');
}

export function formatReport(report) {
  return [
    `Tệp ${report.fileId} (${report.role}, bucket ${report.bucket}), đang "${report.state}"`,
    `  SHA-256 bản ghi: ${report.expected} (${report.size} byte)`,
    ...(report.candidate ? [`  SHA-256 ứng viên: ${report.candidate} (${report.candidateSize} byte)`] : []),
    '', report.message,
  ].join('\n');
}

async function main() {
  const { values } = parseArgs({
    options: {
      truong: { type: 'string' }, tep: { type: 'string' }, 'ung-vien': { type: 'string' }, 'xac-nhan': { type: 'string' },
      'danh-dau-mat': { type: 'boolean' }, 'ly-do': { type: 'string' }, db: { type: 'string' }, help: { type: 'boolean' },
    },
  });
  if (values.help) return console.log(HELP);
  const connection = values.db ?? process.env.UNILIB_DB;
  if (!connection || !values.truong || !values.tep) throw new RestoreError(`Thiếu --truong, --tep hoặc kết nối CSDL (--db, UNILIB_DB)\n\n${HELP}`);
  const confirmed = values['xac-nhan'] !== undefined;
  console.log(formatReport(await restoreFile({
    connection, slug: values.truong, fileId: values.tep, candidate: values['ung-vien'], confirm: values['xac-nhan'],
    markLost: values['danh-dau-mat'], reason: values['ly-do'], storage: confirmed && !values['danh-dau-mat'] ? await realStorage() : undefined, log: console.log,
  })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof RestoreError || error.code?.startsWith('ERR_PARSE_ARGS') ? error.message : error);
    process.exitCode = 1;
  });
}
