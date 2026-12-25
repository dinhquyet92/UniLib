// Dựng môi trường tạm (CSDL, trường, dữ liệu, tài liệu số), chạy API, media-gateway, worker bản build, chạy k6
// từng kịch bản rồi dọn sạch. Gọi qua chay.sh.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { cpus, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makePdf } from '../../apps/api/test/pdf.mjs';
import { provisionTenant } from '../../packages/storage/dist/index.js';
import { TestIdp } from '../../packages/test-idp/dist/index.js';
import { banInDangMuon, CHU_DE, maVach, seedSql } from './du-lieu.mjs';

const goc = fileURLToPath(new URL('../..', import.meta.url));
const env = process.env;
const so = (ten, macDinh) => {
  const giaTri = Number(env[ten] || macDinh);
  if (!Number.isInteger(giaTri) || giaTri <= 0) throw new Error(`${ten} phải là số nguyên dương`);
  return giaTri;
};

const TAT_CA = ['tim-kiem', 'muon-tra', 'doc-tai-lieu', 'tuan-dau'];
const kichBan = process.argv.length > 2 ? process.argv.slice(2) : TAT_CA;
for (const ten of kichBan) if (!TAT_CA.includes(ten)) throw new Error(`Không có kịch bản "${ten}". Chọn: ${TAT_CA.join(', ')}`);

const coSo = {
  soBieuGhi: so('SO_BIEU_GHI', 50_000),
  soBanIn: so('SO_BAN_IN', 60_000),
  soBanDoc: so('SO_BAN_DOC', 5_000),
  soTaiLieu: so('SO_TAI_LIEU', 6),
  soThuThu: so('SO_THU_THU', 20),
};
// Bản in đang cho mượn sẵn và bản in bài thử dùng phải tách nhau.
if (coSo.soBieuGhi > 999_999) throw new Error('SO_BIEU_GHI tối đa 999999');
if (coSo.soBanIn < banInDangMuon(coSo.soBanDoc) + 1000) throw new Error('SO_BAN_IN phải lớn hơn số đang mượn sẵn ít nhất 1000');

const cong = { api: so('CONG_API', 4201), media: so('CONG_MEDIA', 4202), web: so('CONG_WEB', 4203), repo: so('CONG_REPO', 4204) };
const slug = env.MA_TRUONG || 'unilibtai';
const db = `unilib_tai_${process.pid}`;
const tenMien = 'lib.tai.example';
const OPENSEARCH_URL = env.OPENSEARCH_URL || 'http://127.0.0.1:9200';
const S3_ENDPOINT = env.S3_ENDPOINT || 'http://127.0.0.1:8333';
const ketQua = env.KET_QUA || join(tmpdir(), `unilib-tai-ket-qua-${new Date().toISOString().replace(/[:.]/g, '-')}`);

const psql = (csdl, script) =>
  execFileSync('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', csdl], { input: script, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'inherit'] });
const cho = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const noi = (chu) => console.log(`[tải ${new Date().toISOString().slice(11, 19)}] ${chu}`);

const tienTrinh = []; // chỉ những tiến trình do tệp này mở
let idp, secrets, daTaoDb = false, daTaoKho = false, dungLai = false;

function chayNen(ten, tep, bienThem) {
  const log = openSync(join(ketQua, `${ten}.log`), 'a');
  const con = spawn(process.execPath, [join(goc, tep)], { env: { ...env, ...bienThem }, stdio: ['ignore', log, log] });
  closeSync(log);
  con.ten = ten;
  con.on('exit', (ma) => { if (!dungLai) console.error(`${ten} thoát giữa chừng (mã ${ma}), xem ${join(ketQua, `${ten}.log`)}`); });
  tienTrinh.push(con);
  return con;
}

const congDaDung = (port) => new Promise((resolve) => {
  const s = connect({ port, host: '127.0.0.1' });
  s.on('connect', () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});

async function choCong(port, con) {
  for (let i = 0; i < 120; i++) {
    if (con.exitCode !== null) break;
    if (await congDaDung(port)) return;
    await cho(500);
  }
  throw new Error(`${con.ten} không lên, xem ${join(ketQua, `${con.ten}.log`)}`);
}

let dangDon;
function don() {
  return (dangDon ??= (async () => {
    dungLai = true;
    for (const con of tienTrinh) {
      if (con.exitCode !== null || con.signalCode !== null) continue;
      const xong = new Promise((resolve) => con.once('exit', resolve));
      con.kill('SIGTERM');
      if (await Promise.race([xong.then(() => true), cho(10_000).then(() => false)]) === false) { con.kill('SIGKILL'); await xong; }
    }
    const loi = async (ten, viec) => { try { await viec(); } catch (e) { console.error(`Dọn ${ten} hỏng: ${e.message}`); } };
    if (daTaoDb) {
      await loi('chỉ mục OpenSearch', async () => {
        const ds = await (await fetch(`${OPENSEARCH_URL}/_cat/indices/${slug}-*?format=json`)).json();
        for (const { index } of Array.isArray(ds) ? ds : []) await fetch(`${OPENSEARCH_URL}/${index}`, { method: 'DELETE' });
      });
      await loi('CSDL', () => {
        psql('postgres', `DROP DATABASE IF EXISTS ${db} WITH (FORCE);\nDROP ROLE IF EXISTS ${db}, ${db}_w;`);
      });
    }
    if (daTaoKho) await loi('kho tệp', donKho);
    await idp?.stop();
    if (secrets) rmSync(secrets, { recursive: true, force: true });
    noi('Đã dọn tiến trình, CSDL tạm và chỉ mục');
  })());
}

/** Xoá tệp ở khu cách ly và khu phục vụ. Bản gốc bị khoá chống xoá (1 ngày với bài thử) nên còn lại. */
async function donKho() {
  const require = createRequire(join(goc, 'packages/storage/package.json'));
  const { S3Client, ListObjectsV2Command, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  const s3 = new S3Client({ endpoint: S3_ENDPOINT, region: 'us-east-1', forcePathStyle: true, credentials: khoaQuanTri() });
  for (const bucket of [`${slug}-quarantine`, `${slug}-serving`]) {
    const { Contents = [] } = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
    for (const { Key } of Contents) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key }));
  }
}
const khoaQuanTri = () => ({
  accessKeyId: env.S3_ADMIN_KEY ?? 'unilib-dev-admin',
  secretAccessKey: env.S3_ADMIN_SECRET ?? 'unilib-dev-admin-secret',
});

for (const tinHieu of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(tinHieu, () => don().finally(() => process.exit(130)));

async function chinh() {
  mkdirSync(ketQua, { recursive: true });
  for (const [ten, port] of Object.entries(cong)) {
    if (await congDaDung(port)) throw new Error(`Cổng ${port} (${ten}) đang có người dùng`);
  }
  secrets = mkdtempSync(join(tmpdir(), 'unilib-tai-bi-mat-'));
  const thongTin = [
    `Máy: ${cpus().length} CPU ${cpus()[0].model.trim()}, ${Math.round(totalmem() / 2 ** 30)} GB RAM, Linux ${release()}`,
    'Mọi phần (PostgreSQL, OpenSearch, SeaweedFS, API, media-gateway, worker, k6) chung một máy.',
    `Dữ liệu: ${JSON.stringify(coSo)}`,
    `Biến nhịp: ${JSON.stringify(Object.fromEntries(Object.entries(env).filter(([k]) => /^(THOI_GIAN|TANG|NHIP|TIM_KIEM_RPS|MUON_TRA_TPS|MO_TAI_LIEU|XEM_BIEU_GHI_RPS|GOI_Y_RPS|DATABASE_POOL_MAX)$/.test(k))))}`,
    'Kết quả trên máy phát triển chỉ để tham khảo, không kết luận đạt SLO.',
  ].join('\n');
  writeFileSync(join(ketQua, 'thong-tin.txt'), `${thongTin}\n`);
  console.log(thongTin);

  noi(`Tạo CSDL ${db}`);
  psql('postgres', `CREATE DATABASE ${db};`);
  daTaoDb = true;
  execFileSync('node', [join(goc, 'scripts/db.mjs'), 'apply', db], { stdio: ['ignore', 'ignore', 'inherit'] });
  execFileSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-d', db, '-v', `ma=${slug}`, '-v', 'ten=Trường thử tải',
    '-v', `ten_mien=${tenMien}`, '-f', join(goc, 'docs/database/seed-truong-dau-tien.sql')], { stdio: ['ignore', 'ignore', 'inherit'] });
  const matKhau = randomBytes(12).toString('hex');
  psql(db, `CREATE ROLE ${db} LOGIN PASSWORD '${matKhau}' IN ROLE unilib_app;\nCREATE ROLE ${db}_w LOGIN PASSWORD '${matKhau}' IN ROLE unilib_worker;`);

  noi(`Nạp dữ liệu: ${coSo.soBieuGhi} biểu ghi, ${coSo.soBanIn} bản in, ${coSo.soBanDoc} bạn đọc`);
  psql(db, seedSql({ slug, ...coSo }));

  idp = await TestIdp.start({ web: 'bi-mat-web', admin: 'bi-mat-admin' });
  idp.accessTokenTtl = 6 * 3600; // một token dùng cho cả lượt đo
  psql(db, `INSERT INTO tenancy.integration (tenant_id, kind, config)
    SELECT id, 'oidc', '${JSON.stringify({ issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code', second_factors: ['totp'] })}'
      FROM tenancy.tenant WHERE slug = '${slug}';`);

  noi('Tạo kho tệp');
  await provisionTenant(slug, { endpoint: S3_ENDPOINT, admin: khoaQuanTri(), secretsDir: secrets, retentionDays: 1 });
  daTaoKho = true;

  const mayChu = `postgres://${db}:${matKhau}@${env.PGHOST}:${env.PGPORT}/${db}`;
  const chung = {
    NODE_ENV: 'production', ALLOW_HTTP: '1', SECRETS_DIR: secrets, S3_ENDPOINT, OPENSEARCH_URL,
    MEDIA_GATEWAY_KEY: randomBytes(24).toString('hex'),
    WEB_PORT: String(cong.web), MEDIA_PORT: String(cong.media), REPO_PORT: String(cong.repo),
    FILE_PROCESSOR_IMAGE: '', OTEL_EXPORTER_OTLP_ENDPOINT: env.OTEL_EXPORTER_OTLP_ENDPOINT ?? '',
  };
  const bienWorker = { ...chung, DATABASE_URL: mayChu.replace(`${db}:`, `${db}_w:`) };

  noi(`Nạp ${coSo.soTaiLieu} tài liệu số qua dist/ingest.js (quét virus, cất vào SeaweedFS)`);
  // 20 trang, khoảng 1 MB: đủ để đầu tệp và cuối tệp là hai dải khác nhau.
  const tepPdf = join(secrets, 'sach.pdf');
  writeFileSync(tepPdf, makePdf({ pages: 20, padding: 50_000 }));
  const taiLieu = [];
  const MUC = ['read_online', 'read_online', 'authenticated', 'open'];
  for (let i = 0; i < coSo.soTaiLieu; i++) {
    const [bieuGhi] = psql(db, `SELECT id FROM catalog.instance ORDER BY id LIMIT 1 OFFSET ${i};`).split('\n');
    const ra = execFileSync(process.execPath, [join(goc, 'apps/api/dist/ingest.js'), '--truong', slug, '--bieu-ghi', bieuGhi,
      '--tep', tepPdf, '--muc', MUC[i % MUC.length], '--can-cu', 'author_grant', '--giay-phep', 'Thử tải'],
    { env: { ...env, ...bienWorker }, encoding: 'utf8' });
    taiLieu.push(JSON.parse(ra.trim().split('\n').at(-1)).taiLieuSo);
  }

  noi('Chạy API, media-gateway, worker');
  const api = chayNen('api', 'apps/api/dist/main.js', { ...chung, DATABASE_URL: mayChu, PORT: String(cong.api) });
  await choCong(cong.api, api);
  const media = chayNen('media', 'apps/media-gateway/dist/main.js', { ...chung, PORT: String(cong.media), API_URL: `http://127.0.0.1:${cong.api}` });
  await choCong(cong.media, media);
  const worker = chayNen('worker', 'apps/api/dist/worker.js', bienWorker);

  noi('Chờ worker dựng chỉ mục tìm kiếm');
  const hanChiMuc = Date.now() + so('CHO_CHI_MUC_GIAY', 900) * 1000;
  for (let dem = 0; dem !== coSo.soBieuGhi; ) {
    if (worker.exitCode !== null || Date.now() > hanChiMuc) throw new Error(`Chỉ mục mới có ${dem}/${coSo.soBieuGhi}, xem worker.log`);
    await cho(2000);
    const tra = await fetch(`${OPENSEARCH_URL}/${slug}-instance/_count`); // alias chỉ có khi dựng xong
    dem = tra.ok ? (await tra.json()).count : 0;
  }

  noi('Ký token và chuẩn bị tệp dữ liệu cho k6');
  const dong = (cau) => psql(db, cau).trim().split('\n');
  const soTokenBanDoc = Math.min(500, coSo.soBanDoc);
  const duLieu = {
    api: `http://${tenMien}:${cong.api}`,
    goc: `http://${tenMien}:${cong.web}`,
    hosts: { [tenMien]: '127.0.0.1', [`media.${tenMien}`]: '127.0.0.1' },
    chuDe: CHU_DE,
    taiLieu,
    isbn: dong(`SELECT value || ' ' || instance_id FROM catalog.identifier WHERE scheme = 'isbn' ORDER BY value LIMIT 500;`).map((d) => d.split(' ')),
    banDoc: dong(`SELECT id || ' ' || external_id FROM iam.person WHERE idp_subject LIKE 'bd-%' ORDER BY external_id;`).map((d) => d.split(' ')),
    // Bản in đang rảnh
    maVach: Array.from({ length: coSo.soBanIn - banInDangMuon(coSo.soBanDoc) }, (_, i) => maVach(banInDangMuon(coSo.soBanDoc) + 1 + i)),
    tokenThuThu: await Promise.all(Array.from({ length: coSo.soThuThu }, (_, i) => idp.accessToken(`thuthu-${i + 1}`, 'admin'))),
    tokenBanDoc: await Promise.all(Array.from({ length: soTokenBanDoc }, (_, i) => idp.accessToken(`bd-${i + 1}`, 'web'))),
  };
  const tepDuLieu = join(ketQua, 'du-lieu.json');
  writeFileSync(tepDuLieu, JSON.stringify(duLieu), { mode: 0o600 });

  const ketQuaK6 = [];
  for (const ten of kichBan) {
    noi(`k6: ${ten}`);
    // Mọi địa chỉ đều ở máy này: không đi qua proxy.
    const khongProxy = [env.NO_PROXY, env.no_proxy, '127.0.0.1,localhost,.example'].filter(Boolean).join(',');
    const k6 = spawn(env.K6 || 'k6', ['run', '--no-usage-report', '--quiet', '--summary-export', join(ketQua, `${ten}.json`),
      join(goc, 'tests/load/k6', `${ten}.js`)],
    { env: { ...env, DU_LIEU: tepDuLieu, NO_PROXY: khongProxy, no_proxy: khongProxy }, stdio: ['ignore', 'pipe', 'pipe'] });
    tienTrinh.push(Object.assign(k6, { ten: 'k6' }));
    const chu = [];
    for (const luong of [k6.stdout, k6.stderr]) luong.on('data', (d) => { process.stdout.write(d); chu.push(d); });
    const ma = await new Promise((resolve, reject) => { k6.on('error', reject); k6.on('close', resolve); });
    writeFileSync(join(ketQua, `${ten}.txt`), Buffer.concat(chu));
    ketQuaK6.push([ten, ma]);
    if (dungLai) return;
  }
  rmSync(tepDuLieu); // chứa token

  console.log(`\nKết quả ở ${ketQua}`);
  for (const [ten, ma] of ketQuaK6) console.log(`  ${ten}: ${ma === 0 ? 'đạt ngưỡng' : ma === 99 ? 'KHÔNG đạt ngưỡng' : `k6 lỗi, mã ${ma}`}`);
  const loiSanPham = ['api', 'media', 'worker'].filter((t) => readFileSync(join(ketQua, `${t}.log`), 'utf8').match(/Error|lỗi|không trả lời/i));
  if (loiSanPham.length) console.log(`  Nhật ký có dòng lỗi, hãy xem: ${loiSanPham.map((t) => `${t}.log`).join(', ')}`);
  if (ketQuaK6.some(([, ma]) => ma !== 0)) process.exitCode = 1;
}

try {
  await chinh();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await don();
}
