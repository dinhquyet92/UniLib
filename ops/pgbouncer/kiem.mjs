#!/usr/bin/env node
// Một lệnh: chạy bài gọi chéo trường của API và bài rò rỉ (ro-ri.test.ts) QUA PgBouncer.
//   node ops/pgbouncer/kiem.mjs
// Cần: pnpm install, pnpm build, PostgreSQL 18 (TEST_ADMIN_URL), Docker (host network). PGB_PORT (6440),
// PGB_POOL_SIZE (2: ít hơn 3 kết nối phía client của bài gọi chéo, để chúng buộc phải thay nhau), PGB_IMAGE.
// Tự tạo CSDL, tài khoản unilib_pgb_* và container cùng tên, xong thì xoá.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const { status } = spawnSync(
  here('../../apps/api/node_modules/.bin/vitest'),
  ['run', '--config', here('./vitest.config.mjs'), ...process.argv.slice(2)],
  { stdio: 'inherit', cwd: here('../../') },
);
process.exit(status ?? 1);
