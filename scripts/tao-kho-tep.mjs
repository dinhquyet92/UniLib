// Tạo bộ bucket và khoá SeaweedFS của một trường (docs/07-luu-tru-seaweedfs.md). Chạy lại được.
//   S3_ENDPOINT=... S3_ADMIN_KEY=... S3_ADMIN_SECRET=... SECRETS_DIR=... node scripts/tao-kho-tep.mjs <mã trường>
// Ghi ba tệp khoá s3-upload, s3-worker, s3-media vào SECRETS_DIR/<mã trường>/. Mỗi ứng dụng
// chỉ được nhận đúng khoá của mình. Cần đã chạy `pnpm packages`.
import { provisionTenant } from '../packages/storage/dist/index.js';

const need = (name) => process.env[name] || (console.error(`Thiếu biến môi trường ${name}`), process.exit(1));
const slug = process.argv[2];
if (!slug) {
  console.error('Cách dùng: node scripts/tao-kho-tep.mjs <mã trường>');
  process.exit(1);
}
await provisionTenant(slug, {
  endpoint: need('S3_ENDPOINT'),
  admin: { accessKeyId: need('S3_ADMIN_KEY'), secretAccessKey: need('S3_ADMIN_SECRET') },
  secretsDir: need('SECRETS_DIR'),
});
console.log(`Đã sẵn sàng kho tệp của ${slug}`);
